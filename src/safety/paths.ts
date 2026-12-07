import path from 'node:path';

/**
 * Path sensitivity is intentionally narrower than "everything under /etc".
 * Reading `/etc/nginx/nginx.conf` is normal diagnostics; reading `/etc/shadow`
 * or a private key is a data-exfiltration risk and needs approval. Writing any
 * system configuration, boot file, account database, or executable is critical.
 *
 * The rules are POSIX-only because commands run on remote Linux hosts.
 */

export type PathSensitivity = 'normal' | 'sensitive' | 'critical';

const SENSITIVE_READ: readonly RegExp[] = [
  // Relative paths such as `../etc/shadow` can resolve to the same file.
  /^(?:\.\.?\/)*\/?etc\/(?:shadow|gshadow)$/,
  /^(?:\.\.?\/)*\/?etc\/sudoers(?:\.d(?:\/.*)?)?$/,
  /^(?:\.\.?\/)*\/?etc\/ssh\/(?:ssh_host_[^/]+_key|[^/]*_(?:rsa|dsa|ecdsa|ed25519))$/,
  /(?:^|\/)\.ssh\/(?:id_[^/]+|authorized_keys)$/,
  /(?:^|\/)id_(?:rsa|dsa|ecdsa|ed25519)$/,
  /\.(?:pem|key|p12|pfx)$/i,
  /(?:^|\/)\.env(?:\.[^/]*)?$/,
  /(?:^|\/)(?:credentials|secrets?|tokens?)(?:\.[^/]*)?$/i,
  /^\/proc\/[^/]+\/environ$/,
  /^\/proc\/[^/]+\/mem$/,
  /^\/proc\/kcore$/,
];

const CRITICAL_WRITE: readonly RegExp[] = [
  /^(?:\.\.?\/)*\/?(?:etc|boot)(?:\/|$)/,
  /^(?:\.\.?\/)*\/?root(?:\/|$)/,
  /^\/usr\/(?:bin|sbin|lib|lib64)(?:\/|$)/,
  /^\/usr\/local\/(?:bin|sbin|lib)(?:\/|$)/,
  /^\/lib(?:32|64)?(?:\/|$)/,
  /^\/bin(?:\/|$)/,
  /^\/sbin(?:\/|$)/,
  /^\/var\/spool\/(?:cron|at)(?:\/|$)/,
  /^\/proc\/sys(?:\/|$)/,
  /^\/sys(?:\/|$)/,
  /^\/dev\/(?:sd|nvme|vd|xvd|hd|disk|mapper|loop)/,
  /(?:^|~|\/root|\/home\/[^/]+)\/\.ssh(?:\/|$)/,
  /(?:^|\/)authorized_keys$/,
];

/** Quick guard so ordinary commands skip tokenization. */
const SENSITIVE_HINT =
  /shadow|gshadow|sudoers|\.ssh|id_(?:rsa|dsa|ecdsa|ed25519)|\.pem|\.key|\.env|credentials|secrets?|tokens?|environ|kcore/i;

/** Lowercase-free POSIX normalization: strip URL/quote noise, then resolve `.` and `..`. */
export function normalizeRemotePath(value: string): string {
  let text = value.trim();
  if (!text) return '';
  text = text.replace(/^file:\/\//i, '');
  text = text.replace(/^['"]+|['"]+$/g, '');
  // Shell/SQL punctuation that commonly trails a path token.
  text = text.replace(/[),;]+$/g, '');
  if (!text) return '';
  const normalized = path.posix.normalize(text);
  return normalized.length > 1 ? normalized.replace(/\/+$/g, '') : normalized;
}

export function isSensitiveReadPath(value: string): boolean {
  const normalized = normalizeRemotePath(value);
  if (!normalized) return false;
  return SENSITIVE_READ.some((pattern) => pattern.test(normalized));
}

export function isCriticalWritePath(value: string): boolean {
  const normalized = normalizeRemotePath(value);
  if (!normalized) return false;
  return CRITICAL_WRITE.some((pattern) => pattern.test(normalized));
}

export function classifyReadPath(value: string): PathSensitivity {
  return isSensitiveReadPath(value) ? 'sensitive' : 'normal';
}

export function classifyWritePath(value: string): PathSensitivity {
  return isCriticalWritePath(value) ? 'critical' : 'normal';
}

/**
 * Best-effort detection of a sensitive path mentioned anywhere in a command
 * line. It runs on every not-yet-classified command, so `cat /etc/shadow` and
 * `grep x /root/.ssh/id_ed25519` become an approval even though the command
 * itself is proven read-only. False positives ask; false negatives are the
 * dangerous case, so the tokenizer deliberately errs toward detection.
 */
export function findSensitiveReadPath(source: string): string | undefined {
  if (!SENSITIVE_HINT.test(source)) return undefined;
  const tokens = source.split(/[\s'"`;|&()<>=,]+/);
  for (const token of tokens) {
    if (!token) continue;
    const candidate = normalizeRemotePath(token);
    if (candidate && isSensitiveReadPath(candidate)) return candidate;
  }
  return undefined;
}
