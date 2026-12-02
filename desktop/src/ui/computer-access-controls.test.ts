// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputerAccessController } from '../domain/computer-access-controller';
import type { AccessMode, AccessStatus } from '../domain/computer-access';
import { createComputerAccessControls } from './computer-access-controls';

describe('createComputerAccessControls', () => {
  beforeEach(() => {
    const proto = HTMLDialogElement.prototype as HTMLDialogElement & {
      showModal?: () => void;
      close?: () => void;
    };
    proto.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
      this.setAttribute('open', '');
    };
    proto.close = function close(this: HTMLDialogElement) {
      this.open = false;
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders disabled buttons outside native runtime and escapes status errors', async () => {
    const controller = new ComputerAccessController({
      read: async () => {
        throw new Error('boom');
      },
      write: async () => ({ mode: 'REQUIRE_APPROVAL', scope: 'USER_FILESYSTEM' }),
      onChange: () => {}
    });
    await controller.load();

    const nonNative = createComputerAccessControls({
      controller,
      isNative: () => false,
      onRender: () => {}
    });
    const html = nonNative.buttonHTML('access-btn');
    expect(html).toContain('disabled');
    expect(html).toContain('aria-pressed="false"');
    expect(nonNative.settingsHTML()).toContain('读取访问模式失败');

    const trigger = document.createElement('button');
    trigger.id = 'access-btn';
    document.body.append(trigger);
    nonNative.open(trigger);
    expect(document.querySelector('.access-popover')).toBeNull();
  });

  it('opens popover, opens risk dialog on enable, requires ack, and applies FULL_ACCESS', async () => {
    let mode: AccessMode = 'REQUIRE_APPROVAL';
    const write = vi.fn(async (nextMode: AccessMode, confirmed: boolean): Promise<AccessStatus> => {
      expect(confirmed).toBe(true);
      mode = nextMode;
      return { mode, scope: 'USER_FILESYSTEM' };
    });
    const controller = new ComputerAccessController({
      read: async () => ({ mode, scope: 'USER_FILESYSTEM' }),
      write,
      onChange: () => {}
    });
    await controller.load();
    const onRender = vi.fn();

    const controls = createComputerAccessControls({
      controller,
      isNative: () => true,
      onRender
    });
    expect(controls.buttonHTML('access-trigger')).not.toContain('disabled');

    const trigger = document.createElement('button');
    trigger.id = 'access-trigger';
    document.body.append(trigger);

    controls.open(trigger);
    const popover = document.querySelector('.access-popover');
    expect(popover).not.toBeNull();

    // Clicking switch in REQUIRE_APPROVAL closes popover and opens modal.
    popover!.querySelector<HTMLButtonElement>('.access-switch')!.click();
    expect(document.querySelector('.access-popover')).toBeNull();
    expect(controls.modalOpen()).toBe(true);

    const confirm = document.querySelector<HTMLButtonElement>('[data-confirm]')!;
    const ack = document.querySelector<HTMLInputElement>('[data-ack]')!;
    expect(confirm.disabled).toBe(true);

    ack.checked = true;
    ack.dispatchEvent(new Event('change'));
    expect(confirm.disabled).toBe(false);

    confirm.click();
    await vi.waitFor(() => expect(onRender).toHaveBeenCalledTimes(1));

    expect(write).toHaveBeenCalledWith('FULL_ACCESS', true);
    expect(controller.mode).toBe('FULL_ACCESS');
    expect(controls.modalOpen()).toBe(false);
    expect(controls.buttonHTML('access-trigger')).toContain('is-on');
  });

  it('keeps modal open on enable error and handles disable from FULL_ACCESS popover', async () => {
    let shouldFail = true;
    const write = vi.fn(async (nextMode: AccessMode): Promise<AccessStatus> => {
      if (shouldFail) throw new Error('denied');
      return { mode: nextMode, scope: 'USER_FILESYSTEM' };
    });
    const controller = new ComputerAccessController({
      read: async () => ({ mode: 'REQUIRE_APPROVAL', scope: 'USER_FILESYSTEM' }),
      write,
      onChange: () => {}
    });
    await controller.load();
    const onRender = vi.fn();
    const controls = createComputerAccessControls({ controller, isNative: () => true, onRender });

    const trigger = document.createElement('button');
    trigger.id = 'access-trigger-2';
    document.body.append(trigger);

    controls.open(trigger);
    document.querySelector<HTMLButtonElement>('.access-switch')!.click();
    const ack = document.querySelector<HTMLInputElement>('[data-ack]')!;
    const confirm = document.querySelector<HTMLButtonElement>('[data-confirm]')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));
    confirm.click();

    await vi.waitFor(() => expect(document.querySelector<HTMLElement>('.access-modal-error')?.hidden).toBe(false));
    expect(controls.modalOpen()).toBe(true);

    // Succeed on retry, then disable via popover.
    shouldFail = false;
    confirm.click();
    await vi.waitFor(() => expect(controls.modalOpen()).toBe(false));
    expect(controller.mode).toBe('FULL_ACCESS');

    controls.open(trigger);
    expect(document.querySelector('.access-popover')).not.toBeNull();
    // Escape closes popover.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('.access-popover')).toBeNull();

    controls.open(trigger);
    document.querySelector<HTMLButtonElement>('.access-switch')!.click();
    await vi.waitFor(() => expect(controller.mode).toBe('REQUIRE_APPROVAL'));
    expect(document.querySelector('.access-popover')).toBeNull();
    expect(onRender).toHaveBeenCalledTimes(2);
  });
});
