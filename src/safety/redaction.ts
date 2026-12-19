import { DEFAULT_REDACTION_PATTERNS } from '../config/defaults.js';
import { UserError } from '../util/errors.js';

const REDACTED = '[REDACTED]';

/**
 * Object keys whose value is a credential. Exact names, snake/kebab suffixes,
 * and camelCase suffixes are covered, but plural token-count fields such as
 * `inputTokens` are not: those are accounting data, not secrets.
 */
const SECRET_KEY =
  /^(?:pass(?:word)?|passwd|pwd|secret|secrets|token|tokens|api[_-]?key|access[_-]?key|authorization|credentials?|private[_-]?key)$/i;
const SECRET_KEY_SUFFIX =
  /(?:^|[_-])(?:pass(?:word)?|passwd|pwd|secret|secrets|token|tokens|api[_-]?key|access[_-]?key|authorization|credentials?|private[_-]?key)$/i;
const SECRET_KEY_CAMEL =
  /(?:pass(?:word)?|passwd|secret|secrets|token(?!s)|apiKey|accessKey|authorization|credentials?|privateKey)$/i;

function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key) || SECRET_KEY_SUFFIX.test(key) || SECRET_KEY_CAMEL.test(key);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class Redactor {
  private readonly sourcePatterns: string[];
  private readonly patterns: RegExp[];

  constructor(patterns: string[] = DEFAULT_REDACTION_PATTERNS) {
    this.sourcePatterns = [...patterns];
    this.patterns = patterns.map((input) => {
      // JavaScript does not support the common PCRE inline flag form "(?i)" at the start.
      // Accept it in config files for convenience and apply the i flag instead.
      const flagless = input.replace(/^\(\?i\)/, '');
      try {
        return new RegExp(flagless, 'gi');
      } catch (error) {
        throw new UserError(`opsh: invalid redaction pattern "${input}": ${(error as Error).message}`);
      }
    });
  }

  /** Return a run-scoped redactor that also masks exact secret values. */
  withSecrets(values: readonly string[]): Redactor {
    const literals = [...new Set(values.filter((value) => value.length > 0))]
      .sort((left, right) => right.length - left.length)
      .map(escapeRegExp);
    if (literals.length === 0) return this;
    return new Redactor([...this.sourcePatterns, ...literals]);
  }

  redact(text: string): string {
    let out = text;
    for (const pattern of this.patterns) {
      pattern.lastIndex = 0;
      out = out.replace(pattern, REDACTED);
    }
    return out;
  }

  redactObject<T>(value: T): T {
    if (typeof value === 'string') return this.redact(value) as T;
    if (Array.isArray(value)) return value.map((item) => this.redactObject(item)) as T;
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
        if (isSecretKey(key)) {
          out[key] = REDACTED;
        } else {
          out[key] = this.redactObject(inner);
        }
      }
      return out as T;
    }
    return value;
  }
}
