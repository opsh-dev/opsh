import React from 'react';
import { Text } from 'ink';
import { inlineTokens, parseMarkdown } from '../markdown.js';

function Inline(props: { text: string }): React.ReactElement {
  const tokens = React.useMemo(() => inlineTokens(props.text), [props.text]);
  return (
    <>
      {tokens.map((token, index) => {
        switch (token.kind) {
          case 'bold':
            return (
              <Text key={index} bold>
                {token.text}
              </Text>
            );
          case 'italic':
            return (
              <Text key={index} italic>
                {token.text}
              </Text>
            );
          case 'code':
            return (
              <Text key={index} color="cyan">
                {token.text}
              </Text>
            );
          case 'link':
            return (
              <React.Fragment key={index}>
                <Text color="cyan" underline>
                  {token.text}
                </Text>
                {token.href && token.href !== token.text ? (
                  <Text dimColor> ({token.href})</Text>
                ) : null}
              </React.Fragment>
            );
          default:
            return <Text key={index}>{token.text}</Text>;
        }
      })}
    </>
  );
}

/**
 * Render assistant/plan text with light Markdown styling. Every line is a
 * single Text node so Ink can wrap long content at the available width.
 */
export const MarkdownText = React.memo(function MarkdownText(props: {
  text: string;
  width: number;
}): React.ReactElement {
  const lines = React.useMemo(() => parseMarkdown(props.text), [props.text]);
  const ruleWidth = Math.max(8, Math.min(props.width - 4, 60));

  return (
    <>
      {lines.map((line, index) => {
        switch (line.kind) {
          case 'blank':
            return <Text key={index}> </Text>;
          case 'code':
            return (
              <Text key={index}>
                <Text dimColor>│ </Text>
                <Text color="cyan">{line.text || ' '}</Text>
              </Text>
            );
          case 'heading':
            return (
              <Text key={index} bold color={line.level <= 2 ? 'cyan' : undefined}>
                {line.text}
              </Text>
            );
          case 'bullet':
            return (
              <Text key={index}>
                {' '.repeat(line.indent)}
                <Text color="cyan">• </Text>
                <Inline text={line.text} />
              </Text>
            );
          case 'quote':
            return (
              <Text key={index} dimColor>
                │ <Inline text={line.text} />
              </Text>
            );
          case 'rule':
            return (
              <Text key={index} dimColor>
                {'─'.repeat(ruleWidth)}
              </Text>
            );
          default:
            return (
              <Text key={index}>
                <Inline text={line.text} />
              </Text>
            );
        }
      })}
    </>
  );
});
