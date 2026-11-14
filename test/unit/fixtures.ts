import type { HostConfig } from '../../src/config/types.js';

export function host(name: string, patch: Partial<HostConfig> = {}): HostConfig {
  return {
    name,
    address: '10.0.0.10',
    port: 22,
    user: 'deploy',
    auth: { type: 'agent' },
    tags: [],
    ...patch,
  };
}

export const hosts: HostConfig[] = [
  host('web-01', { tags: ['web', 'prod'], group: 'eu-west' }),
  host('web-02', { tags: ['web', 'prod'], group: 'eu-west' }),
  host('db-01', { tags: ['db', 'prod'], group: 'eu-west' }),
  host('web-staging', { tags: ['web', 'staging'], group: 'us-east' }),
  host('bastion', { tags: ['infra'], group: 'eu-west' }),
];
