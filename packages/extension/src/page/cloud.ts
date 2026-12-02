import type { RealtimeOperation, VariableStore } from '../../../vm/src/runtime/engine.ts';
import type { VariableValue } from '../../../vm/src/runtime/model.ts';

export type CloudStatus = 'idle' | 'connected' | 'offline' | 'uncertain' | 'disposed';

export function cloudStatusMessage(status: CloudStatus): string {
  if (status === 'uncertain') return '실시간 데이터 연결이 끊겼습니다. 일부 변경의 서버 반영 여부를 확인할 수 없습니다.';
  if (status === 'offline') return '실시간 데이터 연결이 끊겨 변경 사항이 동기화되지 않습니다.';
  return '';
}

export class CloudClient implements VariableStore {
  private ws: WebSocket | null = null;
  private status: CloudStatus = 'idle';
  private statusListener?: (status: CloudStatus) => void;
  private forgottenAcknowledgements = false;

  setStatusListener(listener: (status: CloudStatus) => void): void {
    this.statusListener = listener;
    try { listener(this.status); } catch { /* A UI observer cannot interrupt cloud operations. */ }
  }
  private setStatus(status: CloudStatus): void {
    this.status = status;
    try { this.statusListener?.(status); } catch { /* A UI observer cannot interrupt cloud operations. */ }
  }
  private connectTask: Promise<void> | null = null;
  private pingTimer: number = 0;
  private msgId: number = 0;
  private readonly acknowledgements = new Map<number, { apply: boolean; resolve: () => void; reject: (error: Error) => void }>();
  private readonly legacyAcknowledgements = new Set<number>();
  private clearSequence?: () => void;
  private uncertainSequence?: () => boolean;
  private readonly projectId: string;
  private values = new Map<string, any>();
  private onRemoteChange?: (id?: string) => void;
  private readonly csrfToken: string;
  private readonly connectTimeoutMs: number;
  private entropyIdToEntryId: Map<string, string>;
  private entryIdToEntropyId: Map<string, string>;
  private variableMongoIds: Map<string, string>;
  private readonly controller = new AbortController();

  constructor(
    projectId: string,
    csrfToken: string,
    initialVariables: any[],
    entropyIdToEntryId: Map<string, string>,
    entryIdToEntropyId: Map<string, string>,
    variableMongoIds: Map<string, string>,
    connectTimeoutMs = 15000,
  ) {
    this.projectId = projectId;
    this.csrfToken = csrfToken;
    this.connectTimeoutMs = connectTimeoutMs;
    this.entropyIdToEntryId = entropyIdToEntryId;
    this.entryIdToEntropyId = entryIdToEntropyId;
    this.variableMongoIds = variableMongoIds;

    for (const v of initialVariables) {
      if (v.id) {
        const entropyId = this.entryIdToEntropyId.get(String(v.id));
        if (entropyId) {
          if (v.variableType === 'list') {
            this.values.set(entropyId, (Array.isArray(v.array) ? v.array : []).map((item: any) => ({
              data: item && typeof item === 'object' && 'data' in item ? item.data : item,
              key: item && typeof item === 'object' ? item.key || item._key || this.generateKey() : this.generateKey(),
            })));
          } else {
            this.values.set(entropyId, v.value ?? 0);
          }
        }
      }
    }
  }

  connect(): Promise<void> {
    if (this.connectTask) return this.connectTask;
    if (!this.entropyIdToEntryId.size || this.controller.signal.aborted || this.ws) return Promise.resolve();
    const task = this.connectOnce();
    this.connectTask = task;
    void task.then(() => { if (this.connectTask === task) this.connectTask = null; });
    return task;
  }

