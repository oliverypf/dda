// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  preserveDisclosureStates,
  syncKeyedList,
  syncKeyedListIncrementally,
  syncRegionContent
} from './keyed-list';
import { createSeedBothubSnapshot } from '../domain/bothub';
import { renderBothubPage } from './bothub-panel';

describe('keyed-list DOM reconciliation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('mounts, reuses, reorders, updates, deduplicates and removes keyed rows', () => {
    const container = document.createElement('div');
    const itemA = { id: 'a', text: 'Alpha' };
    const itemB = { id: 'b', text: 'Beta' };
    const itemC = { id: 'c', text: 'Gamma' };

    syncKeyedList(
      container,
      [itemA, itemB, { id: 'a', text: 'Duplicate A' }],
      (item) => item.id,
      (item) => `<div class="row"><details><summary>${item.text}</summary><p>body</p></details></div>`
    );

    expect(container.children).toHaveLength(2);
    const elA = container.children[0] as HTMLElement;
    const elB = container.children[1] as HTMLElement;
    expect(elA.dataset.key).toBe('a');
    expect(elA.textContent).toContain('Alpha');
    elB.querySelector('details')!.open = true;

    // Reorder [b, a] with unchanged items + reuse hook: exact DOM nodes are preserved.
    syncKeyedList(
      container,
      [itemB, itemA],
      (item) => item.id,
      (item) => `<div class="row"><details><summary>${item.text}</summary><p>body</p></details></div>`,
      () => {},
      { reuse: () => true }
    );
    expect(container.children[0]).toBe(elB);
    expect(container.children[1]).toBe(elA);

    // Replace b's HTML and add c, drop a: b preserves <details open>, a is removed.
    const itemBUpdated = { id: 'b', text: 'Beta v2' };
    syncKeyedList(
      container,
      [itemBUpdated, itemC],
      (item) => item.id,
      (item) => `<div class="row"><details><summary>${item.text}</summary><p>body</p></details></div>`
    );
    expect(container.children).toHaveLength(2);
    expect((container.children[0] as HTMLElement).dataset.key).toBe('b');
    expect(container.children[0]?.textContent).toContain('Beta v2');
    expect(container.children[0]?.querySelector('details')?.open).toBe(true);
    expect((container.children[1] as HTMLElement).dataset.key).toBe('c');
  });

  it('preserveDisclosureStates tracks keyed, unkeyed and user-toggled auto-open details', () => {
    const prev = document.createElement('div');
    prev.innerHTML = [
      '<details data-detail-key="k1" open><summary>K1</summary></details>',
      '<details data-auto-open="true" data-user-toggled="1"><summary>Auto1</summary></details>',
      '<details data-auto-open="true" open><summary>Auto2</summary></details>',
      '<details open><summary>Unkeyed</summary></details>'
    ].join('');
    const next = document.createElement('div');
    next.innerHTML = [
      '<details data-detail-key="k1"><summary>K1</summary></details>',
      '<details data-auto-open="true" open><summary>Auto1</summary></details>',
      '<details data-auto-open="true"><summary>Auto2</summary></details>',
      '<details><summary>Unkeyed</summary></details>'
    ].join('');

    preserveDisclosureStates(prev, next);

    const details = [...next.querySelectorAll('details')];
    expect(details[0]?.open).toBe(true);
    expect(details[1]?.open).toBe(false);
    expect(details[1]?.dataset.userToggled).toBe('1');
    expect(details[2]?.open).toBe(false);
    expect(details[3]?.open).toBe(true);
  });

  it('syncRegionContent preserves form draft values, open details and keyed nodes', () => {
    const container = document.createElement('div');
    syncRegionContent(
      container,
      '<div id="wrap"><details open><summary>S</summary></details><textarea id="draft"></textarea><input id="flag" type="text" /></div>',
      () => {}
    );
    const wrap = container.querySelector('#wrap')!;
    const textarea = container.querySelector<HTMLTextAreaElement>('#draft')!;
    const input = container.querySelector<HTMLInputElement>('#flag')!;
    textarea.value = 'unsaved user draft';
    input.value = 'typed';

    syncRegionContent(
      container,
      '<div id="wrap"><details><summary>S</summary></details><textarea id="draft"></textarea><input id="flag" type="text" /><span>new</span></div>',
      () => {}
    );

    expect(container.querySelector('#wrap')).toBe(wrap);
    expect(container.querySelector<HTMLTextAreaElement>('#draft')?.value).toBe('unsaved user draft');
    expect(container.querySelector<HTMLInputElement>('#flag')?.value).toBe('typed');
    expect(container.querySelector('details')?.open).toBe(true);
    expect(container.querySelector('span')?.textContent).toBe('new');
  });

  it('syncRegionContent synchronizes data-sync-value controls including BotHub composer while preserving uncontrolled drafts', () => {
    const container = document.createElement('div');
    syncRegionContent(
      container,
      [
        '<input id="search" type="search" data-sync-value value="" />',
        '<input id="check" type="checkbox" data-sync-value />',
        '<input id="uncontrolled" type="text" value="" />',
        '<select id="choice" data-sync-value><option value="a" selected>A</option><option value="b">B</option></select>'
      ].join(''),
      () => {}
    );
    const search = container.querySelector<HTMLInputElement>('#search')!;
    const check = container.querySelector<HTMLInputElement>('#check')!;
    const uncontrolled = container.querySelector<HTMLInputElement>('#uncontrolled')!;
    const choice = container.querySelector<HTMLSelectElement>('#choice')!;
    search.value = 'typed query';
    check.checked = true;
    uncontrolled.value = 'keep me';
    choice.value = 'a';

    syncRegionContent(
      container,
      [
        '<input id="search" type="search" data-sync-value value="cleared" />',
        '<input id="check" type="checkbox" data-sync-value />',
        '<input id="uncontrolled" type="text" value="reset attempt" />',
        '<select id="choice" data-sync-value><option value="a">A</option><option value="b" selected>B</option><option value="c">C</option></select>'
      ].join(''),
      () => {}
    );
    expect(search.value).toBe('cleared');
    expect(check.checked).toBe(false);
    expect(uncontrolled.value).toBe('keep me');
    expect(choice.options).toHaveLength(3);
    expect(choice.value).toBe('b');

    const seed = createSeedBothubSnapshot();
    const renderComposer = (composerText: string) => renderBothubPage({
      ...seed,
      targetKind: 'room',
      selectedRoomId: seed.rooms[0].roomId,
      loading: false,
      busy: false,
      error: '',
      notice: '',
      composerText,
      newRoomOpen: false,
      newBotOpen: false
    });

    const bothubHost = document.createElement('div');
    syncRegionContent(bothubHost, renderComposer(''), () => {});
    const composer = bothubHost.querySelector<HTMLTextAreaElement>('[data-role="bothub-composer-input"]')!;
    composer.value = '/tickets';

    // Re-render with empty composerText after sending: live textarea value clears.
    syncRegionContent(bothubHost, renderComposer(''), () => {});
    expect(bothubHost.querySelector<HTMLTextAreaElement>('[data-role="bothub-composer-input"]')).toBe(composer);
    expect(composer.value).toBe('');

    // Programmatic mention/prefill updates live textarea value.
    syncRegionContent(bothubHost, renderComposer('/task '), () => {});
    expect(composer.value).toBe('/task ');

    // Send failure restoration updates live textarea value.
    syncRegionContent(bothubHost, renderComposer(''), () => {});
    expect(composer.value).toBe('');
    syncRegionContent(bothubHost, renderComposer('/tickets'), () => {});
    expect(composer.value).toBe('/tickets');
  });

  it('syncKeyedListIncrementally mounts in batches, updates existing rows and stops when cancelled', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });

    const container = document.createElement('div');
    const items = [
      { id: '1', text: 'One' },
      { id: '2', text: 'Two' },
      { id: '3', text: 'Three' }
    ];

    await syncKeyedListIncrementally(
      container,
      items,
      (item) => item.id,
      (item) => `<p>${item.text}</p>`,
      () => {},
      () => false,
      2
    );
    expect(container.children).toHaveLength(3);
    expect([...container.children].map((el) => (el as HTMLElement).dataset.key)).toEqual(['1', '2', '3']);

    // Cancel partway through a subsequent mount.
    let calls = 0;
    const cancelContainer = document.createElement('div');
    await syncKeyedListIncrementally(
      cancelContainer,
      items,
      (item) => item.id,
      (item) => `<p>${item.text}</p>`,
      () => {},
      () => {
        calls += 1;
        return calls > 1;
      },
      2
    );
    expect(cancelContainer.children).toHaveLength(2);

    // Update item 2 and drop item 3.
    await syncKeyedListIncrementally(
      container,
      [{ id: '1', text: 'One' }, { id: '2', text: 'Two updated' }],
      (item) => item.id,
      (item) => `<p>${item.text}</p>`,
      () => {},
      () => false,
      2
    );
    expect(container.children).toHaveLength(2);
    expect(container.children[1]?.textContent).toBe('Two updated');
  });
});
