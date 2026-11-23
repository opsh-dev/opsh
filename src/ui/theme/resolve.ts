import { expandTheme, isRecord, mergeTheme } from './expand.js';
import { parseThemeShape } from './schema.js';
import { selectThemeMode, themeModes } from './select.js';
import {
  ACTION_STATES,
  ACTION_VARIANTS,
  FEEDBACK_KINDS,
  HUE_STEPS,
  MARKDOWN_TOKENS,
  SYNTAX_TOKENS,
  type ActionStateKey,
  type ActionVariant,
  type HueScale,
  type Mode,
  type ResolvedActionState,
  type ResolvedTheme,
  type ResolvedThemeTokens,
  type StatefulColor,
  type StatefulColorDefinition,
  type ThemeDefinition,
  type ThemeDocument,
  type ThemeTokensDefinition,
} from './types.js';
import { isHexColor } from './color.js';

type ResolvedHue = ResolvedThemeTokens['hue'] & Readonly<Record<string, HueScale>>;

export function themeDecodeError(error: unknown, name: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`Invalid theme "${name}": ${message}`);
}

export function parseThemeDocument(input: unknown, name = 'theme'): ThemeDocument {
  try {
    const document = parseThemeShape(input);
    for (const mode of themeModes(document)) assertResolvedTheme(resolveThemeDocument(document, mode));
    return document;
  } catch (error) {
    throw themeDecodeError(error, name);
  }
}

export function resolveThemeDocument(document: ThemeDocument, mode?: Mode): ResolvedTheme {
  const selected = selectThemeMode(document, mode);
  return resolveExpandedTheme(expandTheme(selected.theme), selected.mode);
}

export function resolveTheme(definition: ThemeDefinition): ResolvedTheme {
  return resolveExpandedTheme(expandTheme(definition), 'dark');
}

function resolveExpandedTheme(definition: ThemeDefinition, mode: Mode): ResolvedTheme {
  const hue = resolveHue(definition.hue);
  const categorical = definition.categorical.map((name) => {
    const scale = hue[name];
    if (!scale) throw new Error(`Categorical hue "${name}" was not found`);
    return scale;
  });
  const hueSteps = compileHueSteps(hue);
  const base = tokens(definition);
  const views = {} as Record<string, ResolvedTheme>;
  const view = (viewTokens: ThemeTokensDefinition): ResolvedTheme => ({
    ...resolveView(viewTokens, hue, categorical, hueSteps),
    mode,
    surface: (name) => views[name] ?? views.dialog!,
  });
  const dialog = definition['@dialog'];
  const dialogTokens = dialog ? contextualize(base, tokens(dialog)) : base;
  views.dialog = view(dialogTokens);
  const footer = dialog?.['@footer'];
  views['dialog.footer'] = footer ? view(contextualize(dialogTokens, footer)) : views.dialog;
  return view(base);
}

function tokens(definition: ThemeTokensDefinition): ThemeTokensDefinition {
  return {
    ...(definition.text ? { text: definition.text } : {}),
    ...(definition.background ? { background: definition.background } : {}),
    ...(definition.border ? { border: definition.border } : {}),
    ...(definition.scrollbar ? { scrollbar: definition.scrollbar } : {}),
    ...(definition.diff ? { diff: definition.diff } : {}),
    ...(definition.syntax ? { syntax: definition.syntax } : {}),
    ...(definition.markdown ? { markdown: definition.markdown } : {}),
  };
}

function contextualize(base: ThemeTokensDefinition, override: ThemeTokensDefinition): ThemeTokensDefinition {
  const result = mergeTheme(base, override);
  const text = result.text as NonNullable<ThemeTokensDefinition['text']>;
  const background = result.background as NonNullable<ThemeTokensDefinition['background']>;
  return {
    ...result,
    text: { ...text, action: contextualActions(base.text?.action, override.text?.action) },
    background: {
      ...background,
      action: contextualActions(base.background?.action, override.background?.action),
    },
  } as ThemeTokensDefinition;
}

function contextualActions(
  base: Partial<Record<ActionVariant, StatefulColorDefinition>> | undefined,
  surface: Partial<Record<ActionVariant, StatefulColorDefinition>> | undefined,
) {
  return Object.fromEntries(
    ACTION_VARIANTS.map((variant) => {
      const baseVariant = base?.[variant];
      const surfaceVariant = surface?.[variant];
      return [
        variant,
        Object.fromEntries(
          (['base', ...ACTION_STATES] as readonly ResolvedActionState[]).map((state) => {
            const key = state === 'base' ? undefined : (`$${state}` as ActionStateKey);
            return [
              key ?? 'base',
              (key ? surfaceVariant?.[key] : undefined) ??
                surfaceVariant?.base ??
                (key ? baseVariant?.[key] : undefined) ??
                baseVariant?.base,
            ];
          }),
        ),
      ];
    }),
  );
}