  private connectOnce(): Promise<void> {
    return new Promise(resolve => {
      let settled = false;
      let socket: WebSocket | null = null;
      // Entry queues broadcasts until the initial snapshot is installed.
      let pending: any[] | null = [];
      let snapshotSequence = 0;
      let snapshotSequences: Record<string, number> = {};
      let welcomed = false;
      let offline = false;
      let gapTimer: ReturnType<typeof setTimeout> | undefined;
      const held = new Map<number, any>();
      const liveHeld = new Map<number, { action: any; apply: boolean; done: () => void; abort: () => void }>();
      this.uncertainSequence = () => [...liveHeld.values()].some(entry => entry.done !== entry.abort);
      this.clearSequence = () => {
        clearTimeout(gapTimer);
        for (const entry of liveHeld.values()) entry.abort();
        liveHeld.clear();
      };
      let incoming: { variables: any[]; lists: Record<string, any[]>; isOffline: boolean; seq: number; snapshotSeq: Record<string, number> } | null = null;
      const request = new AbortController();
      const finish = (ready: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(gapTimer);
        pending = null;
        this.controller.signal.removeEventListener('abort', aborted);
        if (ready) this.setStatus('connected');
        else if (!this.controller.signal.aborted && this.status !== 'uncertain') this.setStatus('offline');
        if (!ready) {
          this.rejectAcknowledgements();
          request.abort();
          clearInterval(this.pingTimer);
          this.pingTimer = 0;
          if (socket) {
            socket.onmessage = null; socket.onerror = null; socket.onclose = null;
            if (this.ws === socket) this.ws = null;
            socket.close();
          }
        }
        resolve();
      };
      const aborted = () => finish(false);
      let timer = setTimeout(() => finish(false), this.connectTimeoutMs);
      this.controller.signal.addEventListener('abort', aborted, { once: true });
      const progress = () => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(false), this.connectTimeoutMs);
      };
      const replay = (skipGap = false) => {
        if (!welcomed || !pending || settled) return;
        clearTimeout(gapTimer);
        gapTimer = undefined;
        const apply = (action: any) => {
          try { this.handleAction(action); }
          catch { console.warn('Cloud action could not be applied'); }
        };
        const drain = (allowGap: boolean) => {
          while (held.size) {
            let next = snapshotSequence + 1;
            if (!held.has(next)) {
              if (!allowGap) return;
              next = Infinity;
              for (const sequence of held.keys()) if (sequence < next) next = sequence;
            }
            allowGap = false;
            const action = held.get(next);
            held.delete(next);
            snapshotSequence = next;
            if (!(next <= (snapshotSequences[String(action.id)] ?? 0))) apply(action);
          }
        };
        // Unsequenced legacy operations keep arrival order relative to any
        // sequenced operation that can already be applied.
        for (const action of pending.splice(0)) {
          if (snapshotSequence && Number.isSafeInteger(action?.seq) && action.seq > 0) {
            if (action.seq > snapshotSequence && !held.has(action.seq)) held.set(action.seq, action);
            drain(false);
          } else if (!this.initialListActionApplied(action)) apply(action);
        }
        drain(skipGap);
        if (held.size) {
          gapTimer = setTimeout(() => replay(true), 1500);
          return;
        }
        finish(true);
        if (offline) { this.setStatus('offline'); this.dispose(); }
      };
      const welcome = (payload: any) => {
        if (welcomed || settled) return;
        incoming = null;
        this.handleWelcome(payload);
        snapshotSequence = Number.isSafeInteger(payload.seq) && payload.seq > 0 ? payload.seq : 0;
        snapshotSequences = payload.snapshotSeq && typeof payload.snapshotSeq === 'object' ? payload.snapshotSeq : {};
        welcomed = true;
        offline = !!payload.isOffline;
        replay();
      };
      const receiveLive = (action: any, done: () => void = () => {}, apply = true, abort = done) => {
        const seq = action?.seq;
        if (!snapshotSequence || !Number.isSafeInteger(seq) || seq <= 0) {
          if (apply) this.handleAction(action);
          done();
          return;
        }
        if (seq <= snapshotSequence || liveHeld.has(seq)) { done(); return; }
        liveHeld.set(seq, { action, done, apply, abort });
        drainLive(false);
      };
      const drainLive = (skipGap: boolean) => {
        clearTimeout(gapTimer);
        gapTimer = undefined;
        let canSkip = skipGap;
        while (liveHeld.size) {
          let next = snapshotSequence + 1;
          if (!liveHeld.has(next)) {
            if (!canSkip) break;
            next = Math.min(...liveHeld.keys());
          }
          canSkip = false;
          const entry = liveHeld.get(next)!;
          liveHeld.delete(next);
          snapshotSequence = next;
          try {
            if (entry.apply && !(next <= (snapshotSequences[String(entry.action.id)] ?? 0))) this.handleAction(entry.action);
          } catch {
            console.warn('Cloud action could not be applied');
          } finally { entry.done(); }
        }
        if (liveHeld.size) gapTimer = setTimeout(() => drainLive(true), 1500);
      };
      const disconnected = () => {
        if (this.ws !== socket) return;
        const uncertain = this.forgottenAcknowledgements || this.acknowledgements.size > 0 || this.legacyAcknowledgements.size > 0 || [...liveHeld.values()].some(entry => entry.done !== entry.abort);
        this.setStatus(uncertain ? 'uncertain' : 'offline');
        clearInterval(this.pingTimer);
        this.clearSequence?.();
        this.clearSequence = undefined;
        this.rejectAcknowledgements();
        this.ws = null;
        finish(false);
      };
      void (async () => {
        try {
          const response = await fetch("https://playentry.org/graphql/GET_CLOUD_SERVER_INFO", {
            method: "POST",
            credentials: "include",
            signal: request.signal,
            headers: {
              "content-type": "application/json",
              "csrf-token": this.csrfToken
            },
            body: JSON.stringify({
              query: `
                query GET_CLOUD_SERVER_INFO($id: ID!) {
                    cloudServerInfo(id: $id) {
                        url
                        query
                    }
                }
              `,
              variables: { id: this.projectId }
            })
          });
          const data = await response.json();
          if (settled || this.controller.signal.aborted) return;
          const info = data?.data?.cloudServerInfo;
          if (!info || !info.url || !info.query) { finish(false); return; }
      
          let baseUrl = info.url.replace(/^http/, 'ws');
          if (!baseUrl.includes('/cv')) {
            baseUrl = baseUrl.replace(/\/$/, '') + '/cv';
          }
          const wsUrl = baseUrl + `/?type=undefined&q=${info.query}&stream=1&EIO=3&transport=websocket`;
      
          socket = new WebSocket(wsUrl);
          this.ws = socket;

          this.ws.onmessage = (event) => {
            if (this.ws !== socket || this.controller.signal.aborted) return;
            const msg = String(event.data);
            if (msg.startsWith('0')) {
              const packet = JSON.parse(msg.slice(1));
          
              // Send 40 to open the Socket.IO namespace after the Engine.IO handshake.
              this.ws?.send('40');

              if (packet.pingInterval) {
                clearInterval(this.pingTimer);
                this.pingTimer = window.setInterval(() => {
                  if (this.ws?.readyState === WebSocket.OPEN) {
                    this.ws.send('2');
                  }
                }, packet.pingInterval);
              }
            } else if (msg === '3') {
            } else if (msg === '2') {
              if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('3');
            } else if (msg.startsWith('4')) {
              const type = msg.charAt(1);
              if (type === '2') {
                const bracketIdx = msg.indexOf('[');
                if (bracketIdx !== -1) {
                  try {
                    const arr = JSON.parse(msg.slice(bracketIdx));
                    if (arr[0] === 'welcome' && arr[1]) {
                      welcome(arr[1]);
                    } else if (arr[0] === 'welcome:begin' && arr[1] && !welcomed) {
                      const variables = Array.isArray(arr[1].variables) ? arr[1].variables : [];
                      const lists: Record<string, any[]> = Object.create(null);
                      for (const variable of variables) {
                        if (variable.variableType === 'list') {
                          variable.array = [];
                          lists[String(variable.id)] = variable.array;
                        }
                      }
                      incoming = { variables, lists, isOffline: !!arr[1].isOffline, seq: arr[1].seq, snapshotSeq: Object.create(null) };
                      progress();
                    } else if (arr[0] === 'welcome:chunk' && !welcomed) {
                      const chunk = arr[1] ?? {};
                      const list = incoming?.lists[String(chunk.id)];
                      const keys = chunk.keys === undefined ? [] : chunk.keys;
                      const values = chunk.values === undefined ? [] : chunk.values;
                      if (!incoming || !Array.isArray(keys) || !Array.isArray(values) || keys.length !== values.length) {
                        finish(false);
                        return;
                      }
                      if (list) {
                        incoming.snapshotSeq[String(chunk.id)] = chunk.seq;
                        for (let index = 0; index < keys.length; index++) list.push({ key: keys[index], data: values[index] });
                      }
                      // Socket.IO event callbacks use an ACK packet with the same id.
                      const ack = /^42(\d+)\[/.exec(msg);
                      if (ack && this.ws?.readyState === WebSocket.OPEN) this.ws.send(`43${ack[1]}[]`);
                      progress();
                    } else if (arr[0] === 'welcome:end' && incoming && !welcomed) {
                      const snapshot = incoming;
                      incoming = null;
                      welcome(snapshot);
                    } else if (arr[0] === 'action' && arr[1]) {
                      if (pending) { pending.push(arr[1]); replay(); }
                      else receiveLive(arr[1]);
                    } else if (arr[0] === 'reset' && arr[1]) {
                      this.handleWelcome({ variables: arr[1] });
                    } else if (arr[0] === 'check') {
                      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('42' + JSON.stringify(['imAlive', arr[1]]));
                    } else if (arr[0] === 'changeMode' && arr[1] === 'offline') {
                      this.setStatus(this.acknowledgements.size || this.legacyAcknowledgements.size || this.forgottenAcknowledgements || this.uncertainSequence?.() ? 'uncertain' : 'offline');
                      finish(false);
                      this.dispose();
                    } else if (arr[0] === 'blocked') {
                      finish(false);
                    }
                
                  } catch (e) {
                    console.error('Cloud parsing error', e);
                  }
                }
              } else if (type === '1' || type === '4') {
                // Socket.IO can disconnect or reject its namespace without
                // first closing the underlying Engine.IO WebSocket.
                // Pending operations cannot receive an acknowledgement then.
                if (settled) {
                  socket?.close();
                  disconnected();
                } else finish(false);
              } else if (type === '3') {
                const match = /^43(\d+)(\[.*)$/.exec(msg);
                if (match) {
                  const ackId = Number(match[1]);
                  const ack = this.acknowledgements.get(ackId);
                  if (ack) {
                    this.acknowledgements.delete(ackId);
                    try {
                      const [updated, operation] = JSON.parse(match[2]!);
                      if (updated && operation) receiveLive(operation, ack.resolve, ack.apply, () => ack.reject(new Error('Cloud connection closed before sequence completed')));
                      else ack.resolve();
                    } catch { ack.reject(new Error('Invalid cloud acknowledgement')); }
                  } else if (this.legacyAcknowledgements.delete(ackId)) {
                    try {
                      const [updated, operation] = JSON.parse(match[2]!);
                      if (updated && operation) receiveLive(operation, undefined, false);
                    } catch { /* Ignore malformed acknowledgements for legacy fire-and-forget writes. */ }
                  }
                }
              }
            }
          };

          this.ws.onerror = (e) => { console.error("[CloudClient] Socket error", e); finish(false); };

          this.ws.onclose = disconnected;
        } catch (e) {
          if (!settled && !this.controller.signal.aborted) console.warn("Cloud connect error", e);
          finish(false);
        }
      })();
    });
  }

