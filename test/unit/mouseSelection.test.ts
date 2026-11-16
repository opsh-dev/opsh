import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/ui/clipboard.js', () => ({
  copyToClipboard: vi.fn().mockResolvedValue(undefined),
}));

import { copyToClipboard } from '../../src/ui/clipboard.js';
import { AppController } from '../../src/ui/AppController.js';
import { buildTranscriptModel } from '../../src/ui/transcriptLines.js';
import { groupTranscript } from '../../src/ui/transcriptLayout.js';

function setup() {
  const controller = new AppController();
  const model = buildTranscriptModel(
    groupTranscript([{ id: 'u', kind: 'user', text: 'hello world', at: 0 }]),
    40,
    false,
  );
  controller.setTranscriptView({
    lines: model.lines,
    left: 10,
    top: 2,
    width: 40,
    height: 10,
    topLine: 0,
  });
  return controller;
}

const mouse = {
  shift: false,
  alt: false,
  ctrl: false,
} as const;

describe('mouse selection mapping', () => {
  it('maps terminal coordinates to logical transcript columns', () => {
    const controller = setup();
    controller.handleMouseEvent({ action: 'press', button: 'left', x: 14, y: 4, ...mouse });
    expect(controller.getSnapshot().selection).toEqual({
      anchor: { line: 1, column: 2 },
      focus: { line: 1, column: 2 },
    });
    controller.handleMouseEvent({ action: 'drag', button: 'left', x: 19, y: 4, ...mouse });
    expect(controller.getSnapshot().selection).toEqual({
      anchor: { line: 1, column: 2 },
      focus: { line: 1, column: 7 },
    });
  });

  it('clears the selection on a click outside the transcript', () => {
    const controller = setup();
    controller.handleMouseEvent({ action: 'press', button: 'left', x: 14, y: 4, ...mouse });
    controller.handleMouseEvent({ action: 'press', button: 'left', x: 2, y: 4, ...mouse });
    expect(controller.getSnapshot().selection).toBeUndefined();
  });

  it('leaves shift-drag to the terminal', () => {
    const controller = setup();
    controller.handleMouseEvent({
      action: 'press',
      button: 'left',
      x: 14,
      y: 4,
      shift: true,
      alt: false,
      ctrl: false,
    });
    expect(controller.getSnapshot().selection).toBeUndefined();
  });

  it('routes the clipboard through the renderer writer when one is installed', () => {
    const controller = setup();
    const writer = () => true;
    controller.setClipboardWriter(writer);
    controller.handleMouseEvent({ action: 'press', button: 'left', x: 14, y: 4, ...mouse });
    controller.handleMouseEvent({ action: 'drag', button: 'left', x: 19, y: 4, ...mouse });
    controller.handleMouseEvent({ action: 'release', button: 'left', x: 19, y: 4, ...mouse });
    expect(copyToClipboard).toHaveBeenLastCalledWith(expect.any(String), writer);
  });

  it('keeps a dragged transcript selection after release and clears it on click', () => {
    const controller = setup();
    controller.handleMouseEvent({ action: 'press', button: 'left', x: 14, y: 4, ...mouse });
    controller.handleMouseEvent({ action: 'drag', button: 'left', x: 19, y: 4, ...mouse });
    controller.handleMouseEvent({ action: 'release', button: 'left', x: 19, y: 4, ...mouse });
    expect(controller.getSnapshot().selection).toEqual({
      anchor: { line: 1, column: 2 },
      focus: { line: 1, column: 7 },
    });

    controller.handleMouseEvent({ action: 'press', button: 'left', x: 14, y: 4, ...mouse });
    controller.handleMouseEvent({ action: 'release', button: 'left', x: 14, y: 4, ...mouse });
    expect(controller.getSnapshot().selection).toBeUndefined();
  });

  it('keeps a dragged prompt selection after release and clears it on click', () => {
    const controller = setup();
    controller.setInput('hello world');
    controller.setInputView({ left: 0, top: 10, width: 20, lines: 1, startLine: 0 });
    controller.handleMouseEvent({ action: 'press', button: 'left', x: 4, y: 11, ...mouse });
    controller.handleMouseEvent({ action: 'drag', button: 'left', x: 9, y: 11, ...mouse });
    controller.handleMouseEvent({ action: 'release', button: 'left', x: 9, y: 11, ...mouse });
    expect(controller.getSnapshot().inputSelection).toEqual({ anchor: 0, focus: 5 });
    expect(controller.getSnapshot().inputCursor).toBe(5);

    controller.handleMouseEvent({ action: 'press', button: 'left', x: 9, y: 11, ...mouse });
    controller.handleMouseEvent({ action: 'release', button: 'left', x: 9, y: 11, ...mouse });
    expect(controller.getSnapshot().inputSelection).toBeUndefined();
  });

  it('maps prompt coordinates to code-point offsets', () => {
    const controller = setup();
    controller.setInput('hello world');
    controller.setInputView({
      left: 0,
      top: 10,
      width: 20,
      lines: 1,
      startLine: 0,
    });
    controller.handleMouseEvent({ action: 'press', button: 'left', x: 4, y: 11, ...mouse });
    expect(controller.getSnapshot().inputSelection).toEqual({ anchor: 0, focus: 0 });
    controller.handleMouseEvent({ action: 'drag', button: 'left', x: 9, y: 11, ...mouse });
    expect(controller.getSnapshot().inputSelection).toEqual({ anchor: 0, focus: 5 });
    expect(controller.getSnapshot().inputCursor).toBe(5);
  });
});
