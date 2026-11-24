export interface TargetPatch {
  targetExpression?: string;
  targetHosts?: string[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Keep a renamed host in the target set. Manual selections just swap the name.
 * Expressions rewrite host-name tokens (`web-01`, `name:web-01`, `host:web-01`)
 * while leaving `tag:`/`group:` terms and globs alone.
 */
export function renameTargetHost(
  expression: string,
  targetHosts: readonly string[],
  oldName: string,
  newName: string,
): TargetPatch | undefined {
  if (!targetHosts.includes(oldName)) return undefined;
  if (expression === 'manual') {
    return {
      targetHosts: targetHosts.map((name) => (name === oldName ? newName : name)),
    };
  }
  const token = escapeRegExp(oldName);
  let next = expression.replace(
    new RegExp(`(?<![A-Za-z0-9_.-])(name|host):${token}(?![A-Za-z0-9_.-])`, 'g'),
    (_match, prefix: string) => `${prefix}:${newName}`,
  );
  next = next.replace(
    new RegExp(`(?<![A-Za-z0-9_.:-])${token}(?![A-Za-z0-9_.?*-])`, 'g'),
    () => newName,
  );
  return next === expression ? undefined : { targetExpression: next };
}