  setChangeListener(listener: (id?: string) => void) {
    this.onRemoteChange = listener;
  }

  private handleWelcome(payload: any) {
    const raw = payload.variables;
    const vars: any[] = Array.isArray(raw) ? raw : raw && typeof raw === 'object'
      ? ['variable', 'slide', 'list'].flatMap(type => Object.values(raw[type] ?? {})) : [];
    for (const v of vars) {
      const entryId = String(v.id);
      const entropyId = this.entryIdToEntropyId.get(entryId) ?? (v._id ? this.entryIdToEntropyId.get(String(v._id)) : undefined);
      if (!entropyId) continue;
      if (v._id) {
        this.variableMongoIds.set(entropyId, String(v._id));
        this.entryIdToEntropyId.set(String(v._id), entropyId);
      }
      
      if (v.variableType === 'list') {
        const items = Array.isArray(v.array) ? v.array : Array.isArray(v.list) ? v.list : [];
        const list = items.map((item: any) => ({
          data: item && typeof item === 'object' && 'data' in item ? item.data
            : v.value && typeof v.value === 'object' && !Array.isArray(v.value) ? v.value[item] ?? item : item,
          key: item && typeof item === 'object' ? item.key || item._key || this.generateKey()
            : v.value && typeof v.value === 'object' && !Array.isArray(v.value) ? String(item) : this.generateKey()
        }));
        this.values.set(entropyId, list);
      } else {
        this.values.set(entropyId, v.value ?? v.data ?? 0);
      }
    }
    this.onRemoteChange?.();
  }

