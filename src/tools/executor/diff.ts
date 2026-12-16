import { createHash } from 'node:crypto';
import { createTwoFilesPatch } from 'diff';

export function hashContent(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface UnifiedDiffOptions {
  oldLabel: string;
  newLabel: string;
  oldText: string;
  newText: string;
  timeoutMs?: number;
  maxEditLength?: number;
}

export function unifiedDiff(options: UnifiedDiffOptions): string | undefined {
  return createTwoFilesPatch(
    options.oldLabel,
    options.newLabel,
    options.oldText,
    options.newText,
    options.oldText ? '' : 'new file',
    '',
    {
      context: 3,
      timeout: options.timeoutMs ?? 500,
      maxEditLength: options.maxEditLength ?? 20_000,
    },
  );
}
