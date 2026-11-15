import type { TranscriptItem } from './AppController.js';
import { countLabel, formatStatus, statusTone } from './format.js';
import {
  blankLine,
  boxedPanel,
  indentLines,
  markdownLines,
  span,
  wrapLine,
  type RenderLine,
  type RenderSpan,
} from './renderLine.js';
import { theme } from './theme.js';

function toneColor(tone: string | undefined): string {
  if (tone === 'error') return theme.error;
  if (tone === 'warn' || tone === 'warning') return theme.warning;
  if (tone === 'success') return theme.success;
  return theme.info;
}

function statusColor(status: string): string {
  if (status === 'skipped' || status === 'blocked' || status === 'cancelled') return theme.faint;
  return toneColor(statusTone(status));
}

function clipText(text: string, maxLines: number, note: (remaining: number) => string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n${note(lines.length - maxLines)}`;
}

function panelWidth(width: number): number {
  return Math.max(4, width - 2);
}

export function buildPlan(
  item: Extract<TranscriptItem, { kind: 'plan' }>,
  width: number,
): RenderLine[] {
  const color = statusColor(item.status);
  const header: RenderSpan[] = [
    span('Plan', { bold: true, color: theme.text }),
    span(` · ${formatStatus(item.status)}`, { color }),
  ];
  const total = panelWidth(width);
  const contentWidth = Math.max(1, total - 4);
  const body = indentLines(
    markdownLines(
      clipText(item.text, 40, (remaining) => `… ${countLabel(remaining, 'more line')} hidden`),
      Math.max(1, contentWidth - 1),
    ),
    1,
  );
  return boxedPanel(total, header, body);
}

export function buildSummary(
  item: Extract<TranscriptItem, { kind: 'summary' }>,
  width: number,
): RenderLine[] {
  const color = statusColor(item.status);
  const header: RenderSpan[] = [
    span('Summary', { bold: true, color: theme.text }),
    span(` · ${formatStatus(item.status)}`, { color }),
  ];
  const total = panelWidth(width);
  const contentWidth = Math.max(1, total - 4);
  return boxedPanel(total, header, markdownLines(item.text, contentWidth));
}

export function buildReport(
  item: Extract<TranscriptItem, { kind: 'report' }>,
  width: number,
): RenderLine[] {
  const color =
    item.tone === 'info' || item.tone === undefined ? theme.accent : toneColor(item.tone);
  const header: RenderSpan[] = [span(item.title, { bold: true, color })];
  const total = panelWidth(width);
  const contentWidth = Math.max(1, total - 4);
  const body = wrapLine([span(item.text)], contentWidth);
  const footer = item.footer ? wrapLine([span(item.footer, { color: theme.faint })], contentWidth) : [];
  return boxedPanel(total, header, body, footer);
}

export function buildAudit(
  item: Extract<TranscriptItem, { kind: 'audit' }>,
  width: number,
): RenderLine[] {
  const header: RenderSpan[] = [span('Audit log', { bold: true, color: theme.muted })];
  const total = panelWidth(width);
  const contentWidth = Math.max(1, total - 4);
  const body = wrapLine(
    [
      span(
        clipText(
          item.text,
          30,
          (remaining) => `… ${countLabel(remaining, 'more entry', 'more entries')} (see the audit file)`,
        ),
        { color: theme.faint },
      ),
    ],
    contentWidth,
  );
  return boxedPanel(total, header, body);
}

/** Empty-transcript welcome panel. */
export function buildWelcome(width: number): RenderLine[] {
  const compact = width < 64;
  const body = Math.max(1, width - 2);
  const out: RenderLine[] = [blankLine()];
  out.push(
    ...wrapLine(
      [
        span('❯', { bold: true, color: theme.accent, chrome: true }),
        span(' opsh', { bold: true, color: theme.text }),
        span(' · operator shell', { color: theme.muted }),
      ],
      body,
    ),
    ...wrapLine(
      [
        span(
          compact
            ? 'Describe a task to plan and run across your hosts.'
            : 'Describe an operational task. opsh plans it, runs it across your hosts, and reports back.',
          { color: theme.muted },
        ),
      ],
      body,
    ),
    blankLine(),
    ...wrapLine(
      [
        span('/target', { color: theme.accent }),
        span(' choose the hosts a task may touch', { color: theme.muted }),
      ],
      body,
    ),
    ...wrapLine(
      [
        span('/run', { color: theme.accent }),
        span(' run a command without a model', { color: theme.muted }),
      ],
      body,
    ),
    ...wrapLine(
      [
        span('/help', { color: theme.accent }),
        span(' commands and keys', { color: theme.muted }),
      ],
      body,
    ),
    blankLine(),
    ...wrapLine(
      [
        span(
          'Space toggles a host in the sidebar · review the plan before commands run.',
          { color: theme.faint },
        ),
      ],
      body,
    ),
    blankLine(),
  );
  return out;
}
