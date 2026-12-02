import type { AudioEngine, SpeechEngine } from '../runtime/engine.ts';
import type { Sound, VoiceProps } from '../runtime/model.ts';
import { fetchAsset } from '../web/fetch-retry.ts';
import { loadYield } from '../web/load-yield.ts';

interface Playing {
  source: AudioBufferSourceNode;
  gain: GainNode;
  entityId: string;
  tracked: boolean;
  finish(): void;
}

interface SharedDecode {
  bytes: ArrayBuffer;
  promise: Promise<AudioBuffer>;
}

// Bound the compressed copies retained for exact comparisons. Small sounds do
// not justify hashing and comparing; oversized ones keep the normal URL path.
const SHARED_DECODE_MIN = 1024 * 1024;
const SHARED_DECODE_MAX = 8 * 1024 * 1024;
const SHARED_DECODE_BUDGET = 16 * 1024 * 1024;

export class WebAudioEngine implements AudioEngine {
  private readonly readBuffer: ((sound: Sound) => AudioBuffer | undefined) | undefined;
  private context: AudioContext | null = null;
  private controller = new AbortController();
  // Entry keeps background music separate from sounds, so volume, speed, and stop affect sounds only.
  private master: GainNode | null = null;
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly sharedDecodes = new Map<string, SharedDecode[]>();
  private sharedDecodeBytes = 0;
  private readonly loading = new Map<string, { promise: Promise<AudioBuffer | null>; controller: AbortController; cache: boolean }>();
  private preloadGeneration = 0;
  private readonly playing = new Set<Playing>();
  private bgm: Playing | null = null;
  private volume = 1;
  private speed = 1;
  private paused = false;
  // Track pending loads so stops and scene changes also cancel sounds that have not started.
  private readonly pending = new Set<{ entityId: string; bgm: boolean; live: boolean; tracked: boolean; url: string }>();

  constructor(readBuffer?: (sound: Sound) => AudioBuffer | undefined, context?: AudioContext) {
    this.readBuffer = readBuffer;
    if (context) {
      this.context = context;
      this.master = context.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(context.destination);
    }
  }

  // Browsers require a gesture, so create the audio context lazily.
  private ensure(wake = false): AudioContext | null {
    if (this.context) {
      if (wake) this.unlock();
      return this.context;
    }
    const Ctor = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
    if (!Ctor) {
      return null;
    }
    this.context = new Ctor();
    this.master = this.context.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(this.context.destination);
    if (wake) this.unlock();
    return this.context;
  }

  // Safari may require resume inside the input handler rather than a later VM
  // frame, and can report "interrupted" after the page loses focus.
  unlock(): void {
    const context = this.context;
    if (!context || this.paused || context.state === 'running' || context.state === 'closed') return;
    void context.resume().catch(() => undefined);
  }

  prepare(): void { this.ensure(); }

  // Limit parallel sound loads so they do not starve costume downloads.
  async preload(sounds: Sound[], limit = 6, onLoaded?: (ok: boolean) => void): Promise<void> {
    const signal = this.controller.signal;
    const generation = this.preloadGeneration;
    let next = 0;
    const yieldToPage = loadYield();
    const runners = new Array(Math.min(limit, sounds.length)).fill(0).map(async () => {
      while (!signal.aborted && generation === this.preloadGeneration && next < sounds.length) {
        const sound = sounds[next];
        next += 1;
        if (sound) {
          // Entry does not register sounds with a missing or zero duration.
          if (!sound.duration) {
            onLoaded?.(true);
            continue;
          }
          const loaded = await this.buffer(sound);
          if (signal.aborted || generation !== this.preloadGeneration) break;
          onLoaded?.(loaded !== null);
          const pause = yieldToPage();
          if (pause) await pause;
        }
      }
    });
    await Promise.all(runners);
  }

