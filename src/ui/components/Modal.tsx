import React from 'react';
import { Box, Text } from 'ink';
import { HOST_AUTH_OPTIONS, type HostFormValues, type Interaction } from '../AppController.js';
import { splitAtCursor } from '../input.js';
import { approvalViewport, approvalWindow, approvalDetailText, answerChoiceRows } from '../approvalView.js';
import { suggestionWindow } from '../slash.js';
import { countLabel } from '../format.js';

function clip(text: string, maxLines: number): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return `${lines.slice(0, maxLines).join('\n')}\n… ${countLabel(lines.length - maxLines, 'more line')}`;
}

const FORM_FIELDS: Array<{ key: keyof HostFormValues; label: string }> = [
  { key: 'name', label: 'name' },
  { key: 'address', label: 'address' },
  { key: 'port', label: 'port' },
  { key: 'user', label: 'user' },
  { key: 'auth', label: 'auth' },
  { key: 'keyPath', label: 'key path' },
  { key: 'tags', label: 'tags' },
  { key: 'group', label: 'group' },
  { key: 'proxyJump', label: 'proxy jump' },
];

const FORM_LABEL_WIDTH = Math.max(...FORM_FIELDS.map((field) => field.label.length));

export function Modal(props: {
  interaction: Interaction;
  width: number;
  height: number;
}): React.ReactElement {
  const { interaction } = props;
  if (interaction.type === 'approval') {
    const request = interaction.request;
    const titleColor = request.kind === 'plan' ? 'yellow' : request.risk === 'destructive' ? 'red' : 'yellow';
    const editing = interaction.mode === 'edit-plan';
    const multiHost = request.kind === 'multi-host';
    const answer = interaction.mode === 'answer';
    const options = request.options ?? [];
    const answerSelecting = answer && !interaction.answerCustom && options.length > 0;
    const answerRows = answer ? answerChoiceRows(options.length, interaction.answerCustom) : 0;
    const viewport = approvalViewport(props.width, props.height, { editing, multiHost, answerRows });
    const detailView = approvalWindow(
      editing ? interaction.draft : approvalDetailText(request),
      viewport,
      editing ? { cursor: interaction.draftCursor } : { top: interaction.detailScroll },
    );
    const scrollable = detailView.totalLines > viewport.rows;
    const position = scrollable
      ? ` · lines ${detailView.startLine + 1}-${detailView.endLine}/${detailView.totalLines}`
      : '';
    const choices = answerSelecting ? [...options, 'Type your own answer'] : [];
    const choiceView = answerSelecting
      ? suggestionWindow(choices, interaction.answerIndex, answerRows)
      : undefined;
    return (
      <Box
        flexDirection="column"
        height={props.height}
        borderStyle="double"
        borderColor={titleColor}
        paddingX={1}
      >
        <Text bold color={titleColor}>
          {request.title}
        </Text>
        {multiHost ? (
          <Text color="yellow">This task targets more than the configured confirmation threshold.</Text>
        ) : null}
        {editing ? (
          <Text dimColor>Editing plan. Enter adds a line. ↑/↓ lines · ←/→ cursor · Home/End line.</Text>
        ) : null}
        <Box
          flexDirection="column"
          borderStyle="single"
          borderColor="gray"
          paddingX={1}
          height={viewport.rows + 2}
          overflow="hidden"
        >
          {detailView.lines.map((line, index) => (
            <Text key={`${editing ? 'plan' : 'detail'}-${detailView.startLine + index}-${index}`}>
              <Text>{line.before}</Text>
              {line.cursor ? <Text color="cyan">▌</Text> : null}
              <Text>{line.after}</Text>
            </Text>
          ))}
        </Box>
        {answerSelecting && choiceView ? (
          <Box flexDirection="column" height={answerRows}>
            {choiceView.items.map((choice, offset) => {
              const index = choiceView.start + offset;
              const selected = index === interaction.answerIndex;
              const custom = index === options.length;
              return (
                <Text
                  key={`answer-${index}`}
                  color={selected ? 'cyan' : undefined}
                  dimColor={!selected && custom}
                  wrap="truncate-end"
                >
                  {selected ? '› ' : '  '}
                  {choice}
                </Text>
              );
            })}
          </Box>
        ) : answer ? (
          <Text>
            <Text color="cyan">answer › </Text>
            <Text>{interaction.answer}</Text>
            <Text color="cyan">▌</Text>
          </Text>
        ) : null}
        <Text dimColor>
          {editing
            ? `Ctrl+S approve · Esc back${position}`
            : answerSelecting
              ? `↑/↓ select · Enter choose · Esc deny${scrollable ? ` · PgUp/PgDn scroll${position}` : ''}`
              : answer
                ? `Enter submit · Esc ${options.length > 0 ? 'back' : 'deny'}${scrollable ? ` · ↑/↓ scroll${position}` : ''}`
                : request.kind === 'plan'
                  ? `y approve · e edit · n deny · Esc deny${scrollable ? ` · ↑/↓ scroll${position}` : ''}`
                  : request.kind === 'question'
                    ? `Enter submit · Esc deny${scrollable ? ` · ↑/↓ scroll${position}` : ''}`
                    : `y approve · n deny · Esc deny${scrollable ? ` · ↑/↓ scroll${position}` : ''}`}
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
        if (field.key === 'auth') {
          return (
            <Box key={field.key} flexDirection="column">
              <Text>
                <Text color={active ? 'cyan' : undefined}>
                  {active ? '› ' : '  '}
                  {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
                </Text>
                <Text bold={active} color={active ? 'cyan' : undefined}>
                  {active ? `‹ ${value} ›` : value}
                </Text>
                {active ? <Text dimColor>  ←/→ change</Text> : null}
              </Text>
              {active ? (
                <Text>
                  {'  '}
                  {HOST_AUTH_OPTIONS.map((option, optionIndex) => (
                    <React.Fragment key={option}>
                      {optionIndex > 0 ? <Text dimColor> · </Text> : null}
                      {option === value ? (
                        <Text bold color="cyan">
                          [{option}]
                        </Text>
                      ) : (
                        <Text dimColor>{option}</Text>
                      )}
                    </React.Fragment>
                  ))}
                </Text>
              ) : null}
            </Box>
          );
        }
        const view = active ? splitAtCursor(value, interaction.cursor) : undefined;
        return (
          <Text key={field.key}>
            <Text color={active ? 'cyan' : undefined}>
              {active ? '› ' : '  '}
              {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
            </Text>
            <Text>{view ? view.before : value}</Text>
            {view ? <Text color="cyan">▌</Text> : null}
            {view ? <Text>{view.after}</Text> : null}
          </Text>
        );
      })}
      <Text dimColor>↑/↓ or Tab/Shift+Tab field · ←/→ cursor or auth · Home/End · Enter save · Esc cancel</Text>
      <Text dimColor>auth: choose with ←/→ (agent, key, password, keyboard-interactive) · tags: comma separated</Text>
      <Text dimColor>Passwords are never stored here.</Text>
    </Box>
  );
}
