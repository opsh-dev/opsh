import { HOST_PLATFORMS, TARGET_SHELLS, type TargetPlatform } from '../../config/types.js';

export interface HostFormValues {
  name: string;
  address: string;
  port: string;
  user: string;
  auth: string;
  keyPath: string;
  platform: string;
  shell: string;
  allowCommands: string;
  tags: string;
  group: string;
  proxyJump: string;
}

export const HOST_AUTH_OPTIONS = [
  'agent',
  'key',
  'password',
  'keyboard-interactive',
] as const;

export const HOST_PLATFORM_OPTIONS = HOST_PLATFORMS;
export const HOST_SHELL_OPTIONS = TARGET_SHELLS;

export type HostAuthOption = (typeof HOST_AUTH_OPTIONS)[number];
export type HostPlatformOption = (typeof HOST_PLATFORM_OPTIONS)[number];
export type HostShellOption = (typeof HOST_SHELL_OPTIONS)[number];

const VENDOR_PLATFORMS = new Set<TargetPlatform>(['ios', 'junos', 'generic']);

export function isVendorPlatform(platform: string | undefined): boolean {
  return VENDOR_PLATFORMS.has((platform ?? 'linux') as TargetPlatform);
}

export function isAutoPlatform(platform: string | undefined): boolean {
  return (platform ?? 'linux') === 'auto';
}

const HOST_FORM_KEYS: Array<keyof HostFormValues> = [
  'name',
  'address',
  'port',
  'user',
  'auth',
  'keyPath',
  'platform',
  'shell',
  'allowCommands',
  'tags',
  'group',
  'proxyJump',
];

/** Fields shown for the selected auth method and platform. */
export function hostFormFields(auth: string, platform?: string): Array<keyof HostFormValues> {
  return HOST_FORM_KEYS.filter(
    (key) =>
      (key !== 'keyPath' || auth === 'key') &&
      (key !== 'shell' || !isAutoPlatform(platform)) &&
      (key !== 'allowCommands' || isVendorPlatform(platform)),
  );
}