  retain(sounds: Sound[]): void {
    this.preloadGeneration += 1;
    // Existing URL buffers survive as before; comparisons never keep removed
    // project data alive or allow a late decode to repopulate this index.
    this.clearSharedDecodes();
    const urls = new Set(sounds.filter(sound => sound.duration).map(sound => sound.fileurl));
    for (const url of this.buffers.keys()) {
      if (!urls.has(url)) this.buffers.delete(url);
    }
    // A previous project can still have sound fetches or decodes in flight.
    // Keep shared URLs, but cancel removed ones so they cannot repopulate the cache.
    // Untracked sounds and BGM may legitimately outlive a project stop.
    const pendingUrls = new Set([...this.pending].filter(item => item.live).map(item => item.url));
    for (const [url, loading] of this.loading) {
      loading.cache = urls.has(url);
      if (!loading.cache && !pendingUrls.has(url)) {
        this.loading.delete(url);
        loading.controller.abort();
      }
    }
  }

  private buffer(sound: Sound): Promise<AudioBuffer | null> {
    const url = sound.fileurl;
    const cached = this.buffers.get(url);
    if (cached) {
      return Promise.resolve(cached);
    }
    const inFlight = this.loading.get(url);
    if (inFlight) {
      return inFlight.promise;
    }
    let shared: AudioBuffer | undefined;
    try { shared = this.readBuffer?.(sound); } catch {} // Hosts may replace their sound queue during navigation.
    if (shared) {
      if (!this.ensure()) return Promise.resolve(null);
      this.buffers.set(url, shared);
      return Promise.resolve(shared);
    }
    const context = this.ensure();
    if (!context) return Promise.resolve(null);
    // Link this request to close(), while letting retain() cancel removed URLs.
    const parent = this.controller.signal;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    parent.addEventListener('abort', cancel, { once: true });
    const signal = controller.signal;
    let loading!: { promise: Promise<AudioBuffer | null>; controller: AbortController; cache: boolean };
    const job = (async () => {
      try {
        const response = await fetchAsset(url, signal);
        signal.throwIfAborted();
        const bytes = await response.arrayBuffer();
        signal.throwIfAborted();
        const decoded = await this.decode(context, bytes, signal);
        if (signal.aborted || this.context !== context) return null;
        if (loading.cache) this.buffers.set(url, decoded);
        return decoded;
      } catch (error) {
        if (!signal.aborted) console.warn('[entropy] 소리를 불러오지 못했습니다', sound.name, url, error);
        return null;
      }
    })().finally(() => {
      parent.removeEventListener('abort', cancel);
      // A finished old load must not remove a newer request for the same URL.
      if (this.loading.get(url)?.promise === job) this.loading.delete(url);
    });
    loading = { promise: job, controller, cache: true };
    this.loading.set(url, loading);
    return job;
  }

  private clearSharedDecodes(): void {
    this.sharedDecodes.clear();
    this.sharedDecodeBytes = 0;
  }

