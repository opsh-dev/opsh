/** Whether `value` is one plain `known_hosts` name: no separators, wildcards, hashes, or markers. */
export function isHostKeyAlias(value: string): boolean {
  return /^[^\s,*?!|#@[\]]+$/.test(value);
}
