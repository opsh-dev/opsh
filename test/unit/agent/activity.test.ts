import { describe, expect, it } from 'vitest';
import { ActivityRecorder } from '../../../src/agent/activity.js';

describe('ActivityRecorder', () => {
  it('records reasoning and the narrative that preceded a tool call', () => {
    const recorder = new ActivityRecorder();
    recorder.thinking('check the disk first');
    recorder.text('running df');
    recorder.finishTurn(true);

    expect(recorder.steps).toHaveLength(2);
    expect(recorder.steps[0]).toMatchObject({ kind: 'thinking', text: 'check the disk first' });
    expect(recorder.steps[0]).toHaveProperty('durationMs');
    expect(recorder.steps[1]).toEqual({ kind: 'assistant', text: 'running df' });
  });

  it('keeps the answer out of execution steps when a turn has no tools', () => {
    const recorder = new ActivityRecorder();
    recorder.thinking('reason');
    recorder.text('the final answer');
    recorder.finishTurn(false);

    expect(recorder.steps.map((step) => step.kind)).toEqual(['thinking']);
  });

  it('keeps partial streamed text when a turn is interrupted', () => {
    const recorder = new ActivityRecorder();
    recorder.thinking('reason');
    recorder.text('partial answer');
    recorder.finishInterrupted();

    expect(recorder.steps).toMatchObject([
      { kind: 'thinking', text: 'reason' },
      { kind: 'assistant', text: 'partial answer' },
    ]);

    recorder.finishTurn(false);
    expect(recorder.steps).toHaveLength(2);
  });

  it('resets buffers between turns', () => {
    const recorder = new ActivityRecorder();
    recorder.thinking('one');
    recorder.finishTurn(false);
    recorder.finishTurn(false);
    expect(recorder.steps).toHaveLength(1);
  });

  it('bounds text and step count', () => {
    const recorder = new ActivityRecorder();
    recorder.thinking('x'.repeat(5_000));
    recorder.finishTurn(false);
    expect(recorder.steps[0]).toMatchObject({ kind: 'thinking' });
    if (recorder.steps[0]?.kind === 'thinking') {
      expect(recorder.steps[0].text).toHaveLength(2_000);
    }

    for (let index = 0; index < 260; index++) recorder.tool(`call-${index}`);
    expect(recorder.steps).toHaveLength(200);
    expect(recorder.steps.at(-1)).toMatchObject({ kind: 'tool' });
  });
});
