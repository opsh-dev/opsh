/** Structured v2 theme model, expressed with opsh's string colors. */

export const HUE_STEPS = [100, 200, 300, 400, 500, 600, 700, 800, 900] as const;
export type HueStep = (typeof HUE_STEPS)[number];

export const SEMANTIC_HUES = ['accent', 'interactive', 'neutral'] as const;
export type SemanticHue = (typeof SEMANTIC_HUES)[number];

export const ACTION_VARIANTS = ['primary', 'secondary', 'destructive'] as const;
export type ActionVariant = (typeof ACTION_VARIANTS)[number];

export const ACTION_STATES = ['disabled', 'pressed', 'focused', 'selected', 'hovered'] as const;
export type ActionState = (typeof ACTION_STATES)[number];
export type ActionStateKey = `$${ActionState}`;

export const FEEDBACK_KINDS = ['error', 'warning', 'success', 'info'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const SYNTAX_TOKENS = [
  'comment',
  'keyword',
  'function',
  'variable',
  'string',
  'number',
  'type',
  'operator',
  'punctuation',
] as const;
export type SyntaxToken = (typeof SYNTAX_TOKENS)[number];

export const MARKDOWN_TOKENS = [
  'text',
  'heading',
  'link',
  'linkText',
  'code',
  'blockQuote',
  'emphasis',
  'strong',
  'horizontalRule',
  'listItem',
  'listEnumeration',
  'image',
  'imageText',
  'codeBlock',
] as const;
export type MarkdownToken = (typeof MARKDOWN_TOKENS)[number];

export type Mode = 'dark' | 'light';
export type SurfaceName = 'dialog' | 'dialog.footer';

/** A color literal, `transparent`, or a `$path.to.token` reference. */
export type ColorValue = string;

export interface StatefulColorDefinition {
  base?: ColorValue;
  $hovered?: ColorValue;
  $focused?: ColorValue;
  $pressed?: ColorValue;
  $selected?: ColorValue;
  $disabled?: ColorValue;
}

export interface TextFeedbackDefinition {
  base?: ColorValue;
  muted?: ColorValue;
}

export interface BackgroundFeedbackDefinition {
  base?: ColorValue;
}

export interface TextDefinition {
  base?: ColorValue;
  muted?: ColorValue;
  faint?: ColorValue;
  action?: Partial<Record<ActionVariant, StatefulColorDefinition>>;
  formfield?: StatefulColorDefinition;
  feedback?: Partial<Record<FeedbackKind, TextFeedbackDefinition>>;
}

export interface BackgroundDefinition {
  base?: ColorValue;
  raised?: {
    base?: ColorValue;
    high?: ColorValue;
    max?: ColorValue;
  };
  action?: Partial<Record<ActionVariant, StatefulColorDefinition>>;
  formfield?: StatefulColorDefinition;
  feedback?: Partial<Record<FeedbackKind, BackgroundFeedbackDefinition>>;
}

export interface DiffDefinition {
  text?: {
    added?: ColorValue;
    removed?: ColorValue;
    context?: ColorValue;
    hunkHeader?: ColorValue;
  };
  background?: {
    added?: ColorValue;
    removed?: ColorValue;
    context?: ColorValue;
  };
  highlight?: {
    added?: ColorValue;
    removed?: ColorValue;
  };
  lineNumber?: {
    text?: ColorValue;
    background?: {
      added?: ColorValue;
      removed?: ColorValue;
    };
  };
}

export interface ThemeTokensDefinition {
  text?: TextDefinition;
  background?: BackgroundDefinition;
  border?: { base?: ColorValue };
  scrollbar?: { base?: ColorValue };
  diff?: DiffDefinition;
  syntax?: Partial<Record<SyntaxToken, ColorValue>>;
  markdown?: Partial<Record<MarkdownToken, ColorValue>>;
}

export interface DialogTokensDefinition extends ThemeTokensDefinition {
  '@footer'?: ThemeTokensDefinition;
}

export type HueScaleDefinition = string | Partial<Record<HueStep, string>>;

export interface ModeDefinition extends ThemeTokensDefinition {
  hue: Record<string, HueScaleDefinition>;
  categorical?: string[];
  '@dialog'?: DialogTokensDefinition;
}

export interface BaseThemeDefinition extends ThemeTokensDefinition {
  categorical: string[];
  '@dialog'?: DialogTokensDefinition;
}

export type ThemeDefinition = BaseThemeDefinition & {
  hue: Record<string, HueScaleDefinition>;
  categorical: string[];
};

export interface ThemeDocument {
  $schema?: string;
  /** Optional display metadata for custom themes. */
  name?: string;
  description?: string;
  base: BaseThemeDefinition;
  dark?: ModeDefinition;
  light?: ModeDefinition;
}

export type HueScale = Readonly<Record<HueStep, string>>;

export type ResolvedActionState = 'base' | ActionState;

export interface StatefulColor extends Readonly<Record<ResolvedActionState, string>> {
  readonly state: (states: Partial<Record<ActionState, boolean>>) => string;
}

export type FormfieldColor = StatefulColor;

export interface ResolvedThemeTokens {
  readonly hue: Readonly<Record<SemanticHue, HueScale>> & Readonly<Record<string, HueScale>>;
  readonly categorical: readonly HueScale[];
  readonly source: (color: string) => { hue: string; step: HueStep } | undefined;
  readonly increase: (color: string, amount?: number) => string;
  readonly decrease: (color: string, amount?: number) => string;
  readonly text: {
    readonly base: string;
    readonly muted: string;
    readonly faint: string;
    readonly action: Readonly<Record<ActionVariant, StatefulColor>>;
    readonly formfield: FormfieldColor;
    readonly feedback: Readonly<Record<FeedbackKind, { readonly base: string; readonly muted: string }>>;
  };
  readonly background: {
    readonly base: string;
    readonly raised: {
      readonly base: string;
      readonly high: string;
      readonly max: string;
    };
    readonly action: Readonly<Record<ActionVariant, StatefulColor>>;
    readonly formfield: FormfieldColor;
    readonly feedback: Readonly<Record<FeedbackKind, { readonly base: string }>>;
  };
  readonly border: { readonly base: string };
  readonly scrollbar: { readonly base: string };
  readonly diff: {
    readonly text: {
      readonly added: string;
      readonly removed: string;
      readonly context: string;
      readonly hunkHeader: string;
    };
    readonly background: {
      readonly added: string;
      readonly removed: string;
      readonly context: string;
    };
    readonly highlight: {
      readonly added: string;
      readonly removed: string;
    };
    readonly lineNumber: {
      readonly text: string;
      readonly background: {
        readonly added: string;
        readonly removed: string;
      };
    };
  };
  readonly syntax: Readonly<Record<SyntaxToken, string>>;
  readonly markdown: Readonly<Record<MarkdownToken, string>>;
}

/** Plain style map accepted by OpenTUI's `SyntaxStyle.fromStyles`. */
export interface SyntaxStyleDefinition {
  fg?: string;
  bg?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  dim?: boolean;
  strikethrough?: boolean;
}

export interface ResolvedTheme extends ResolvedThemeTokens {
  readonly mode: Mode;
  /** Re-resolve the same document on a raised surface. */
  readonly surface: (name: SurfaceName) => ResolvedTheme;
}