  private handleAction(action: any) {
    const entryId = String(action.id);
    const entropyId = this.entryIdToEntropyId.get(entryId) ?? (action._id ? this.entryIdToEntropyId.get(String(action._id)) : undefined);
    if (!entropyId) return;
    if (action._id) {
      this.variableMongoIds.set(entropyId, String(action._id));
      this.entryIdToEntropyId.set(String(action._id), entropyId);
    }
    
    if (action.variableType === 'variable' || action.variableType === 'slide') {
      if (action.type === 'set') {
        this.values.set(entropyId, action.value ?? action.data);
        this.onRemoteChange?.(entropyId);
      }
    } else if (action.variableType === 'list') {
      let arr = this.values.get(entropyId) as any[] | undefined;
      if (!arr) {
        arr = [];
        this.values.set(entropyId, arr);
      }
      const byKey = action.key ? arr.findIndex(item => item.key === action.key) : -1;
      const index = action.key ? byKey : action.index;
      if (action.type === 'insert') {
        // Entry's server may supply the item before which the insertion was
        // ordered. Indices alone can be stale after another user's edit.
        const anchor = typeof action.anchor === 'string' && action.anchor
          ? arr.findIndex(item => item.key === action.anchor) : -1;
        const position = action.anchor === '' ? arr.length : anchor >= 0 ? anchor : action.index;
        arr.splice(position, 0, { data: action.data, key: action.key || this.generateKey() });
      } else if (action.type === 'append') {
        arr.push({ data: action.data, key: action.key || this.generateKey() });
      } else if (action.type === 'delete') {
        if (Number.isInteger(index) && index >= 0 && index < arr.length) arr.splice(index, 1);
      } else if (action.type === 'replace') {
        if (Number.isInteger(index) && index >= 0 && arr[index]) {
          arr[index].data = action.data;
          if (action.newKey) arr[index].key = action.newKey;
        }
      }
      this.onRemoteChange?.(entropyId);
    }
  }

