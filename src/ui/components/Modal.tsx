import React from 'react';
import { Box, Text } from 'ink';
import type { HostFormValues, Interaction } from '../AppController.js';
import { splitAtCursor, visibleMultilineInput } from '../input.js';

function clip(text: string, maxLines: number): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n… ${lines.length - maxLines} more line(s)`;
}

const FORM_FIELDS: Array<{ key: keyof HostFormValues; label: string }> = [
  { key: 'name', label: 'name' },
  { key: 'address', label: 'address' },
  { key: 'port', label: 'port' },
  { key: 'user', label: 'user' },
  { key: 'auth', label: 'auth (agent|key|password|keyboard-interactive)' },
  { key: 'keyPath', label: 'keyPath (for key auth)' },
  { key: 'tags', label: 'tags (comma separated)' },
  { key: 'group', label: 'group' },
  { key: 'proxyJump', label: 'proxyJump' },
];

export function Modal(props: {
  interaction: Interaction;
  width: number;
  height: number;
}): React.ReactElement {
  const { interaction } = props;
  if (interaction.type === 'approval') {
    const request = interaction.request;
    const titleColor = request.kind === 'plan' ? 'yellow' : request.risk === 'destructive' ? 'red' : 'yellow';
    const editorHeight = Math.min(16, Math.max(5, props.height - 14));
    const draftView =
      interaction.mode === 'edit-plan'
        ? visibleMultilineInput(
            interaction.draft,
            interaction.draftCursor,
            Math.max(10, props.width - 6),
            Math.max(1, editorHeight - 2),
          )
        : undefined;
    return (
      <Box flexDirection="column" borderStyle="double" borderColor={titleColor} paddingX={1}>
        <Text bold color={titleColor}>
          {request.title}
        </Text>
        {request.kind === 'multi-host' ? (
          <Text color="yellow">This task targets more than the configured confirmation threshold.</Text>
        ) : null}
        {interaction.mode === 'edit-plan' ? (
          <>
            <Text dimColor>Editing plan. Enter adds a line. ↑/↓ lines · ←/→ cursor · Home/End line.</Text>
            <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1} height={editorHeight}>
              {draftView?.lines.map((line, index) => (
                <Text key={`${draftView.startLine + index}-${index}`}>
                  <Text>{line.before}</Text>
                  {line.cursor ? <Text color="cyan">▌</Text> : null}
                  <Text>{line.after}</Text>
                </Text>
              ))}
            </Box>
          </>
        ) : (
          <>
            <Box flexDirection="column" height={Math.min(18, Math.max(4, props.height - 13))}>
              <Text>{clip(request.detail, 30)}</Text>
              {request.options?.length ? (
                <Text dimColor>
                  Options: {request.options.map((option, index) => `${index + 1}) ${option}`).join('  ')}
                </Text>
              ) : null}
            </Box>
            {interaction.mode === 'answer' ? (
              <Text>
                <Text color="cyan">answer › </Text>
                <Text>{interaction.answer}</Text>
                <Text color="cyan">▌</Text>
              </Text>
            ) : null}
          </>
        )}
        <Text dimColor>
          {interaction.mode === 'edit-plan'
            ? 'Ctrl+S approve · Esc back'
            : interaction.mode === 'answer'
              ? 'Enter submit · Esc deny'
              : request.kind === 'plan'
                ? 'y approve · e edit · n deny · Esc deny'
                : request.kind === 'question'
                  ? 'Enter submit · Esc deny'
                  : 'y approve · n deny · Esc deny'}
        </Text>
      </Box>
    );
  }
  if (interaction.type === 'confirm') {
    return (
      <Box flexDirection="column" borderStyle="double" borderColor="red" paddingX={1}>
        <Text bold color="red">
          {interaction.title}
        </Text>
        <Text>{clip(interaction.detail, 12)}</Text>
        <Text dimColor>y confirm · n/Esc cancel</Text>
      </Box>
    );
  }
  if (interaction.type === 'secret') {
    return (
      <Box flexDirection="column" borderStyle="double" borderColor="yellow" paddingX={1}>
        <Text bold color="yellow">
          {interaction.title}
        </Text>
        <Text>{interaction.label}</Text>
        <Text>
          <Text color="cyan">secret › </Text>
          <Text>{'•'.repeat(Math.min(48, interaction.value.length))}</Text>
          <Text color="cyan">▌</Text>
        </Text>
        <Text dimColor>Input is hidden and kept in memory only. Enter submit · Esc cancel.</Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column" borderStyle="double" borderColor="cyan" paddingX={1}>
      <Text bold color="cyan">
        {interaction.mode === 'add' ? 'Add host' : `Edit host ${interaction.originalName ?? ''}`}
      </Text>
      {FORM_FIELDS.map((field, index) => {
        const value = interaction.values[field.key];
        const active = index === interaction.fieldIndex;
        const view = active ? splitAtCursor(value, interaction.cursor) : undefined;
        return (
          <Text key={field.key}>
            <Text color={active ? 'cyan' : undefined}>{active ? '› ' : '  '}{field.label}: </Text>
            <Text>{view ? view.before : value}</Text>
            {view ? <Text color="cyan">▌</Text> : null}
            {view ? <Text>{view.after}</Text> : null}
          </Text>
        );
      })}
      <Text dimColor>↑/↓ or Tab/Shift+Tab field · ←/→ cursor · Home/End · Enter save · Esc cancel</Text>
      <Text dimColor>Passwords are never stored here.</Text>
    </Box>
  );
}
