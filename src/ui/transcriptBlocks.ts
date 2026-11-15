import type { TranscriptItem } from './AppController.js';
import { countLabel, formatDuration, formatStatus } from './format.js';
import {
  indentLines,
  markdownLines,
  prefixLines,
  span,
  spansWidth,
  truncateSpans,
  wrapLine,
  type RenderLine,
  type RenderSpan,
} from './renderLine.js';
import { riskColor, theme } from './theme.js';
import {
  hostLineCount,
  hostStatusLabel,
  hostStderr,
  hostStdout,
  toolParts,
  type HostOutputItem,
  type ToolGroup,
} from './transcriptLayout.js';

function toneColor(tone: string | undefined): string {
  if (tone === 'error') return theme.error;
  if (tone === 'warn' || tone === 'warning') return theme.warning;
  if (tone === 'success') return theme.success;
  return theme.info;
}

function bodyWidth(width: number): number {
  return Math.max(1, width - 4);
}

function railPrefix(color: string): RenderSpan[] {
  return [span('│ ', { color, chrome: true })];
}

function railLines(
  lines: readonly RenderLine[],
  width: number,
  color: string,
): RenderLine[] {
  void width;
  return prefixLines(railPrefix(color), lines);
}

function railText(
  spans: readonly RenderSpan[],
  width: number,
  color: string,
): RenderLine[] {
  return railLines(wrapLine(spans, width), width, color);
}

function railBlank(width: number, color: string): RenderLine {
  void width;
  return { spans: railPrefix(color) };
}

