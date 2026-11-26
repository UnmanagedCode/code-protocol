import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { resetRoute } from '@/lib/route';
import { resetSse } from '@/lib/sse';

// happy-dom may lack the modal methods of <dialog>; tests only need open/close state.
const proto = globalThis.HTMLDialogElement?.prototype;
if (proto) {
  proto.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute('open', ''); };
  proto.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

afterEach(() => {
  cleanup();
  resetSse();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '?');
  resetRoute();
});
