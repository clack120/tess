// Camera acquisition is separate from image prediction: Entry's image
// classifier consumes an existing video and does not open a camera itself.
export class BrowserVideoInput {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private opening: Promise<void> | null = null;
  private generation = 0;
  private ready: Promise<void> | null = null;
  private defaultDevice: string | undefined;
  private shown = false;
  private horizontal = true;
  private vertical = false;
  private transparency = 50;
  private display?: (video: HTMLVideoElement | null, horizontal: boolean, vertical: boolean, transparency: number) => void;

  constructor(video: HTMLVideoElement = document.createElement('video'), display?: (video: HTMLVideoElement | null, horizontal: boolean, vertical: boolean, transparency: number) => void) {
    this.video = video;
    this.display = display;
    this.video.width = 640;
    this.video.height = 360;
    this.video.autoplay = true;
    this.video.muted = true;
    this.video.playsInline = true;
  }

  get isOpen(): boolean { return this.stream !== null; }
  // Identifies the current open request even before permission is granted.
  get version(): number { return this.generation; }

  closeIfVersion(version: number): void {
    if (this.generation === version) this.close();
  }

  // Entry initializes the camera subsystem before either on or off. It asks
  // for permission only if necessary, then enumerates available cameras.
  initialize(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('이 브라우저에서 카메라를 사용할 수 없습니다.');
        const permission = navigator.permissions ? await navigator.permissions.query({ name: 'camera' as PermissionName }) : null;
        if (!permission || permission.state !== 'granted') {
          const stream = await navigator.mediaDevices.getUserMedia({ video: true });
          stream.getTracks().forEach(track => track.stop());
        }
        const devices = await navigator.mediaDevices.enumerateDevices();
        const first = devices.find(device => device.kind === 'videoinput' && device.deviceId);
        if (!first) throw new Error('사용 가능한 카메라가 없습니다.');
        this.defaultDevice = first.deviceId;
      })().catch(error => { this.ready = null; throw error; });
    }
    return this.ready;
  }

  async open(deviceId?: string): Promise<void> {
    if (this.stream && !deviceId) return;
    if (this.opening) return this.opening;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('이 브라우저에서 카메라를 사용할 수 없습니다.');
    const generation = ++this.generation;
    const pending = (async () => {
      const video: MediaTrackConstraints = { width: 640, height: 360 };
      if (deviceId || this.defaultDevice) video.deviceId = { exact: deviceId || this.defaultDevice! };
      const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
      if (generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream?.getTracks().forEach(track => track.stop());
      this.stream = stream;
      this.video.srcObject = stream;
      // Entry tolerates a rejected play() after attaching the stream.
      try { await this.video.play(); } catch { /* The browser may require a gesture. */ }
      if (generation === this.generation) this.syncDisplay();
    })();
    this.opening = pending;
    try { await pending; } finally { if (this.opening === pending) this.opening = null; }
  }

  close(): void {
    this.generation++;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.video.srcObject = null;
    // A new request may begin while an old permission prompt is pending.
    this.opening = null;
    this.shown = false;
    // Entry's turnOffWebcam resets its flip state to the default mirror.
    this.horizontal = true;
    this.vertical = false;
    this.syncDisplay();
  }

  show(): void { this.shown = true; this.syncDisplay(); }
  reset(): void { this.transparency = 50; this.close(); }
  flip(axis: unknown): void {
    if (axis === 'hflip') this.horizontal = !this.horizontal;
    else if (axis === 'vflip') this.vertical = !this.vertical;
    this.syncDisplay();
  }
  opacity(value: number): void { this.transparency = value; this.syncDisplay(); }
  private syncDisplay(): void {
    this.display?.(this.shown && this.stream ? this.video : null, this.horizontal, this.vertical, this.transparency);
  }
}
