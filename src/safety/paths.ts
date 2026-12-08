import path from 'node:path';
import type { TargetPlatform } from '../config/types.js';

/**
 * Path sensitivity is intentionally narrower than "everything under /etc".
 * Reading `/etc/nginx/nginx.conf` is normal diagnostics; reading `/etc/shadow`
 * or a private key is a data-exfiltration risk and needs approval. Writing any
 * system configuration, boot file, account database, or executable is critical.
 *
 * The rules are chosen by target platform: POSIX for Linux/macOS/BSD/ESXi and
 * drive-letter aware rules for Windows.
 */

export type PathSensitivity = 'normal' | 'sensitive' | 'critical';

const SENSITIVE_READ_POSIX: readonly RegExp[] = [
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

/** BSD account databases and macOS's /private prefix. */
const SENSITIVE_READ_BSD: readonly RegExp[] = [
  ...SENSITIVE_READ_POSIX,
  /^(?:\.\.?\/)*\/?(?:private\/)?etc\/master\.passwd$/,
  /^(?:\.\.?\/)*\/?(?:private\/)?etc\/passwd\.edit$/,
  /^(?:\.\.?\/)*\/?private\/etc\/(?:shadow|gshadow)$/,
  /^(?:\.\.?\/)*\/?private\/etc\/sudoers(?:\.d(?:\/.*)?)?$/,
  /^(?:\.\.?\/)*\/?private\/etc\/ssh\/(?:ssh_host_[^/]+_key|[^/]*_(?:rsa|dsa|ecdsa|ed25519))$/,
  /(?:^|\/)var\/root\/\.ssh\/(?:id_[^/]+|authorized_keys)$/,
];

const SENSITIVE_READ_WINDOWS: readonly RegExp[] = [
  // Windows account databases and credential stores.
  /(?:^|\/)windows\/system32\/config\/(?:sam|security|system)$/i,
  /(?:^|\/)windows\/system32\/config\/(?:sam|security|system)\.(?:log|sav)$/i,
  /(?:^|\/)programdata\/microsoft\/crypto\/(?:rsa|keys)(?:\/|$)/i,
  /(?:^|\/)users\/[^/]+\/ntuser\.dat$/i,
  /(?:^|\/)users\/[^/]+\/appdata\/(?:local|roaming)\/microsoft\/credentials(?:\/|$)/i,
  /(?:^|\/)\.ssh\/(?:id_[^/]+|authorized_keys)$/i,
  /(?:^|\/)id_(?:rsa|dsa|ecdsa|ed25519)$/i,
  /\.(?:pem|key|p12|pfx)$/i,
  /(?:^|\/)\.env(?:\.[^/]*)?$/i,
  /(?:^|\/)(?:credentials|secrets?|tokens?)(?:\.[^/]*)?$/i,
  /(?:^|\/)unattend\.xml$/i,
];

const CRITICAL_WRITE_POSIX: readonly RegExp[] = [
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

const CRITICAL_WRITE_WINDOWS: readonly RegExp[] = [
  /^[a-z]:\/?$/i,
  /^[a-z]:\/windows(?:\/|$)/i,
  /^[a-z]:\/program files(?:\/|$)/i,
  /^[a-z]:\/program files \(x86\)(?:\/|$)/i,
  /^[a-z]:\/programdata(?:\/|$)/i,
  /^[a-z]:\/(?:boot|bootmgr)(?:\/|$)/i,
  /^[a-z]:\/users\/(?:default|public)(?:\/|$)/i,
  /(?:^|\/)\.ssh(?:\/|$)/i,
  /(?:^|\/)authorized_keys$/i,
];

const CRITICAL_WRITE_BSD: readonly RegExp[] = [
  ...CRITICAL_WRITE_POSIX,
  /^(?:\.\.?\/)*\/?private\/etc(?:\/|$)/,
  /^\/System(?:\/|$)/,
  /^\/Library(?:\/|$)/,
  /^\/private\/var\/db(?:\/|$)/,
];

/** Quick guard so ordinary commands skip tokenization. */
const SENSITIVE_HINT =
  /shadow|gshadow|master\.passwd|sudoers|\.ssh|id_(?:rsa|dsa|ecdsa|ed25519)|\.pem|\.key|\.p12|\.pfx|\.env|credentials|secrets?|tokens?|environ|kcore|system32|ntuser|unattend/i;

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

/** Drive-letter aware normalization. Matching is case-insensitive. */
export function normalizeWindowsPath(value: string): string {
  let text = value.trim();
  if (!text) return '';
  text = text.replace(/^file:\/\//i, '');
  text = text.replace(/^['"]+|['"]+$/g, '');
  text = text.replace(/[),;]+$/g, '');
  if (!text) return '';
  text = text.replace(/\\/g, '/').replace(/\/+/g, '/');
  const normalized = path.posix.normalize(text);
  return normalized.length > 1 ? normalized.replace(/\/+$/g, '') : normalized;
}

function isWindowsPlatform(platform: TargetPlatform): boolean {
  return platform === 'windows';
}

function sensitivePatterns(platform: TargetPlatform): readonly RegExp[] {
  if (platform === 'windows') return SENSITIVE_READ_WINDOWS;
  if (platform === 'darwin' || platform === 'freebsd') return SENSITIVE_READ_BSD;
  return SENSITIVE_READ_POSIX;
}

function criticalPatterns(platform: TargetPlatform): readonly RegExp[] {
  if (platform === 'windows') return CRITICAL_WRITE_WINDOWS;
  if (platform === 'darwin' || platform === 'freebsd') return CRITICAL_WRITE_BSD;
  return CRITICAL_WRITE_POSIX;
}

function normalizeFor(value: string, platform: TargetPlatform): string {
  return isWindowsPlatform(platform) ? normalizeWindowsPath(value) : normalizeRemotePath(value);
}

export function isSensitiveReadPath(value: string, platform: TargetPlatform = 'linux'): boolean {
  const normalized = normalizeFor(value, platform);
  if (!normalized) return false;
  return sensitivePatterns(platform).some((pattern) => pattern.test(normalized));
}

export function isCriticalWritePath(value: string, platform: TargetPlatform = 'linux'): boolean {
  const normalized = normalizeFor(value, platform);
  if (!normalized) return false;
  return criticalPatterns(platform).some((pattern) => pattern.test(normalized));
}

export function classifyReadPath(
  value: string,
  platform: TargetPlatform = 'linux',
): PathSensitivity {
  return isSensitiveReadPath(value, platform) ? 'sensitive' : 'normal';
}

export function classifyWritePath(
  value: string,
  platform: TargetPlatform = 'linux',
): PathSensitivity {
  return isCriticalWritePath(value, platform) ? 'critical' : 'normal';
}

/**
 * Best-effort detection of a sensitive path mentioned anywhere in a command
 * line. It runs on every not-yet-classified command, so `cat /etc/shadow` and
 * `grep x /root/.ssh/id_ed25519` become an approval even though the command
 * itself is proven read-only. False positives ask; false negatives are the
 * dangerous case, so the tokenizer deliberately errs toward detection.
 */
export function findSensitiveReadPath(
  source: string,
  platform: TargetPlatform = 'linux',
): string | undefined {
  if (!SENSITIVE_HINT.test(source)) return undefined;
  const tokens = source.split(/[\s'"`;|&()<>=,]+/);
  for (const token of tokens) {
    if (!token) continue;
    const candidate = normalizeFor(token, platform);
    if (candidate && isSensitiveReadPath(candidate, platform)) return candidate;
  }
  return undefined;
}
