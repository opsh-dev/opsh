import { describe, expect, it } from 'vitest';
import type { HostView } from '../../../../src/core/types.js';
import { buildSidebarEntries, sidebarHeading, windowSidebar } from '../../../../src/ui/hosts/sidebarModel.js';

function host(name: string, group?: string, tags: string[] = []): HostView {
  return {
    host: {
      name,
      address: '127.0.0.1',
      port: 22,
      user: 'dev',
      auth: { type: 'agent' },
      tags,
      ...(group ? { group } : {}),
    },
    status: 'disconnected',
    attempt: 0,
  };
}

describe('sidebar model', () => {
  it('groups hosts with a heading and a gap between groups', () => {
    const entries = buildSidebarEntries([
      host('web-01', 'web'),
      host('web-02', 'web'),
      host('db-01', 'db'),
    ]);

    expect(entries.map((entry) => entry.kind)).toEqual([
      'group',
      'host',
      'host',
      'gap',
      'group',
      'host',
    ]);
    expect(entries[0]).toMatchObject({ kind: 'group', label: 'web' });
    expect(entries[4]).toMatchObject({ kind: 'group', label: 'db' });
  });

  it('falls back to the first tag, then to ungrouped', () => {
    const entries = buildSidebarEntries([
      host('tagged', undefined, ['edge']),
      host('plain'),
    ]);

    expect(
      entries.filter((entry) => entry.kind === 'group').map((entry) => entry.label),
    ).toEqual(['edge', 'ungrouped']);
  });

  it('scrolls down only when the cursor leaves the window', () => {
    const entries = buildSidebarEntries(
      Array.from({ length: 10 }, (_, index) => host(`h${index}`, 'all')),
    );

    const inside = windowSidebar(entries, 3, 4, 2);
    expect(inside.start).toBe(2);

    const below = windowSidebar(entries, 7, 4, 2);
    expect(below.start).toBe(5);
    expect(below.visible.filter((entry) => entry.kind === 'host')).toHaveLength(4);
  });

  it('scrolls up when the cursor moves above the window', () => {
    const entries = buildSidebarEntries(
      Array.from({ length: 10 }, (_, index) => host(`h${index}`, 'all')),
    );

    const result = windowSidebar(entries, 2, 4, 5);

    expect(result.start).toBe(3);
    expect(
      result.visible.some((entry) => entry.kind === 'host' && entry.index === 2),
    ).toBe(true);
  });

  it('keeps a group heading when the window starts at its first host', () => {
    const entries = buildSidebarEntries([
      host('web-01', 'web'),
      host('web-02', 'web'),
      host('db-01', 'db'),
      host('db-02', 'db'),
    ]);

    const result = windowSidebar(entries, 2, 2, 99);

    expect(result.start).toBe(4);
    expect(result.visible[0]).toMatchObject({ kind: 'group', label: 'db' });
    expect(result.hiddenAbove).toBe(2);
    expect(result.hiddenBelow).toBe(1);
  });

  it('clamps the window at both ends', () => {
    const entries = buildSidebarEntries(
      Array.from({ length: 6 }, (_, index) => host(`h${index}`, 'all')),
    );

    expect(windowSidebar(entries, 5, 4, 99).start).toBe(3);
    expect(windowSidebar(entries, 0, 4, 99).start).toBe(0);
    expect(windowSidebar(entries, 0, 0).start).toBe(0);
  });

  it('can omit decorative gaps so more hosts fit', () => {
    const hosts = [
      host('web-01', 'web'),
      host('db-01', 'db'),
      host('cache-01', 'cache'),
    ];

    expect(buildSidebarEntries(hosts, [], false).map((entry) => entry.kind)).toEqual([
      'group',
      'host',
      'group',
      'host',
      'group',
      'host',
    ]);
  });

  it('uses the persisted group order', () => {
    const entries = buildSidebarEntries(
      [host('db-01', 'db'), host('web-01', 'web')],
      ['web', 'db'],
    );

    const groups = entries.flatMap((entry) => (entry.kind === 'group' ? [entry.label] : []));
    expect(groups).toEqual(['web', 'db']);
  });

  it('renders empty persisted groups and puts ungrouped last', () => {
    const entries = buildSidebarEntries([host('web-01', 'web'), host('plain')], [
      'web',
      'empty',
    ]);

    expect(
      entries.flatMap((entry) => (entry.kind === 'group' ? [entry.label] : [])),
    ).toEqual(['web', 'empty', 'ungrouped']);
    expect(entries.some((entry) => entry.kind === 'empty' && entry.group === 'empty')).toBe(true);
  });

  it('counts hidden hosts instead of group headings and gaps', () => {
    const entries = buildSidebarEntries([
      host('web-01', 'web'),
      host('web-02', 'web'),
      host('db-01', 'db'),
      host('db-02', 'db'),
    ]);

    // Entries: group web, host, host, gap, group db, host, host.
    const result = windowSidebar(entries, 3, 4);

    expect(result.start).toBe(3);
    expect(result.hiddenAbove).toBe(2);
    expect(result.hiddenBelow).toBe(0);
  });
});

describe('sidebar heading', () => {
  it('drops the target label, then the connected count, instead of wrapping', () => {
    const both = { showConnected: true, showTargetLabel: true };
    expect(sidebarHeading(28, 120, 120, 120)).toEqual(both);
    expect(sidebarHeading(21, 12, 12, 12)).toEqual({ showConnected: true, showTargetLabel: false });
    expect(sidebarHeading(15, 120, 120, 120)).toEqual({ showConnected: false, showTargetLabel: false });
  });

  it('shows no count while nothing is connected, and no label without hosts', () => {
    expect(sidebarHeading(28, 0, 2, 2)).toEqual({ showConnected: false, showTargetLabel: true });
    expect(sidebarHeading(28, 0, 0, 0)).toEqual({ showConnected: false, showTargetLabel: false });
  });
});
