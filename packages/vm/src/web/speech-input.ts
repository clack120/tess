import type { SpeechInput, SpeechLanguage } from '../runtime/engine.ts';

// Entry sends 16 kHz mono 16-bit PCM, one small WAV file per audio callback.
const RATE = 16_000;
const ENTRY_ORIGIN = 'https://playentry.org';
// Entry's server answers these strings before the result (`["text"]` as JSON).
const NOT_RECOGNIZED = 'NOT_RECOGNIZED';
const END_POINT_DETECTED = 'END_POINT_DETECTED';
// After the last audio, give the recognizer this long before giving up.
const RESULT_TIMEOUT_MS = 20_000;
// Local recognition: a simple level gate decides when the speaker stopped.
const SPEECH_LEVEL = 0.02;
const SILENCE_LEVEL = 0.01;
const SILENCE_END_MS = 1_000;
const LOCAL_LANGUAGES: Record<SpeechLanguage, string> = { Kor: 'ko', Eng: 'en', Jpn: 'ja' };

type Sink = (pcm: Float32Array) => void;

// `server` returns '' for Entry's own recognizer (`/vc`, the same service Entry uses) or the
// URL of a local transcription server: whisper.cpp `/inference` or an OpenAI-compatible
// `/v1/audio/transcriptions`. A `model` query parameter is sent as the form field of that name.
export class BrowserSpeechInput implements SpeechInput {
  volume = -1;
  private opening: Promise<void> | null = null;
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private sink: Sink | null = null;
  private readonly server: () => string;

  constructor(server: () => string = () => '') {
    this.server = server;
  }

  open(): Promise<void> {
    this.opening ??= this.start().catch((error: unknown) => {
      this.opening = null;
      this.close();
      throw error;
    });
    return this.opening;
  }

  async hasInput(): Promise<boolean> {
    await this.open();
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.some((device) => device.kind === 'audioinput');
  }

  async recognize(language: SpeechLanguage, limitMs: number, timed: boolean, signal: AbortSignal): Promise<string> {
    await this.open();
    if (signal.aborted) return '';
    const server = localServer(this.server());
    return server
      ? this.recognizeLocal(server, language, limitMs, timed, signal)
      : this.recognizeEntry(language, limitMs, timed, signal);
  }

  close(): void {
    this.sink = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    void this.context?.close().catch(() => {});
    this.stream = null;
    this.context = null;
    this.opening = null;
    this.volume = -1;
  }