  // Before welcome, a legacy server may both include a list item in its
  // snapshot and broadcast its insertion. Keys identify the duplicate.
  private initialListActionApplied(action: any): boolean {
    if (action?.variableType !== 'list' || (action.type !== 'append' && action.type !== 'insert') || !action.key) return false;
    const entropyId = this.entryIdToEntropyId.get(String(action.id))
      ?? (action._id ? this.entryIdToEntropyId.get(String(action._id)) : undefined);
    const list = entropyId ? this.values.get(entropyId) : undefined;
    return Array.isArray(list) && list.some(item => item.key === action.key);
  }

  read(key: string): VariableValue | Array<{ data: VariableValue }> | undefined {
    return this.values.get(key);
  }

  canApplyRealtime(key: string): boolean {
    return !this.controller.signal.aborted && this.entropyIdToEntryId.has(key) && this.values.has(key);
  }

  applyRealtime(key: string, operation: RealtimeOperation): Promise<void> {
    const entryId = this.entropyIdToEntryId.get(key);
    if (!entryId) return Promise.resolve();
    const list = operation.type === 'set' ? undefined : this.values.get(key);
    const action: any = { id: entryId, variableType: operation.type === 'set' ? operation.variableType ?? 'variable' : 'list', type: operation.type };
    const mongoId = this.variableMongoIds.get(key);
    if (mongoId) action._id = mongoId;
    if (operation.type === 'set') action.value = operation.value;
    else if (operation.type === 'append') action.data = operation.data;
    else {
      action.index = operation.index;
      if (operation.type === 'insert') {
        action.data = operation.data;
        action.beforeKey = list?.[operation.index]?.key;
      } else {
        const item = list?.[operation.index];
        if (!item) return Promise.reject(new Error('Cloud list item not found'));
        action.key = item.key;
        if (operation.type === 'replace') action.data = operation.data;
      }
    }
    if (this.ws?.readyState !== WebSocket.OPEN) {
      if (operation.type === 'append' || operation.type === 'insert') action.key = this.generateKey();
      if (operation.type === 'replace') action.newKey = this.generateKey();
      this.handleAction(action);
      return Promise.resolve();
    }
    const id = this.msgId++;
    return new Promise((resolve, reject) => {
      this.acknowledgements.set(id, { apply: true, resolve, reject });
      try { this.ws!.send('42' + id + JSON.stringify(['action', action])); }
      catch (error) {
        this.acknowledgements.delete(id);
        reject(error);
      }
    });
  }