function resolveView(
  definition: ThemeTokensDefinition,
  hue: ResolvedThemeTokens['hue'],
  categorical: readonly HueScale[],
  hueSteps: Pick<ResolvedThemeTokens, 'source' | 'increase' | 'decrease'>,
): ResolvedThemeTokens {
  const source: Record<string, unknown> = { hue, ...definition };
  const resolved = createResolver(source)(source, 'theme') as Partial<ResolvedThemeTokens>;
  const text = (resolved.text ?? {}) as ResolvedThemeTokens['text'];
  const background = (resolved.background ?? {}) as ResolvedThemeTokens['background'];
  return {
    ...resolved,
    hue,
    categorical,
    text: {
      ...text,
      action: statefulActions(text.action),
      formfield: statefulColor(text.formfield),
    },
    background: {
      ...background,
      action: statefulActions(background.action),
      formfield: statefulColor(background.formfield),
    },
    ...hueSteps,
  } as ResolvedThemeTokens;
}

function statefulActions(
  actions: Readonly<Partial<Record<ActionVariant, StatefulColor>>> | undefined,
) {
  return Object.fromEntries(
    ACTION_VARIANTS.map((variant) => [variant, statefulColor(actions?.[variant])]),
  ) as Readonly<Record<ActionVariant, StatefulColor>>;
}

function statefulColor(color: StatefulColor | undefined): StatefulColor {
  const value = color ?? ({} as StatefulColor);
  return {
    ...value,
    state: (states) => value[ACTION_STATES.find((state) => states[state]) ?? 'base'],
  };
}

function compileHueSteps(
  hue: ResolvedHue,
): Pick<ResolvedThemeTokens, 'source' | 'increase' | 'decrease'> {
  const index = new Map<string, { hue: string; step: (typeof HUE_STEPS)[number]; position: number }>();
  for (const [name, scale] of Object.entries(hue)) {
    HUE_STEPS.forEach((step, position) => {
      if (!index.has(scale[step])) index.set(scale[step], { hue: name, step, position });
    });
  }
  const shift = (color: string, amount: number) => {
    const match = index.get(color);
    if (!match) return color;
    const offset = Number.isFinite(amount) ? Math.trunc(amount) : 0;
    const position = Math.max(0, Math.min(HUE_STEPS.length - 1, match.position + offset));
    return hue[match.hue][HUE_STEPS[position]!];
  };
  return {
    source: (color) => {
      const match = index.get(color);
      return match ? { hue: match.hue, step: match.step } : undefined;
    },
    increase: (color, amount = 1) => shift(color, amount),
    decrease: (color, amount = 1) => shift(color, -amount),
  };
}

function resolveHue(definition: ThemeDefinition['hue']): ResolvedHue {
  const source = definition as Record<string, unknown>;
  const cache = new Map<string, HueScale>();

  function resolve(name: string, stack: string[]): HueScale {
    const hit = cache.get(name);
    if (hit) return hit;
    if (stack.includes(name)) throw new Error(`Circular hue reference: ${[...stack, name].join(' -> ')}`);
    const value = source[name];
    if (typeof value === 'string') {
      const match = /^\$hue\.(.+)$/.exec(value);
      if (!match?.[1]) throw new Error(`Hue alias "${value}" must reference a hue scale`);
      if (source[match[1]] === undefined) throw new Error(`Hue alias "${value}" references a missing hue`);
      const result = resolve(match[1], [...stack, name]);
      cache.set(name, result);
      return result;
    }
    if (!isRecord(value)) throw new Error(`Hue "${name}" was not found`);
    const result = Object.fromEntries(
      HUE_STEPS.map((step) => {
        const color = value[String(step)];
        if (typeof color !== 'string' || !isHexColor(color)) {
          throw new Error(`Invalid hue color at "hue.${name}.${step}"`);
        }
        return [step, color];
      }),
    ) as HueScale;
    for (const step of Object.keys(value)) {
      if (!HUE_STEPS.includes(Number(step) as (typeof HUE_STEPS)[number])) {
        throw new Error(`Unknown hue step at "hue.${name}.${step}"`);
      }
    }
    cache.set(name, result);
    return result;
  }

  return Object.fromEntries(Object.keys(source).map((name) => [name, resolve(name, [])])) as ResolvedHue;
}

