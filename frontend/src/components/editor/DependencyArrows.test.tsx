import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ProtocolEditor } from './ProtocolEditor';
import { protocol } from '@/test/fixtures';
import { render, world } from '@/test/render';
import { stubFetch } from '@/test/stubFetch';

let user: ReturnType<typeof world>['user'];
beforeEach(() => { ({ user } = world()); });

const phase = (title: string) => screen.getByRole('region', { name: `Phase: ${title}` });
const edges = (section: HTMLElement) => [...section.querySelectorAll('path[data-from][data-to]')].map((p) => `${p.getAttribute('data-from')}>${p.getAttribute('data-to')}`);

// Invariant: one arrow per dependsOn edge, updated as dependencies change; the svg is decoration (aria-hidden), and each card states its dependencies as text.
describe('DependencyArrows', () => {
  async function open() {
    stubFetch({ 'GET api/protocols/p-0123456789': { protocol: protocol() }, 'GET api/protocols': { protocols: [] } });
    render(<ProtocolEditor id="p-0123456789" />);
    await screen.findByRole('region', { name: 'Phase: Build' });
  }

  it('draws one path per dependsOn edge, from the dependency to the dependent', async () => {
    await open();
    expect(edges(phase('Build')).sort()).toEqual(['design>implement', 'implement>tests']);
    expect(edges(phase('Ship'))).toEqual([]);
  });

  it('updates the paths when dependencies change', async () => {
    await open();
    await user.click(within(phase('Build')).getByRole('button', { name: /Design/ }));
    const form = screen.getByRole('form', { name: /Step:/ });
    await user.click(within(form).getByRole('checkbox', { name: /Tests/ }));
    expect(edges(phase('Build')).sort()).toEqual(['design>implement', 'implement>tests', 'tests>design']);
    await user.click(within(form).getByRole('checkbox', { name: /Tests/ }));
    expect(edges(phase('Build')).sort()).toEqual(['design>implement', 'implement>tests']);
  });

  it('is hidden from assistive technology and draws with currentColor via attributes only', async () => {
    await open();
    const svg = [...phase('Build').querySelectorAll('svg')].find((s) => s.querySelector('path[data-from]'))!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    const path = svg.querySelector('path[data-from]')!;
    expect(path.getAttribute('stroke')).toBe('currentColor');
    expect(svg.querySelector('marker path')!.getAttribute('fill')).toBe('currentColor');
    expect(path.getAttribute('marker-end')).toMatch(/^url\(#arrow-/);
    expect(phase('Build').querySelectorAll('[style]')).toHaveLength(0);
  });

  it('states each dependency as text on the card, the accessible equivalent of the arrow', async () => {
    await open();
    const cards = within(phase('Build'));
    expect(cards.getByRole('button', { name: /Implement/ }).textContent).toContain('depends on: design');
    expect(cards.getByRole('button', { name: /Tests/ }).textContent).toContain('depends on: implement');
    expect(cards.getByRole('button', { name: /Design/ }).textContent).not.toContain('depends on');
  });
});