function clipText(text: string, maxLines: number, note: (remaining: number) => string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n${note(lines.length - maxLines)}`;
}

/** A normal user message: left rail, "You" label, and the prompt body. */
export function buildUser(item: Extract<TranscriptItem, { kind: 'user' }>, width: number): RenderLine[] {
  const body = bodyWidth(width);
  return [
    ...railText([span('You', { bold: true, color: theme.muted, chrome: true })], body, theme.accent),
    ...railText([span(item.text)], body, theme.accent),
  ];
}

/** Assistant text with the same light Markdown used by the old renderer. */
export function buildAssistant(
  item: Extract<TranscriptItem, { kind: 'assistant' }>,
  width: number,
): RenderLine[] {
  const body = bodyWidth(width);
  const header: RenderSpan[] = [
    span('◆ ', { color: theme.accent, chrome: true }),
    span('opsh', { bold: true, color: theme.text, chrome: true }),
  ];
  if (item.streaming) {
    header.push(
      span(' · responding', { color: theme.warning, chrome: true }),
      span('▌', { color: theme.accent, chrome: true }),
    );
  }
  return [
    { spans: header },
    ...indentLines(markdownLines(item.text, body), 2),
  ];
}

export function buildThinking(
  item: Extract<TranscriptItem, { kind: 'thinking' }>,
  width: number,
  showThinking: boolean,
): RenderLine[] {
  if (!showThinking) {
    return item.streaming
      ? [{ spans: [span('◇ thinking…', { color: theme.faint, chrome: true })] }]
      : [];
  }
  const body = bodyWidth(width);
  const text = clipText(item.text, 200, (remaining) => `… ${countLabel(remaining, 'more line')} hidden`);
  return [
    {
      spans: [
        span(`◇ thinking${item.streaming ? '…' : ''}`, { color: theme.muted, chrome: true }),
      ],
    },
    ...indentLines(wrapLine([span(text, { color: theme.faint })], body), 2),
  ];
}

export function buildNotice(
  item: Extract<TranscriptItem, { kind: 'notice' }>,
  width: number,
): RenderLine[] {
  const color = toneColor(item.tone);
  const strong = item.tone === 'error' || item.tone === 'warn';
  const body = bodyWidth(width);
  const lines = item.text.replace(/\r\n/g, '\n').split('\n');
  const first = wrapLine([span(lines[0] ?? '', { bold: strong })], Math.max(1, body - 2));
  const out: RenderLine[] = [];
  first.forEach((line, index) => {
    out.push({
      ...(line.soft ? { soft: true } : {}),
      spans:
        index === 0
          ? [span('• ', { color, chrome: true }), ...line.spans]
          : [span('  ', { chrome: true }), ...line.spans],
    });
  });
  for (const line of lines.slice(1)) {
    out.push(...indentLines(wrapLine([span(line)], body), 2));
  }
  return out;
}

/** Slash-command output folded into one compact "You" block. */
export function buildCommand(
  item: Extract<TranscriptItem, { kind: 'command' }>,
  width: number,
): RenderLine[] {
  const tone = item.tone ?? 'info';
  const rail =
    tone === 'error'
      ? theme.error
      : tone === 'warn'
        ? theme.warning
        : tone === 'success'
          ? theme.success
          : theme.accent;
  const textColor =
    tone === 'error' ? theme.error : tone === 'warn' ? theme.warning : undefined;
  const body = bodyWidth(width);
  const out: RenderLine[] = [
    ...railText([span('You', { bold: true, color: theme.muted, chrome: true })], body, rail),
    ...railText([span(item.command, { bold: true, color: theme.text })], body, rail),
  ];
  if (item.text) {
    out.push(railBlank(body, rail));
    out.push(
      ...railLines(
        item.format === 'markdown'
          ? markdownLines(item.text, body)
          : wrapLine([span(item.text, textColor ? { color: textColor } : {})], body),
        body,
        rail,
      ),
    );
  }
  if (item.footer && item.text) out.push(railBlank(body, rail));
  if (item.footer) {
    out.push(...railText([span(item.footer, { color: theme.faint })], body, rail));
  }
  return out;
}

/** A tool call that never grew a host-output group. */
export function buildToolLine(
  item: Extract<TranscriptItem, { kind: 'tool' }>,
  width: number,
): RenderLine[] {
  const parts = toolParts(item);
  const spans: RenderSpan[] = [
    span(`${parts.icon} `, { color: theme.muted, chrome: true }),
    span(parts.label, { bold: true, color: theme.purple, chrome: true }),
  ];
  if (parts.risk) spans.push(span(` [${parts.risk}]`, { color: riskColor(parts.risk), chrome: true }));
  spans.push(span(' ', { chrome: true }), span(parts.summary));
  return wrapLine(spans, Math.max(1, width - 2));
}

function hostStatusIcon(status: HostOutputItem['status']): string {
  if (status === 'ok') return '●';
  if (status === 'running') return '◐';
  if (status === 'timeout') return '!';
  if (status === 'failed') return '✗';
  if (status === 'blocked') return '■';
  return '○';
}

function hostStatusColor(status: HostOutputItem['status']): string {
  if (status === 'ok') return theme.success;
  if (status === 'running' || status === 'timeout') return theme.warning;
  if (status === 'failed' || status === 'blocked') return theme.error;
  return theme.faint;
}

function hostHeaderSpans(item: HostOutputItem): RenderSpan[] {
  const color = hostStatusColor(item.status);
  const duration = item.durationMs > 0 ? ` · ${formatDuration(item.durationMs)}` : '';
  const lines = hostLineCount(item);
  const hidden = item.collapsed
    ? ` · ${lines > 0 ? `${countLabel(lines, 'line')} hidden · ` : ''}ctrl+o`
    : '';
  return [
    span(`${hostStatusIcon(item.status)} `, { color, chrome: true }),
    span(item.host, { bold: true, color: theme.text }),
    span(' · ', { color: theme.faint, chrome: true }),
    span(hostStatusLabel(item), { color }),
    ...(duration ? [span(duration, { color: theme.faint, chrome: true })] : []),
    ...(hidden ? [span(hidden, { color: theme.faint, chrome: true })] : []),
  ];
}

/** One host inside a grouped tool block. Indentation is already applied. */
export function buildHostSection(item: HostOutputItem, width: number): RenderLine[] {
  const headerWidth = Math.max(1, width - 2);
  const body = Math.max(1, width - 4);
  const out: RenderLine[] = indentLines(wrapLine(hostHeaderSpans(item), headerWidth), 2);
  if (item.collapsed) return out;

  if (item.status === 'running') {
    out.push(...indentLines(wrapLine([span('… streaming', { color: theme.warning })], body), 4));
  }
  if (item.skippedReason) {
    out.push(
      ...indentLines(
        wrapLine(
          [
            span(item.status === 'blocked' ? 'reason: ' : 'skipped: ', {
              color: theme.faint,
              chrome: true,
            }),
            span(item.skippedReason, { color: theme.faint }),
          ],
          body,
        ),
        4,
      ),
    );
  }
  if (item.error) {
    out.push(...indentLines(wrapLine([span(item.error, { color: theme.error })], body), 4));
  }
  const stdout = hostStdout(item);
  const stderr = hostStderr(item);
  const hasBoth = Boolean(stdout && stderr);
  if (hasBoth) {
    out.push(...indentLines(wrapLine([span('stdout', { color: theme.faint, chrome: true })], body), 4));
  }
  if (stdout) out.push(...indentLines(wrapLine([span(stdout)], body), 4));
  if (hasBoth) {
    out.push(...indentLines(wrapLine([span('stderr', { color: theme.error, chrome: true })], body), 4));
  }
  if (stderr) out.push(...indentLines(wrapLine([span(stderr, { color: theme.error })], body), 4));
  if (!stdout && !stderr && item.status !== 'running' && !item.skippedReason && !item.error) {
    out.push(...indentLines(wrapLine([span('(no output)', { color: theme.faint })], body), 4));
  }
  return out;
}

function groupBorderColor(group: ToolGroup): string {
  const outputs = group.outputs;
  if (outputs.length === 0) return theme.faint;
  if (outputs.some((item) => item.status === 'failed' || item.status === 'timeout' || item.status === 'blocked')) {
    return theme.error;
  }
  if (outputs.some((item) => item.status === 'running')) return theme.warning;
  if (outputs.every((item) => item.status === 'skipped')) return theme.faint;
  return theme.success;
}

/** A tool call and all of its host sections behind one status rail. */
export function buildToolGroup(group: ToolGroup, width: number): RenderLine[] {
  const inner = Math.max(1, width - 4);
  const rail = groupBorderColor(group);
  const parts = toolParts(group.tool);
  const byUser = group.tool.byUser === true;
  const totalHosts = Math.max(group.tool.hosts?.length ?? 0, group.outputs.length);
  const hostCount = `${totalHosts} ${totalHosts === 1 ? 'host' : 'hosts'}`;

  const left: RenderSpan[] = [];
  if (byUser) {
    left.push(span('You', { bold: true, color: theme.muted, chrome: true }));
  } else {
    left.push(span(`${parts.icon} `, { color: theme.muted, chrome: true }));
    left.push(span(parts.label, { bold: true, color: theme.text, chrome: true }));
  }
  if (parts.risk) left.push(span(`  ${parts.risk}`, { color: riskColor(parts.risk), chrome: true }));
  if (!byUser && !parts.isCommand && parts.summary) {
    left.push(span('  ', { chrome: true }), span(parts.summary, { color: theme.muted }));
  }

  const available = Math.max(1, inner - spansWidth([span(hostCount)]) - 1);
  const leftText = truncateSpans(left, available);
  const pad = ' '.repeat(Math.max(0, inner - spansWidth(leftText) - spansWidth([span(hostCount)])));
  const out: RenderLine[] = [
    {
      spans: [
        ...railPrefix(rail),
        ...leftText,
        span(pad, { chrome: true }),
        span(hostCount, { color: theme.faint, chrome: true }),
      ],
    },
  ];

  const userLine = byUser ? (group.tool.userCommand ?? parts.summary) : undefined;
  const shellLine = !byUser && parts.isCommand ? parts.summary : undefined;
  if (userLine) {
    out.push(...railText([span(userLine, { bold: true, color: theme.text })], inner, rail));
  } else if (shellLine) {
    out.push(
      ...railText(
        [span('$ ', { color: theme.accent, chrome: true }), span(shellLine)],
        inner,
        rail,
      ),
    );
  }

  if (group.outputs.length > 0) out.push(railBlank(inner, rail));
  group.outputs.forEach((item, index) => {
    out.push(...railLines(buildHostSection(item, inner), inner, rail));
    if (index < group.outputs.length - 1) out.push(railBlank(inner, rail));
  });
  return out;
}

/** Legacy standalone host block for results that arrive without a tool call. */
export function buildHostOutput(item: HostOutputItem, width: number): RenderLine[] {
  const body = bodyWidth(width);
  const color = hostStatusColor(item.status);
  const stdoutLines = item.stdout ? item.stdout.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n').length : 0;
  const stderrLines = item.stderr ? item.stderr.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n').length : 0;
  const totalLines = stdoutLines + stderrLines;
  const hasBoth = stdoutLines > 0 && stderrLines > 0;

  const header: RenderSpan[] = [
    span(item.collapsed ? '▸ ' : '▾ ', { color: theme.faint, chrome: true }),
    span(item.host, { bold: true, color: theme.text }),
    span(' · ', { color: theme.faint, chrome: true }),
    span(
      item.status === 'ok'
        ? 'exit 0'
        : item.status === 'failed'
          ? `exit ${item.exitCode ?? '?'}`
          : item.status === 'timeout'
            ? 'timed out (killed remotely)'
            : item.status === 'running'
              ? 'running'
              : item.status === 'skipped'
                ? 'skipped'
                : item.status === 'blocked'
                  ? 'blocked'
                  : formatStatus(item.status),
      { color },
    ),
  ];
  if (item.durationMs > 0) {
    header.push(span(` · ${formatDuration(item.durationMs)}`, { color: theme.faint, chrome: true }));
  }
  if (item.collapsed) {
    header.push(
      span(
        ` · ${totalLines > 0 ? `${countLabel(totalLines, 'line')} hidden · ` : ''}ctrl+o`,
        { color: theme.faint, chrome: true },
      ),
    );
  }

  const out: RenderLine[] = wrapLine(header, Math.max(1, width - 2));
  const command = wrapLine(
    [span('$ ', { color: theme.accent, chrome: true }), span(item.command)],
    body,
  );
  out.push(...indentLines(command, 2));
  if (item.collapsed) return out;

  if (item.status === 'running') {
    out.push(...indentLines(wrapLine([span('… streaming', { color: theme.warning })], body), 2));
  }
  if (item.skippedReason) {
    out.push(
      ...indentLines(
        wrapLine(
          [
            span(item.status === 'blocked' ? 'reason: ' : 'skipped: ', {
              color: theme.faint,
              chrome: true,
            }),
            span(item.skippedReason, { color: theme.faint }),
          ],
          body,
        ),
        2,
      ),
    );
  }
  if (item.error) {
    out.push(...indentLines(wrapLine([span(item.error, { color: theme.error })], body), 2));
  }
  if (hasBoth) {
    out.push(...indentLines(wrapLine([span('stdout', { color: theme.faint, chrome: true })], body), 2));
  }
  if (item.stdout) {
    out.push(...indentLines(wrapLine([span(hostStdout(item))], body), 2));
  }
  if (hasBoth) {
    out.push(...indentLines(wrapLine([span('stderr', { color: theme.error, chrome: true })], body), 2));
  }
  if (item.stderr) {
    out.push(...indentLines(wrapLine([span(hostStderr(item), { color: theme.error })], body), 2));
  }
  if (!item.stdout && !item.stderr && item.status !== 'running' && !item.skippedReason && !item.error) {
    out.push(...indentLines(wrapLine([span('(no output)', { color: theme.faint })], body), 2));
  }
  return out;
}
