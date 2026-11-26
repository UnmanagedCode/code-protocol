import { setEventSourceFactory } from '@/lib/sse';

/** A controllable EventSource: tests call `emit`, `fail`, `failClosed` and `reopen`. */
export class FakeEventSource {
  static last: FakeEventSource | null = null;
  static count = 0;
  url: string;
  closed = false;
  readyState = 1;
  private listeners = new Map<string, Set<(e: Event) => void>>();
  constructor(url: string) {
    this.url = url;
    FakeEventSource.last = this;
    FakeEventSource.count++;
  }
  addEventListener(type: string, fn: (e: Event) => void) {
    (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(fn);
  }
  close() { this.closed = true; this.readyState = 2; }
  /** A change event, as the backend frames it. */
  emit(data: unknown) { this.fire('message', new MessageEvent('message', { data: JSON.stringify(data) })); }
  emitRaw(data: string) { this.fire('message', new MessageEvent('message', { data })); }
  /** A transient error: the browser keeps retrying. */
  fail() { this.fire('error', new Event('error')); }
  /** The server refused the stream: the browser has given up. */
  failClosed() { this.readyState = 2; this.fire('error', new Event('error')); }
  reopen() { this.readyState = 1; this.fire('open', new Event('open')); }
  private fire(type: string, e: Event) { this.listeners.get(type)?.forEach((f) => f(e)); }
}

export function installFakeEventSource(): void {
  FakeEventSource.last = null;
  FakeEventSource.count = 0;
  setEventSourceFactory((url) => new FakeEventSource(url) as unknown as EventSource);
}
