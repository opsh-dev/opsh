import React from 'react';
import { GLYPHS, SPACING } from '../design.js';
import { suggestionWindow } from '../input/slash.js';
import { TRANSPARENT } from '../theme.js';
import { textAttributes } from './style.js';
import { Caret, caretProps } from './Caret.js';
import { useTheme } from './ThemeProvider.js';

/** Columns used by the focus marker in front of every field label. */
const MARKER_COLUMNS = 2;

/** Columns a label column occupies: marker, `Label:` padded, one space. */
export function formLabelColumns(labelWidth: number): number {
  return MARKER_COLUMNS + labelWidth + 2;
}

/** Columns left for the value box after the label and its padding. */
export function formValueWidth(width: number, labelWidth: number): number {
  return Math.max(4, width - formLabelColumns(labelWidth) - 2 * SPACING.xs);
}

/**
 * One labelled input row shared by command menus, host and group forms,
 * answers, and secret prompts:
 *
 *   › Label:    [value                 ]
 *
 * The focused field shows the cursor marker and an accent label; the value
 * sits on the form-field surface. `masked` draws a mask plus a block caret
 * instead of a native input. `children` replaces the input for non-text
 * values such as a cycling choice.
 */
export function FormField(props: {
  label: string;
  /** Pad the label to this many columns so stacked fields align. */
  labelWidth?: number;
  /** Total content columns available to the row. */
  width: number;
  focused: boolean;
  value: string;
  placeholder?: string;
  masked?: boolean;
  onFocus?: () => void;
  onInput?: (value: string) => void;
  onSubmit?: () => void;
  children?: React.ReactNode;
}): React.ReactNode {
  const theme = useTheme();
  const caret = caretProps(theme);
  const labelWidth = Math.max(props.labelWidth ?? 0, props.label.length);
  const valueWidth = formValueWidth(props.width, labelWidth);
  const labelColor = props.focused ? theme.hue.accent[200] : theme.text.muted;
  const textColor = props.focused ? theme.text.base : theme.text.muted;
  return (
    <box
      flexDirection="row"
      height={1}
      flexShrink={0}
      onMouseDown={
        props.onFocus
          ? (event) => {
              event.stopPropagation();
              props.onFocus?.();
            }
          : undefined
      }
    >
      <text fg={labelColor} wrapMode="none">
        {props.focused ? `${GLYPHS.cursor} ` : '  '}
        {`${props.label}:`.padEnd(labelWidth + 1)}{' '}
      </text>
      <box
        width={valueWidth + 2 * SPACING.xs}
        paddingX={SPACING.xs}
        backgroundColor={theme.background.formfield.state({ focused: props.focused })}
      >
        {props.children ? (
          props.children
        ) : props.masked ? (
          <text fg={textColor} wrapMode="none" truncate>
            {GLYPHS.mask.repeat(Math.min(valueWidth - 1, props.value.length))}
            {props.focused ? <Caret key={`mask-${props.value.length}`} /> : null}
          </text>
        ) : (
          <input
            width={valueWidth}
            value={props.value}
            focused={props.focused}
            placeholder={props.placeholder}
            backgroundColor={TRANSPARENT}
            textColor={textColor}
            focusedTextColor={theme.text.base}
            {...caret}
            onInput={(value) => props.onInput?.(value)}
            onSubmit={() => props.onSubmit?.()}
          />
        )}
      </box>
    </box>
  );
}

/**
 * A one-line, windowed row of choices shown under a focused field, such as
 * SSH auth methods or discovered key paths. The current value is bracketed.
 */
export function InlineChoices(props: {
  options: readonly string[];
  value: string;
  /** Maximum choices shown before eliding with an ellipsis. */
  visible: number;
  /** Left indent, normally the label column so choices align with values. */
  indent: number;
  /** Choose a value by clicking its label. */
  onChoose?: (value: string) => void;
}): React.ReactNode {
  const theme = useTheme();
  const selected = Math.max(0, props.options.indexOf(props.value));
  const view = suggestionWindow(props.options, selected, props.visible);
  const more = props.options.length > view.start + view.items.length;
  return (
    <box flexDirection="row" height={1} overflow="hidden" flexShrink={0}>
      <text wrapMode="none">{' '.repeat(props.indent)}</text>
      {view.start > 0 ? (
        <text wrapMode="none" fg={theme.text.faint}>
          {GLYPHS.ellipsis}
          {GLYPHS.separator}
        </text>
      ) : null}
      {view.items.map((option, offset) => (
        <React.Fragment key={option}>
          {offset > 0 ? (
            <text wrapMode="none" fg={theme.text.faint}>
              {GLYPHS.separator}
            </text>
          ) : null}
          <InlineChoice
            option={option}
            selected={option === props.value}
            onChoose={props.onChoose}
          />
        </React.Fragment>
      ))}
      {more ? (
        <text wrapMode="none" fg={theme.text.faint}>
          {GLYPHS.separator}
          {GLYPHS.ellipsis}
        </text>
      ) : null}
    </box>
  );
}

function InlineChoice(props: {
  option: string;
  selected: boolean;
  onChoose?: (value: string) => void;
}): React.ReactNode {
  const theme = useTheme();
  const [hovered, setHovered] = React.useState(false);
  const clickable = Boolean(props.onChoose);
  return (
    <box
      flexShrink={0}
      backgroundColor={hovered && clickable ? theme.background.raised.high : undefined}
      onMouseOver={() => {
        if (clickable) setHovered(true);
      }}
      onMouseOut={() => setHovered(false)}
      onMouseUp={
        props.onChoose
          ? (event) => {
              event.stopPropagation();
              props.onChoose?.(props.option);
            }
          : undefined
      }
    >
      {props.selected ? (
        <text
          wrapMode="none"
          attributes={textAttributes({ bold: true })}
          fg={theme.hue.accent[200]}
        >
          {`[${props.option}]`}
        </text>
      ) : (
        <text wrapMode="none" fg={hovered ? theme.text.base : theme.text.muted}>
          {props.option}
        </text>
      )}
    </box>
  );
}