function createResolver(source: Record<string, unknown>) {
  const cache = new Map<string, string>();

  function resolve(value: unknown, path: string, stack: string[] = []): unknown {
    if (typeof value === 'string') return resolveColor(value, path, stack);
    if (typeof value === 'number') return value;
    if (!isRecord(value)) throw new Error(`Invalid theme value at "${path}"`);
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [resolvedKey(key), resolve(item, `${path}.${key}`, stack)]),
    );
  }

  function resolveColor(value: string, path: string, stack: string[]): string {
    if (value === 'transparent') return value;
    if (isHexColor(value)) return value;
    if (!value.startsWith('$')) throw new Error(`Invalid color "${value}" at "${path}"`);
    const target = value.slice(1);
    const hit = cache.get(target);
    if (hit) return hit;
    if (stack.includes(target)) {
      throw new Error(`Circular theme reference: ${[...stack, target].join(' -> ')}`);
    }
    const result = resolve(readColor(source, target), target, [...stack, target]);
    if (typeof result !== 'string') {
      throw new Error(`Theme reference "${value}" at "${path}" is not a color`);
    }
    cache.set(target, result);
    return result;
  }

  return (value: unknown, path: string) => resolve(value, path);
}

function readColor(source: Record<string, unknown>, path: string): unknown {
  const match = /^hue\.(.+)\.(100|200|300|400|500|600|700|800|900)$/.exec(path);
  if (!match?.[1] || !match[2]) return read(source, path);
  const scales = source.hue;
  const scale = isRecord(scales) ? scales[match[1]] : undefined;
  const color = isRecord(scale) ? scale[match[2]] : undefined;
  if (color === undefined) throw new Error(`Theme reference "$${path}" was not found`);
  return color;
}

function resolvedKey(key: string): string {
  if (!key.startsWith('$')) return key;
  const state = key.slice(1);
  return (ACTION_STATES as readonly string[]).includes(state) ? state : key;
}

function read(source: Record<string, unknown>, path: string): unknown {
  const result = path
    .split('.')
    .reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), source);
  if (result === undefined) throw new Error(`Theme reference "$${path}" was not found`);
  return result;
}

/** Validate the fully resolved shape so a partial custom theme cannot reach the UI. */
export function assertResolvedTheme(theme: ResolvedTheme): void {
  const colors: Array<[string, unknown]> = [
    ['text.base', theme.text.base],
    ['text.muted', theme.text.muted],
    ['text.faint', theme.text.faint],
    ...ACTION_VARIANTS.map((variant) => [`text.action.${variant}`, theme.text.action[variant]?.base] as [string, unknown]),
    ['text.formfield', theme.text.formfield.base],
    ...FEEDBACK_KINDS.map(
      (kind) => [`text.feedback.${kind}`, theme.text.feedback[kind]?.base] as [string, unknown],
    ),
    ['background.base', theme.background.base],
    ['background.raised.base', theme.background.raised.base],
    ['background.raised.high', theme.background.raised.high],
    ['background.raised.max', theme.background.raised.max],
    ...ACTION_VARIANTS.map(
      (variant) => [`background.action.${variant}`, theme.background.action[variant]?.base] as [string, unknown],
    ),
    ['background.formfield', theme.background.formfield.base],
    ...FEEDBACK_KINDS.map(
      (kind) => [`background.feedback.${kind}`, theme.background.feedback[kind]?.base] as [string, unknown],
    ),
    ['border.base', theme.border.base],
    ['scrollbar.base', theme.scrollbar.base],
    ['diff.text.added', theme.diff.text.added],
    ['diff.text.removed', theme.diff.text.removed],
    ['diff.text.context', theme.diff.text.context],
    ['diff.text.hunkHeader', theme.diff.text.hunkHeader],
    ['diff.background.added', theme.diff.background.added],
    ['diff.background.removed', theme.diff.background.removed],
    ['diff.background.context', theme.diff.background.context],
    ['diff.highlight.added', theme.diff.highlight.added],
    ['diff.highlight.removed', theme.diff.highlight.removed],
    ['diff.lineNumber.text', theme.diff.lineNumber.text],
    ['diff.lineNumber.background.added', theme.diff.lineNumber.background.added],
    ['diff.lineNumber.background.removed', theme.diff.lineNumber.background.removed],
    ...SYNTAX_TOKENS.map((token) => [`syntax.${token}`, theme.syntax[token]] as [string, unknown]),
    ...MARKDOWN_TOKENS.map((token) => [`markdown.${token}`, theme.markdown[token]] as [string, unknown]),
  ];
  const missing = colors.filter(([, value]) => typeof value !== 'string').map(([path]) => path);
  if (missing.length > 0) {
    throw new Error(`theme is missing required tokens: ${missing.join(', ')}`);
  }
}
