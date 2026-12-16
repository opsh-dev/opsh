import { describe, expect, it } from 'vitest';
import { loadRecording, replayRecording } from '../../support/llmRecordings.js';

const RECORDINGS = [
  'openai-compatible-reasoning-tool.json',
  'openai-responses-reasoning-tool.json',
  'gemini-thinking-tool.json',
  'openai-compatible-malformed.json',
];

describe('recorded provider exchanges', () => {
  it.each(RECORDINGS)('replays %s through the real provider', async (name) => {
    const recording = await loadRecording(name);
    const response = await replayRecording(recording);
    expect(response.content).toEqual(recording.expected.content);
    expect(response.stopReason).toBe(recording.expected.stopReason);
    if (recording.expected.usage) expect(response.usage).toEqual(recording.expected.usage);
  });
});
