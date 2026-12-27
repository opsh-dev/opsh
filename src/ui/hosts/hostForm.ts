import {
  HOST_PLATFORM_OPTIONS,
  HOST_SHELL_OPTIONS,
  isAutoPlatform,
  isVendorPlatform,
} from '../../core/hostTarget.js';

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
  proxyCommand: string;
  hostKeyAlias: string;
}

/** Connections use the project's entry, so a change made here would have no effect. */
export function projectHostError(name: string): string {
  return `Host ${name} is defined in the project opsh.yaml. Edit that file to change it.`;
}

export const HOST_AUTH_OPTIONS = [
  'agent',
  'key',
  'password',
  'keyboard-interactive',
] as const;

export { HOST_PLATFORM_OPTIONS, HOST_SHELL_OPTIONS, isAutoPlatform, isVendorPlatform };

export type HostAuthOption = (typeof HOST_AUTH_OPTIONS)[number];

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
  'proxyCommand',
  'hostKeyAlias',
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
