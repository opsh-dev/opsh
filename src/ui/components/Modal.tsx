import React from 'react';
import { Box, Text } from 'ink';
import { HOST_AUTH_OPTIONS, hostFormFields, type HostFormValues, type Interaction } from '../AppController.js';
import { splitAtCursor } from '../input.js';
import {
  approvalViewport,
  approvalWindow,
  approvalDetailText,
  answerChoiceLayout,
  answerChoiceMaxRows,
} from '../approvalView.js';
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
    const choiceLayout = answer
      ? answerChoiceLayout(
          options,
          interaction.answerCustom,
          interaction.answerIndex,
          Math.max(10, props.width - 4),
          answerChoiceMaxRows(props.height, { multiHost }),
        )
      : undefined;
    const answerRows = choiceLayout?.rows ?? 0;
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
    const choiceView = answerSelecting ? choiceLayout : undefined;
    const choiceCounter =
      choiceView && choiceView.total > choiceView.items.length
        ? ` · ${interaction.answerIndex + 1}/${choiceView.total}`
        : '';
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
            {choiceView.items.map((choice) => {
              const selected = choice.index === interaction.answerIndex;
              const custom = choice.index === options.length;
              return (
                <Text
                  key={`answer-${choice.index}`}
                  color={selected ? 'cyan' : undefined}
                  dimColor={!selected && custom}
                  wrap="wrap"
                >
                  {selected ? '› ' : '  '}
                  {choice.label}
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
              ? `↑/↓ select · Enter choose · Esc deny${scrollable ? ` · PgUp/PgDn scroll${position}` : ''}${choiceCounter}`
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
  const visibleFields = new Set(hostFormFields(interaction.values.auth));
  const fields = FORM_FIELDS.filter((field) => visibleFields.has(field.key));
  const activeField = fields[interaction.fieldIndex]?.key;
  const keyOptions = interaction.keyOptions ?? [];
  return (
    <Box flexDirection="column" borderStyle="double" borderColor="cyan" paddingX={1}>
      <Text bold color="cyan">
        {interaction.mode === 'add' ? 'Add host' : `Edit host ${interaction.originalName ?? ''}`}
      </Text>
      {fields.map((field, index) => {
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
        if (field.key === 'keyPath') {
          const view = active ? splitAtCursor(value, interaction.cursor) : undefined;
          const selectedIndex = Math.max(0, keyOptions.indexOf(value));
          const keyView = suggestionWindow(keyOptions, selectedIndex, 2);
          return (
            <Box key={field.key} flexDirection="column">
              <Text>
                <Text color={active ? 'cyan' : undefined}>
                  {active ? '› ' : '  '}
                  {field.label.padEnd(FORM_LABEL_WIDTH)}:{' '}
                </Text>
                <Text>{view ? view.before : value}</Text>
                {view ? <Text color="cyan">▌</Text> : null}
                {view ? <Text>{view.after}</Text> : null}
              </Text>
              {active && keyOptions.length === 0 ? (
                <Text dimColor>{'  '}type a path; no keys found in ~/.ssh</Text>
              ) : null}
              {active && keyOptions.length > 0 ? (
                <Text>
                  {'  '}
                  {keyView.start > 0 ? <Text dimColor>… · </Text> : null}
                  {keyView.items.map((keyPath, offset) => {
                    const selected = keyPath === value;
                    return (
                      <React.Fragment key={keyPath}>
                        {offset > 0 ? <Text dimColor> · </Text> : null}
                        {selected ? (
                          <Text bold color="cyan">
                            [{keyPath}]
                          </Text>
                        ) : (
                          <Text dimColor>{keyPath}</Text>
                        )}
                      </React.Fragment>
                    );
                  })}
                  {keyOptions.length > keyView.start + keyView.items.length ? (
                    <Text dimColor> · …</Text>
                  ) : null}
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
      <Text dimColor>
        {activeField === 'auth'
          ? '↑/↓ or Tab/Shift+Tab field · ←/→ choose auth · Enter save · Esc cancel'
          : activeField === 'keyPath' && keyOptions.length > 0
            ? '↑/↓ choose key · type custom path · Tab/Shift+Tab move · Enter save · Esc cancel'
            : '↑/↓ or Tab/Shift+Tab field · ←/→ cursor · Home/End · Enter save · Esc cancel'}
      </Text>
      <Text dimColor>auth: choose with ←/→ (agent, key, password, keyboard-interactive) · tags: comma separated</Text>
      <Text dimColor>Passwords are never stored here.</Text>
    </Box>
  );
}
