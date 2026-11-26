import { act, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installFakeEventSource } from './fakeEventSource';
import { installResizeObserver } from './fakeResizeObserver';

/** The seams every component test needs: a fake EventSource and ResizeObserver, and a user. */
export function world() {
  installFakeEventSource();
  const ro = installResizeObserver();
  return { user: userEvent.setup(), ro };
}

/** Lets pending promises (fetch stubs, state updates) settle. */
export const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

export { render };
