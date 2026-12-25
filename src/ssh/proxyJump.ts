import os from 'node:os';
import type { HostConfig } from '../config/types.js';

/** Split `[user@]host[:port]`, with an optional `ssh://` prefix and `[IPv6]` brackets. */
function parseHop(raw: string): { user?: string; address: string; port?: number } {
  const text = raw.replace(/^ssh:\/\//i, '').replace(/\/$/, '');
  const at = text.lastIndexOf('@');
  const user = at > 0 ? text.slice(0, at) : undefined;
  const rest = text.slice(at + 1);
  const match = /^\[([^\]]+)\](?::(\d+))?$/.exec(rest) ?? /^([^:]+):(\d+)$/.exec(rest);
  const port = Number(match?.[2]);
  return {
    ...(user ? { user } : {}),
    address: match?.[1] ?? rest,
    ...(port > 0 ? { port } : {}),
  };
}

/**
 * Resolve a ProxyJump value into the hosts to connect through, in order. A hop
 * that names an inventory host uses its settings; an explicit user or port in
 * the hop overrides them, as in OpenSSH.
 */
export function resolveProxyJump(value: string, inventory: ReadonlyMap<string, HostConfig>): HostConfig[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((raw) => {
      const exact = inventory.get(raw);
      if (exact) return exact;
      const { user, address, port } = parseHop(raw);
      const known = inventory.get(address);
      // The name stays the full hop, so prompts and cached secrets are not
      // shared with the inventory host when the user differs.
      if (known) return { ...known, name: raw, user: user ?? known.user, port: port ?? known.port };
      return {
        name: raw,
        address,
        port: port ?? 22,
        user: user ?? os.userInfo().username,
        auth: { type: 'agent' },
        tags: [],
      };
    });
}
