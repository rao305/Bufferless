type Listener = () => void;

export class FakeVideo {
  currentTime = 0;
  duration = 596.48;
  paused = true;
  ended = false;
  muted = false;
  volume = 1;
  videoHeight = 0;
  src = "";
  bufferedRanges: Array<[number, number]> = [];
  loadCalls = 0;
  playCalls = 0;

  private listeners = new Map<string, Listener[]>();

  get currentSrc(): string {
    return this.src;
  }

  get buffered() {
    const list = this.bufferedRanges;
    return {
      length: list.length,
      start: (i: number) => list[i]![0],
      end: (i: number) => list[i]![1],
    };
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener();
    }
  }

  getAttribute(name: string): string | null {
    return name === "src" && this.src ? this.src : null;
  }

  removeAttribute(name: string): void {
    if (name === "src") {
      this.src = "";
    }
  }

  load(): void {
    this.loadCalls += 1;
  }

  pause(): void {
    if (!this.paused) {
      this.paused = true;
      this.dispatch("pause");
    }
  }

  play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
    this.dispatch("play");
    return Promise.resolve();
  }

  asVideo(): HTMLVideoElement {
    return this as unknown as HTMLVideoElement;
  }
}

export interface DashInitCall {
  source: string;
  autoPlay: boolean;
  startTime: number | undefined;
}

export class FakeDashPlayer {
  static instances: FakeDashPlayer[] = [];
  initCalls: DashInitCall[] = [];
  destroyed = false;
  representation: { height?: number; bandwidth?: number } | null = null;
  private listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor() {
    FakeDashPlayer.instances.push(this);
  }

  initialize(
    _view: HTMLVideoElement,
    source: string,
    autoPlay: boolean,
    startTime?: number,
  ): void {
    this.initCalls.push({ source, autoPlay, startTime });
  }

  on(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ type });
    }
  }

  getCurrentRepresentationForType(): { height?: number; bandwidth?: number } | null {
    return this.representation;
  }

  destroy(): void {
    this.destroyed = true;
  }
}