  private generateKey() {
    return Math.random().toString(36).substring(2) + Date.now().toString(36);
  }

  write(key: string, value: VariableValue | Array<{ data: VariableValue }>): void {
    const isList = Array.isArray(value);
    
    if (!isList) {
      if (this.values.get(key) !== value) {
        this.values.set(key, value);
        this.sendAction(key, "variable", { type: "set", value, data: value });
      }
      return;
    }

    let oldArr = (this.values.get(key) as any[]) || [];
    const newArr = value as any[];
    const diffs: any[] = [];

    let prefix = 0;
    while (prefix < oldArr.length && prefix < newArr.length && oldArr[prefix].data === newArr[prefix].data) {
      prefix++;
    }
    let suffix = 0;
    while (suffix < oldArr.length - prefix && suffix < newArr.length - prefix && oldArr[oldArr.length - 1 - suffix].data === newArr[newArr.length - 1 - suffix].data) {
      suffix++;
    }

    const deleteCount = oldArr.length - prefix - suffix;
    const insertCount = newArr.length - prefix - suffix;
    const replaceCount = Math.min(deleteCount, insertCount);

    for (let i = 0; i < replaceCount; i++) {
      const currentKey = oldArr[prefix + i].key;
      const newKey = this.generateKey();
      diffs.push({ type: 'replace', index: prefix + i, data: newArr[prefix + i].data, key: currentKey, newKey });
      oldArr[prefix + i].data = newArr[prefix + i].data;
      oldArr[prefix + i].key = newKey;
    }

    const remainingDelete = deleteCount - replaceCount;
    const at = prefix + replaceCount;
    for (let i = 0; i < remainingDelete; i++) {
      diffs.push({ type: 'delete', index: at, key: oldArr[at + i].key });
    }
    if (remainingDelete) oldArr.splice(at, remainingDelete);

    // Rebuild once instead of shifting the suffix for every inserted item.
    const inserted = [];
    for (let i = 0; i < insertCount - replaceCount; i++) {
      const item = { data: newArr[at + i].data, key: this.generateKey() };
      diffs.push({ type: 'insert', index: at + i, ...item });
      inserted.push(item);
    }
    if (inserted.length) oldArr = oldArr.slice(0, at).concat(inserted, oldArr.slice(at));
    this.values.set(key, oldArr);

    for (const diff of diffs) {
      this.sendAction(key, "list", diff);
    }
  }

  private sendAction(entropyId: string, variableType: string, actionData: any) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      const entryId = this.entropyIdToEntryId.get(entropyId);
      const _id = this.variableMongoIds.get(entropyId);
      if (!entryId) return;

      const id = this.msgId++;
      // Legacy writes already update the local cache. Their ACK advances the
      // shared server sequence without applying that optimistic change again.
      if (this.legacyAcknowledgements.size >= 4096) { this.forgottenAcknowledgements = true; this.legacyAcknowledgements.delete(this.legacyAcknowledgements.values().next().value!); }
      this.legacyAcknowledgements.add(id);
      const payload = '42' + id + JSON.stringify(["action", {
        ...(_id ? { _id } : {}),
        id: entryId,
        variableType,
        ...actionData
      }]);
      this.ws.send(payload);
    }
  }

  private rejectAcknowledgements(): void {
    this.legacyAcknowledgements.clear();
    const pending = [...this.acknowledgements.values()];
    this.acknowledgements.clear();
    for (const ack of pending) ack.reject(new Error('Cloud connection closed before acknowledgement'));
  }

  dispose() {
    this.controller.abort();
    if (this.status === 'connected' || this.status === 'idle') this.setStatus(this.acknowledgements.size || this.legacyAcknowledgements.size || this.forgottenAcknowledgements || this.uncertainSequence?.() ? 'uncertain' : 'disposed');
    clearInterval(this.pingTimer);
    this.clearSequence?.();
    this.clearSequence = undefined;
    this.rejectAcknowledgements();
    this.onRemoteChange = undefined;
    this.statusListener = undefined;
    this.uncertainSequence = undefined;
    if (this.ws) {
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.close();
      this.ws = null;
    }
  }
}
