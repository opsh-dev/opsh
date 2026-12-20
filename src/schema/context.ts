/**
 * Operator and project context loaded for a task. These files are guidance for
 * the model, never policy: they cannot change approvals, targets, mode, or the
 * tool catalog.
 */

export const CONTEXT_LIMITS = {
  /** Maximum characters loaded from one AGENTS.md file. */
  agentsFileChars: 12_000,
  /** Maximum characters loaded from one skill body or supporting file. */
  skillFileChars: 16_000,
  /** Maximum number of skills discovered across both scopes. */
  skills: 32,
} as const;

export type ContextScope = 'user' | 'project';

export interface ContextDocument {
  kind: 'agents';
  scope: ContextScope;
  /** Display path; user paths keep `~/...` shortening outside the loader. */
  path: string;
  content: string;
  /** Loaded characters after truncation. */
  chars: number;
  /** Original file size in bytes. */
  bytes: number;
  truncated: boolean;
}

export interface SkillDefinition {
  id: string;
  name: string;
  description: string;
  scope: ContextScope;
  /** Package that provided this skill, when it came from an opsh package. */
  packageName?: string;
  /** Path to `SKILL.md`. */
  path: string;
  /** Canonical skill directory; supporting files must stay inside it. */
  root: string;
  body: string;
  chars: number;
  bytes: number;
  truncated: boolean;
}

export interface ContextSources {
  instructions: ContextDocument[];
  skills: SkillDefinition[];
  warnings: string[];
}

export function emptyContextSources(): ContextSources {
  return { instructions: [], skills: [], warnings: [] };
}
