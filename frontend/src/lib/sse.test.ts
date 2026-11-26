import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getConnection, onReconnect, RETRY_MAX_MS, RETRY_MS, subscribe, watchConnection } from './sse.ts';
import { FakeEventSource, installFakeEventSource } from '../test/fakeEventSource';

beforeEach(() => { installFakeEventSource(); });

// Invariant: live views never go silently stale. One stream serves every subscriber, a malformed event is ignored, a CLOSED source reopens with backoff, and a reopen after an error fires onReconnect.
describe('sse', () => {
  it('opens one stream on api/events for any number of subscribers and delivers each event to all', () => {
    const a = vi.fn();
    const b = vi.fn();
    subscribe(a);
    subscribe(b);
    onReconnect(() => {});
    expect(FakeEventSource.count).toBe(1);
    expect(FakeEventSource.last!.url).toBe('api/events');
    FakeEventSource.last!.emit({ type: 'run', id: 'r-1' });
    expect(a).toHaveBeenCalledWith({ type: 'run', id: 'r-1' });
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('stops delivering to an unsubscribed handler, and keeps the stream open', () => {
    const a = vi.fn();
    subscribe(a)();
    FakeEventSource.last!.emit({ type: 'run', id: 'r-1' });
    expect(a).not.toHaveBeenCalled();
    expect(FakeEventSource.last!.closed).toBe(false);
  });

  it('ignores malformed and unrecognised events', () => {
    const a = vi.fn();
    subscribe(a);
    FakeEventSource.last!.emitRaw('{nope');
    FakeEventSource.last!.emit({ type: 'other', id: 'x' });
    FakeEventSource.last!.emit({ type: 'run' });
    FakeEventSource.last!.emit({ type: 'protocol', id: 'p-1', deleted: true });
    expect(a).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledWith({ type: 'protocol', id: 'p-1', deleted: true });
  });

  it('reopens a CLOSED source after a doubling delay capped at RETRY_MAX_MS', () => {
    vi.useFakeTimers();
    subscribe(() => {});
    const first = FakeEventSource.last!;
    first.failClosed();
    expect(FakeEventSource.count).toBe(1);
    vi.advanceTimersByTime(RETRY_MS - 1);
    expect(FakeEventSource.count).toBe(1);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.count).toBe(2);
    FakeEventSource.last!.failClosed();
    vi.advanceTimersByTime(2 * RETRY_MS);
    expect(FakeEventSource.count).toBe(3);
    for (let i = 0; i < 8; i++) { FakeEventSource.last!.failClosed(); vi.advanceTimersByTime(RETRY_MAX_MS); }
    const n = FakeEventSource.count;
    FakeEventSource.last!.failClosed();
    vi.advanceTimersByTime(RETRY_MAX_MS - 1);
    expect(FakeEventSource.count).toBe(n);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.count).toBe(n + 1);
  });

  it('fires onReconnect when the stream opens again after an error, and not on the first open', () => {
    const r = vi.fn();
    onReconnect(r);
    FakeEventSource.last!.reopen();
    expect(r).not.toHaveBeenCalled();
    FakeEventSource.last!.fail();
    FakeEventSource.last!.reopen();
    expect(r).toHaveBeenCalledTimes(1);
    FakeEventSource.last!.reopen();
    expect(r).toHaveBeenCalledTimes(1);
  });

  it('reports the connection state: error while failing, open once it is back', () => {
    const w = vi.fn();
    watchConnection(w);
    expect(getConnection()).toBe('connecting');
    FakeEventSource.last!.reopen();
    expect(getConnection()).toBe('open');
    FakeEventSource.last!.fail();
    expect(getConnection()).toBe('error');
    FakeEventSource.last!.reopen();
    expect(getConnection()).toBe('open');
    expect(w).toHaveBeenCalledTimes(3);
  });
});
