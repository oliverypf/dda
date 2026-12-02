// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineItem } from '../domain/models';
import { LiveTimeline } from './live-timeline';

const makeItem = (id: string, body = `Body ${id}`, status: TimelineItem['status'] = 'COMPLETE'): TimelineItem => ({
  itemId: id,
  runId: 'run-1',
  kind: 'AGENT',
  title: `Agent ${id}`,
  body,
  status,
  createdAtMs: 1000
});

describe('LiveTimeline', () => {
  let container: HTMLElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('mounts rows, preserves unchanged DOM nodes, removes dropped items and clears', () => {
    vi.spyOn(performance, 'now').mockReturnValue(100);
    const htmlCalls: string[] = [];
    const initialized: HTMLElement[] = [];
    const afterPaint = vi.fn();
    const timeline = new LiveTimeline(
      container,
      (entry) => {
        htmlCalls.push(entry.key);
        const text = entry.kind === 'item' ? entry.item.body : entry.key;
        return `<article class="row" data-key="${entry.key}"><div class="timeline-body">${text}</div></article>`;
      },
      (el) => initialized.push(el),
      afterPaint
    );

    expect(timeline.hasRows()).toBe(false);
    expect(timeline.isMountedIn(container)).toBe(true);

    const a = makeItem('item-a', 'First');
    const b = makeItem('item-b', 'Second');
    timeline.update([a, b]);

    expect(timeline.hasRows()).toBe(true);
    expect(container.children).toHaveLength(2);
    expect(afterPaint).toHaveBeenCalledTimes(1);
    const elA = container.children[0] as HTMLElement;
    const elB = container.children[1] as HTMLElement;

    // Update keeping item-a identical and removing item-b.
    timeline.update([a, makeItem('item-c', 'Third')]);
    expect(container.children).toHaveLength(2);
    expect(container.children[0]).toBe(elA);
    expect(elB.isConnected).toBe(false);
    expect(htmlCalls).toEqual(['item-a', 'item-b', 'item-c']);
    expect(initialized).toHaveLength(3);

    timeline.clear();
    expect(timeline.hasRows()).toBe(false);
    expect(container.children).toHaveLength(0);
  });

  it('park and retarget move mounted DOM nodes to a new container without rebuilding HTML', () => {
    const html = vi.fn((entry) => `<article class="row">${entry.kind === 'item' ? entry.item.body : entry.key}</article>`);
    const timeline = new LiveTimeline(container, html, () => {}, () => {});

    timeline.update([makeItem('item-1', 'Persisted')]);
    const originalNode = container.firstElementChild;
    expect(originalNode).not.toBeNull();
    expect(html).toHaveBeenCalledTimes(1);

    timeline.park();
    expect(container.children).toHaveLength(0);
    expect(timeline.isMountedIn(container)).toBe(false);

    const nextContainer = document.createElement('div');
    document.body.append(nextContainer);
    timeline.retarget(nextContainer);

    expect(timeline.isMountedIn(nextContainer)).toBe(true);
    expect(nextContainer.firstElementChild).toBe(originalNode);
    expect(html).toHaveBeenCalledTimes(1);
  });

  it('replaces an earlier LiveTimeline mounted on the same container', () => {
    const first = new LiveTimeline(
      container,
      (entry) => `<div class="first">${entry.key}</div>`,
      () => {},
      () => {}
    );
    first.update([makeItem('old-1')]);
    expect(container.querySelector('.first')).not.toBeNull();

    const second = new LiveTimeline(
      container,
      (entry) => `<div class="second">${entry.key}</div>`,
      () => {},
      () => {}
    );
    expect(container.children).toHaveLength(0);

    // Updating the superseded instance is a no-op because it no longer owns container.
    first.update([makeItem('old-2')]);
    expect(container.children).toHaveLength(0);

    second.update([makeItem('new-1')]);
    expect(container.querySelector('.second')?.textContent).toBe('new-1');
  });
});
