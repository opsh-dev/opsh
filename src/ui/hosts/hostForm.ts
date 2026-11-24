export interface HostFormValues {
  name: string;
  address: string;
  port: string;
  user: string;
  auth: string;
  keyPath: string;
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

export type HostAuthOption = (typeof HOST_AUTH_OPTIONS)[number];

const HOST_FORM_KEYS: Array<keyof HostFormValues> = [
  'name',
  'address',
  'port',
  'user',
  'auth',
  'keyPath',
  'tags',
  'group',
  'proxyJump',
];

/** Fields shown for the selected auth method. `key path` only applies to key auth. */
export function hostFormFields(auth: string): Array<keyof HostFormValues> {
  return HOST_FORM_KEYS.filter((key) => key !== 'keyPath' || auth === 'key');
}