  private async decode(context: AudioContext, bytes: ArrayBuffer, signal: AbortSignal): Promise<AudioBuffer> {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || bytes.byteLength < SHARED_DECODE_MIN || bytes.byteLength > SHARED_DECODE_MAX) {
      return context.decodeAudioData(bytes);
    }
    const generation = this.preloadGeneration;
    let digest: ArrayBuffer;
    try { digest = await subtle.digest('SHA-256', bytes); }
    catch { signal.throwIfAborted(); return context.decodeAudioData(bytes); }
    signal.throwIfAborted();
    if (this.context !== context || generation !== this.preloadGeneration) return context.decodeAudioData(bytes);
    const key = `${bytes.byteLength}:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;
    const input = new Uint8Array(bytes);
    const candidates = this.sharedDecodes.get(key);
    for (const candidate of candidates ?? []) {
      const previous = new Uint8Array(candidate.bytes);
      const words = new Uint32Array(bytes, 0, bytes.byteLength >>> 2);
      const previousWords = new Uint32Array(candidate.bytes, 0, words.length);
      let equal = true;
      for (let i = 0; i < words.length; i++) {
        if (words[i] !== previousWords[i]) { equal = false; break; }
      }
      for (let i = words.length * 4; equal && i < input.length; i++) {
        if (input[i] !== previous[i]) { equal = false; break; }
      }
      if (equal) return candidate.promise;
    }
    // decodeAudioData detaches its argument, so preserve the original for
    // collision-safe comparisons while decoding a copy.
    while (this.sharedDecodeBytes + bytes.byteLength > SHARED_DECODE_BUDGET) {
      const oldest = this.sharedDecodes.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      const removed = this.sharedDecodes.get(oldest)!;
      for (const item of removed) this.sharedDecodeBytes -= item.bytes.byteLength;
      this.sharedDecodes.delete(oldest);
    }
    const entry: SharedDecode = { bytes, promise: context.decodeAudioData(bytes.slice(0)) };
    const list = this.sharedDecodes.get(key) ?? [];
    list.push(entry);
    this.sharedDecodes.set(key, list);
    this.sharedDecodeBytes += bytes.byteLength;
    void entry.promise.catch(() => {
      const current = this.sharedDecodes.get(key);
      const index = current?.indexOf(entry) ?? -1;
      if (current && index >= 0) {
        current.splice(index, 1);
        this.sharedDecodeBytes -= entry.bytes.byteLength;
        if (!current.length) this.sharedDecodes.delete(key);
      }
    });
    return entry.promise;
  }

  play(sound: Sound, entityId: string, startMs = 0, durationMs?: number, tracked = true): (() => void) | void {
    if (!sound.duration) return;
    const context = this.ensure(true);
    if (!context) {
      return;
    }
    const buffer = this.buffers.get(sound.fileurl);
    const volume = this.volume;
    const speed = this.speed;
    if (!buffer) {
      const ticket = this.ticket(entityId, false, tracked, sound.fileurl);
      let entry: Playing | undefined;
      void this.buffer(sound).then((loaded) => {
        if (this.claim(ticket) && loaded) {
          entry = this.start(loaded, entityId, startMs, durationMs, false, tracked, volume, speed);
        }
      });
      return () => {
        ticket.live = false;
        this.pending.delete(ticket);
        if (entry) this.stopEntry(entry);
      };
    }
    const entry = this.start(buffer, entityId, startMs, durationMs, false, tracked, volume, speed);
    return () => { if (entry) this.stopEntry(entry); };
  }

  playBgm(sound: Sound): void {
    // Cancel earlier background music requests so overlapping loads cannot start duplicate tracks.
    this.stopBgm();
    if (!sound.duration) return;
    if (!this.ensure(true)) return;
    const buffer = this.buffers.get(sound.fileurl);
    if (!buffer) {
      const ticket = this.ticket('', true, true, sound.fileurl);
      void this.buffer(sound).then((loaded) => {
        if (this.claim(ticket) && loaded) {
          this.start(loaded, '', 0, undefined, true);
        }
      });
      return;
    }
    this.start(buffer, '', 0, undefined, true);
  }

  private ticket(entityId: string, bgm: boolean, tracked: boolean, url: string) {
    const item = { entityId, bgm, live: true, tracked, url };
    this.pending.add(item);
    return item;
  }

  private claim(item: { entityId: string; bgm: boolean; live: boolean; tracked: boolean; url: string }): boolean {
    this.pending.delete(item);
    return item.live;
  }

  private cancel(matches: (item: { entityId: string; bgm: boolean; tracked: boolean }) => boolean): void {
    for (const item of this.pending) {
      if (matches(item)) {
        item.live = false;
        this.pending.delete(item);
      }
    }
  }

  // Background music plays once at full volume and ignores sound volume, speed, and stop blocks.
  private start(
    buffer: AudioBuffer,
    entityId: string,
    startMs: number,
    durationMs: number | undefined,
    bgm: boolean,
    tracked = true,
    volume = this.volume,
    speed = this.speed,
  ): Playing | undefined {
    const context = this.ensure(true);
    if (!context || !this.master) {
      return;
    }
    const duration = durationMs === undefined ? buffer.duration : Math.max(0, durationMs || 0) / 1000;
    if (!duration) return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = bgm ? 1 : tracked ? this.speed : speed;
    const gain = context.createGain();
    if (!bgm && !tracked) gain.gain.value = volume;
    source.connect(gain);
    gain.connect(bgm || !tracked ? context.destination : this.master);
    const offset = Math.max(0, startMs || 0) / 1000;
    const entry: Playing = { source, gain, entityId, tracked, finish: () => {
      source.onended = null;
      source.disconnect?.();
      gain.disconnect?.();
      this.playing.delete(entry);
      if (this.bgm === entry) this.bgm = null;
    } };
    source.start(0, offset, duration);
    // Entry ends the instance after the original duration even when playback slows down.
    source.stop(context.currentTime + duration);
    source.onended = entry.finish;
    if (bgm) {
      this.bgm = entry;
    } else {
      this.playing.add(entry);
    }
    return entry;
  }

  // Stopping sounds leaves background music playing, matching Entry.
  stopAll(): void {
    this.cancel((item) => !item.bgm && item.tracked);
    for (const entry of [...this.playing]) {
      if (entry.tracked) this.stopEntry(entry);
    }
  }

  // Pause sound instances in place rather than discarding them.
  pause(): void {
    this.paused = true;
    void this.context?.suspend().catch(() => undefined);
  }

  resume(): void {
    this.paused = false;
    void this.context?.resume().catch(() => undefined);
  }

  // Release the audio context because browsers limit the number per page.
  close(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.stopAll();
    this.cancel(() => true);
    for (const entry of [...this.playing]) this.stopEntry(entry);
    this.stopBgm();
    this.buffers.clear();
    this.clearSharedDecodes();
    this.loading.clear();
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.master = null;
  }

  stopEntity(entityId: string): void {
    this.cancel((item) => !item.bgm && item.tracked && item.entityId === entityId);
    for (const entry of [...this.playing]) {
      if (entry.tracked && entry.entityId === entityId) {
        this.stopEntry(entry);
      }
    }
  }

  stopExcept(entityId: string): void {
    this.cancel((item) => !item.bgm && item.tracked && item.entityId !== entityId);
    for (const entry of [...this.playing]) {
      if (entry.tracked && entry.entityId !== entityId) {
        this.stopEntry(entry);
      }
    }
  }

  stopBgm(): void {
    this.cancel((item) => item.bgm);
    if (this.bgm) {
      this.stopEntry(this.bgm);
      this.bgm = null;
    }
  }

  private stopEntry(entry: Playing): void {
    try {
      entry.source.stop();
    } catch {
    }
    // A suspended context may delay ended events until the next resume.
    entry.finish();
    this.playing.delete(entry);
  }

  setVolume(volume: number): void {
    this.volume = volume;
    if (this.master) {
      this.master.gain.value = volume;
    }
  }

  getVolume(): number {
    return this.volume;
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    for (const entry of this.playing) {
      if (entry.tracked) entry.source.playbackRate.value = speed;
    }
  }

  getSpeed(): number {
    return this.speed;
  }
}

// Map Entry voices to available Korean browser voices because Clova voices are unavailable locally.
const SPEAKERS: Record<string, { pitch: number; rate: number }> = {
  kyuri: { pitch: 1.05, rate: 1 },
  jinho: { pitch: 0.8, rate: 1 },
  hana: { pitch: 1.1, rate: 0.95 },
  dinna: { pitch: 1.15, rate: 0.95 },
  brown: { pitch: 0.85, rate: 0.95 },
  minions: { pitch: 1.5, rate: 1.15 },
  sally: { pitch: 1.25, rate: 1.05 },
  nsabina: { pitch: 1, rate: 0.95 },
  nmammon: { pitch: 0.7, rate: 0.9 },
  nmeow: { pitch: 1.6, rate: 1.1 },
  nwoof: { pitch: 0.75, rate: 1 },
};

export class SpeechSynthesisEngine {
  private voice: SpeechSynthesisVoice | null = null;
  private looked = false;
  private readonly utterances = new Map<SpeechSynthesisUtterance, () => void>();
  private readonly voicesChanged = () => { this.looked = false; this.voice = null; };

  // Retry voice lookup until the browser finishes loading Korean voices.
  private korean(): SpeechSynthesisVoice | null {
    const synth = (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis;
    if (this.voice || !synth) {
      return this.voice;
    }
    const voices = synth.getVoices();
    if (!voices.length) {
      if (!this.looked) {
        this.looked = true;
        synth.addEventListener?.('voiceschanged', this.voicesChanged, { once: true });
      }
      return null;
    }
    const korean = voices.filter((item) => item.lang.replace('_', '-').startsWith('ko'));
    this.voice = korean.find((item) => item.localService) ?? korean[0] ?? null;
    return this.voice;
  }

  speak(text: string, voice: { speaker?: string; speed: number; pitch: number; volume: number }): Promise<void> {
    const synth = (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis;
    if (!synth || !text) {
      return Promise.resolve();
    }
    const utterance = new SpeechSynthesisUtterance(text);
    const speaker = SPEAKERS[voice.speaker ?? 'kyuri'] ?? SPEAKERS.kyuri!;
    const picked = this.korean();
    if (picked) {
      utterance.voice = picked;
    }
    utterance.lang = picked?.lang ?? 'ko-KR';
    // Positive Entry codes mean slower speech and lower pitch.
    utterance.rate = Math.max(0.1, Math.min(10, speaker.rate * (1 - voice.speed * 0.1)));
    utterance.pitch = Math.max(0, Math.min(2, speaker.pitch * (1 - voice.pitch * 0.1)));
    utterance.volume = voice.volume;
    return new Promise((resolve) => {
      const finish = () => {
        this.utterances.delete(utterance);
        utterance.onend = null; utterance.onerror = null;
        resolve();
      };
      this.utterances.set(utterance, finish);
      utterance.onend = finish;
      utterance.onerror = finish;
      synth.speak(utterance);
    });
  }

  pause(): void {
    (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis?.pause();
  }

  resume(): void {
    (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis?.resume();
  }

  stop(): void {
    const synth = (globalThis as { speechSynthesis?: SpeechSynthesis }).speechSynthesis;
    synth?.removeEventListener?.('voiceschanged', this.voicesChanged);
    this.looked = false;
    synth?.cancel();
    for (const finish of this.utterances.values()) finish();
  }
}

const TTS_ORIGIN = 'https://playentry.org';
const TTS_PATH = '/api/expansionBlock/tts/read.mp3';
// Entry refuses empty text and text longer than this limit.
const TTS_MAX_CHARS = 2500;

interface Reading {
  audio: HTMLAudioElement;
  end(): void;
}

// Use Entry's TTS audio when available, with browser speech synthesis as a fallback.
export class EntryTtsEngine implements SpeechEngine {
  private readonly fallback = new SpeechSynthesisEngine();
  private readonly playing = new Set<Reading>();

  private address(text: string, voice: VoiceProps): string {
    // Match Entry's encodeURI of the whole query; ampersands in text remain query separators.
    const query = encodeURI(Object.entries({
      text,
      speaker: voice.speaker || 'kyuri',
      speed: String(voice.speed || 0),
      pitch: String(voice.pitch || 0),
      volume: String(voice.volume ?? 1),
    }).map(([key, value]) => `${key}=${value}`).join('&'));
    const here = (globalThis as { location?: Location }).location?.origin;
    return `${here === TTS_ORIGIN ? '' : TTS_ORIGIN}${TTS_PATH}?${query}`;
  }

  async speak(text: string, voice: VoiceProps): Promise<void> {
    const original = String(text ?? '');
    if (!original || original.length > TTS_MAX_CHARS) {
      return;
    }
    const message = original.trim();
    const Ctor = (globalThis as { Audio?: typeof Audio }).Audio;
    if (Ctor && (await this.play(new Ctor(this.address(message, voice)), voice))) {
      return;
    }
    await this.fallback.speak(message, voice);
  }

  private play(audio: HTMLAudioElement, voice: VoiceProps): Promise<boolean> {
    audio.volume = Math.max(0, Math.min(1, voice.volume ?? 1));
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (played: boolean) => {
        if (settled) {
          return;
        }
        settled = true;
        audio.removeEventListener?.('ended', ended);
        audio.removeEventListener?.('error', failed);
        audio.pause();
        audio.removeAttribute?.('src');
        audio.load?.();
        this.playing.delete(reading);
        resolve(played);
      };
      // Stopping the work must end the TTS wait too.
      const reading: Reading = { audio, end: () => finish(true) };
      const ended = () => finish(true), failed = () => finish(false);
      audio.addEventListener('ended', ended);
      audio.addEventListener('error', failed);
      this.playing.add(reading);
      audio.play().catch(() => finish(false));
    });
  }

  pause(): void {
    for (const reading of this.playing) {
      reading.audio.pause();
    }
    this.fallback.pause();
  }

  resume(): void {
    for (const reading of this.playing) {
      void reading.audio.play().catch(() => undefined);
    }
    this.fallback.resume();
  }

  stop(): void {
    for (const reading of [...this.playing]) {
      reading.audio.pause();
      reading.end();
    }
    this.fallback.stop();
  }
}
