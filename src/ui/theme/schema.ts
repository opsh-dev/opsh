import { z } from 'zod';
import {
  ACTION_VARIANTS,
  FEEDBACK_KINDS,
  HUE_STEPS,
  MARKDOWN_TOKENS,
  SEMANTIC_HUES,
  SYNTAX_TOKENS,
  type ThemeDocument,
} from './types.js';

const colorValue = z.string().regex(
  /^(?:#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})|transparent|\$.+)$/i,
  'use a hex color, transparent, or a $reference',
);

const statefulColor = z
  .object({
    base: colorValue.optional(),
    $hovered: colorValue.optional(),
    $focused: colorValue.optional(),
    $pressed: colorValue.optional(),
    $selected: colorValue.optional(),
    $disabled: colorValue.optional(),
  })
  .strict();

const textFeedback = z
  .object({
    base: colorValue.optional(),
    muted: colorValue.optional(),
  })
  .strict();

const backgroundFeedback = z
  .object({
    base: colorValue.optional(),
  })
  .strict();

const actions = z
  .object(
    Object.fromEntries(ACTION_VARIANTS.map((variant) => [variant, statefulColor.optional()])) as Record<
      string,
      z.ZodOptional<typeof statefulColor>
    >,
  )
  .strict();

const textDefinition = z
  .object({
    base: colorValue.optional(),
    muted: colorValue.optional(),
    faint: colorValue.optional(),
    action: actions.optional(),
    formfield: statefulColor.optional(),
    feedback: z
      .object(
        Object.fromEntries(
          FEEDBACK_KINDS.map((kind) => [kind, textFeedback.optional()]),
        ) as Record<string, z.ZodOptional<typeof textFeedback>>,
      )
      .strict()
      .optional(),
  })
  .strict();

const backgroundDefinition = z
  .object({
    base: colorValue.optional(),
    raised: z
      .object({
        base: colorValue.optional(),
        high: colorValue.optional(),
        max: colorValue.optional(),
      })
      .strict()
      .optional(),
    action: actions.optional(),
    formfield: statefulColor.optional(),
    feedback: z
      .object(
        Object.fromEntries(
          FEEDBACK_KINDS.map((kind) => [kind, backgroundFeedback.optional()]),
        ) as Record<string, z.ZodOptional<typeof backgroundFeedback>>,
      )
      .strict()
      .optional(),
  })
  .strict();

const diffDefinition = z
  .object({
    text: z
      .object({
        added: colorValue.optional(),
        removed: colorValue.optional(),
        context: colorValue.optional(),
        hunkHeader: colorValue.optional(),
      })
      .strict()
      .optional(),
    background: z
      .object({
        added: colorValue.optional(),
        removed: colorValue.optional(),
        context: colorValue.optional(),
      })
      .strict()
      .optional(),
    highlight: z
      .object({
        added: colorValue.optional(),
        removed: colorValue.optional(),
      })
      .strict()
      .optional(),
    lineNumber: z
      .object({
        text: colorValue.optional(),
        background: z
          .object({
            added: colorValue.optional(),
            removed: colorValue.optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const themeTokens = z
  .object({
    text: textDefinition.optional(),
    background: backgroundDefinition.optional(),
    border: z.object({ base: colorValue.optional() }).strict().optional(),
    scrollbar: z.object({ base: colorValue.optional() }).strict().optional(),
    diff: diffDefinition.optional(),
    syntax: z
      .object(
        Object.fromEntries(
          SYNTAX_TOKENS.map((token) => [token, colorValue.optional()]),
        ) as Record<string, z.ZodOptional<typeof colorValue>>,
      )
      .strict()
      .optional(),
    markdown: z
      .object(
        Object.fromEntries(
          MARKDOWN_TOKENS.map((token) => [token, colorValue.optional()]),
        ) as Record<string, z.ZodOptional<typeof colorValue>>,
      )
      .strict()
      .optional(),
  })
  .strict();

const dialogTokens = themeTokens.extend({
  '@footer': themeTokens.optional(),
});

const hueScale = z.union([
  z.string().regex(/^\$hue\..+$/, 'use a $hue.<name> alias'),
  z
    .object(
      Object.fromEntries(HUE_STEPS.map((step) => [String(step), colorValue])) as Record<
        string,
        typeof colorValue
      >,
    )
    .strict(),
]);

const hueDefinition = z
  .record(z.string(), hueScale)
  .superRefine((hues, ctx) => {
    const missing = SEMANTIC_HUES.filter((name) => hues[name] === undefined);
    if (missing.length > 0) {
      ctx.addIssue({
        code: 'custom',
        message: `missing required semantic hues: ${missing.join(', ')}`,
      });
    }
  });

const categorical = z.array(z.string().min(1)).min(1);

const modeDefinition = themeTokens.extend({
  hue: hueDefinition,
  categorical: categorical.optional(),
  '@dialog': dialogTokens.optional(),
});

const baseDefinition = themeTokens.extend({
  categorical,
  '@dialog': dialogTokens.optional(),
});

export const themeDocumentSchema: z.ZodType<ThemeDocument> = z
  .object({
    $schema: z.string().optional(),
    name: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
    base: baseDefinition,
    dark: modeDefinition.optional(),
    light: modeDefinition.optional(),
  })
  .strict()
  .superRefine((document, ctx) => {
    if (!document.dark && !document.light) {
      ctx.addIssue({
        code: 'custom',
        message: 'a theme must define a dark or light mode',
        path: ['dark'],
      });
    }
  });

export function parseThemeShape(input: unknown): ThemeDocument {
  return themeDocumentSchema.parse(input);
}

/** True when a discovered JSON value looks like a theme document. */
export function isThemeDocumentSource(input: unknown): input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  return 'base' in input;
}