  private async start(): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { autoGainControl: true, noiseSuppression: true, echoCancellation: true },
    });
    const context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    // ScriptProcessor like Entry: it also runs where AudioWorklet modules cannot be loaded.
    // 512 frames, as captured from Entry (170 samples per chunk at 48 kHz).
    const processor = context.createScriptProcessor(512, 1, 1);
    const bins = new Uint8Array(analyser.frequencyBinCount);
    processor.onaudioprocess = (event) => {
      analyser.getByteFrequencyData(bins);
      let sum = 0;
      for (const bin of bins) sum += bin;
      this.volume = sum / bins.length;
      this.sink?.(resample(event.inputBuffer.getChannelData(0), context.sampleRate));
    };
    source.connect(analyser);
    analyser.connect(processor);
    // The output buffer stays silent; the connection only keeps the processor running.
    processor.connect(context.destination);
    if (context.state === 'suspended') await context.resume().catch(() => {});
    this.stream = stream;
    this.context = context;
  }

  // Entry's protocol: Socket.IO 2 on `/vc`, every chunk a binary `message` event, and string
  // `message` events back. Without `timed` the server detects the end of speech itself.
  private recognizeEntry(language: SpeechLanguage, limitMs: number, timed: boolean, signal: AbortSignal): Promise<string> {
    return new Promise((resolve) => {
      const url = new URL(`/vc/?language=${language}&EIO=3&transport=websocket`, entryOrigin());
      url.protocol = 'wss:';
      const socket = new WebSocket(url);
      socket.binaryType = 'arraybuffer';
      const held: Float32Array[] = [];
      let ready = false;
      let streaming = !timed;
      let ping: ReturnType<typeof setInterval> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let done = false;
      const finish = (text: string) => {
        if (done) return;
        done = true;
        if (this.sink === collect) this.sink = null;
        clearInterval(ping);
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        try { socket.close(); } catch { /* already closed */ }
        resolve(text);
      };
      const abort = () => finish('');
      const send = (pcm: Float32Array) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.send('451-["message",{"_placeholder":true,"num":0}]');
        const wav = encodeWav(pcm);
        const frame = new Uint8Array(wav.length + 1);
        // Engine.IO 3 marks a binary message with a leading 4.
        frame[0] = 4;
        frame.set(wav, 1);
        socket.send(frame);
      };
      const collect: Sink = (pcm) => {
        if (ready && streaming) send(pcm);
        else held.push(pcm);
      };
      const flush = () => {
        for (const pcm of held.splice(0)) send(pcm);
      };
      signal.addEventListener('abort', abort);
      this.sink = collect;
      timer = setTimeout(() => {
        if (!timed) return finish('');
        // Timed recording sends everything at the end and then waits for the text.
        this.sink = null;
        streaming = true;
        if (ready) flush();
        timer = setTimeout(() => finish(''), RESULT_TIMEOUT_MS);
      }, limitMs);
      socket.onmessage = (event) => {
        const data = typeof event.data === 'string' ? event.data : '';
        if (data.startsWith('0')) {
          const interval = Number((JSON.parse(data.slice(1)) as { pingInterval?: number }).pingInterval) || 25_000;
          ping = setInterval(() => socket.readyState === WebSocket.OPEN && socket.send('2'), interval);
          return;
        }
        if (data.startsWith('41')) return finish('');
        if (!data.startsWith('42')) return;
        let packet: unknown;
        try {
          packet = JSON.parse(data.slice(data.indexOf('[')));
        } catch {
          return;
        }
        if (!Array.isArray(packet)) return;
        const [name, body] = packet as [unknown, unknown];
        if (name === 'open') {
          ready = true;
          if (streaming) flush();
          return;
        }
        if (name !== 'message') return;
        if (body === END_POINT_DETECTED) {
          // The server has the speech; stop sending and wait for the text.
          if (!timed) this.sink = null;
          return;
        }
        if (body === NOT_RECOGNIZED) return finish('');
        const result = Array.isArray(body) ? body : parseJson(body);
        if (Array.isArray(result)) return finish(String(result[0] ?? ''));
      };
      socket.onclose = () => finish('');
      socket.onerror = () => finish('');
    });
  }

  private recognizeLocal(server: URL, language: SpeechLanguage, limitMs: number, timed: boolean, signal: AbortSignal): Promise<string> {
    return new Promise<Float32Array[]>((resolve) => {
      const chunks: Float32Array[] = [];
      let spoke = 0;
      let quiet = 0;
      let done = false;
      const stop = (keep: boolean) => {
        if (done) return;
        done = true;
        if (this.sink === collect) this.sink = null;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        resolve(keep ? chunks : []);
      };
      const abort = () => stop(false);
      const collect: Sink = (pcm) => {
        chunks.push(pcm);
        if (timed) return;
        const level = rms(pcm);
        const ms = (pcm.length / RATE) * 1000;
        if (level >= SPEECH_LEVEL) {
          spoke += ms;
          quiet = 0;
        } else if (spoke >= 200 && level < SILENCE_LEVEL && (quiet += ms) >= SILENCE_END_MS) {
          stop(true);
        }
      };
      // Like Entry, a recording without speech ends empty when the time runs out.
      const timer = setTimeout(() => stop(timed || spoke >= 200), limitMs);
      signal.addEventListener('abort', abort);
      this.sink = collect;
    }).then(async (chunks) => {
      if (!chunks.length || signal.aborted) return '';
      const form = new FormData();
      const target = new URL(server);
      form.append('file', new Blob([encodeWav(join(chunks))], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', target.searchParams.get('model') || 'whisper-1');
      target.searchParams.delete('model');
      form.append('language', LOCAL_LANGUAGES[language]);
      form.append('response_format', 'json');
      const deadline = AbortSignal.timeout(RESULT_TIMEOUT_MS);
      try {
        const response = await fetch(target, { method: 'POST', body: form, signal: AbortSignal.any([signal, deadline]) });
        if (!response.ok) return '';
        const text = await response.text();
        const parsed = parseJson(text) as { text?: unknown } | null;
        return String(parsed && typeof parsed === 'object' ? parsed.text ?? '' : text).trim();
      } catch {
        return '';
      }
    });
  }
}

function localServer(text: string): URL | null {
  const value = text.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function entryOrigin(): string {
  return /(^|\.)playentry\.org$/.test(location.hostname) ? location.origin : ENTRY_ORIGIN;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function rms(pcm: Float32Array): number {
  let sum = 0;
  for (const sample of pcm) sum += sample * sample;
  return pcm.length ? Math.sqrt(sum / pcm.length) : 0;
}

function join(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

// Linear interpolation down to 16 kHz; Entry renders through an OfflineAudioContext instead.
export function resample(input: Float32Array, rate: number): Float32Array {
  if (rate === RATE) return input.slice();
  const length = Math.floor((input.length * RATE) / rate);
  const out = new Float32Array(length);
  const step = rate / RATE;
  for (let i = 0; i < length; i += 1) {
    const at = i * step;
    const low = Math.floor(at);
    const high = Math.min(low + 1, input.length - 1);
    out[i] = input[low]! + (input[high]! - input[low]!) * (at - low);
  }
  return out;
}

// The WAV layout Entry sends: 44-byte header, mono, 16 kHz, 16-bit little-endian PCM.
export function encodeWav(pcm: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(44 + pcm.length * 2));
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, pcm[i]!));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
  }
  return bytes;
}
