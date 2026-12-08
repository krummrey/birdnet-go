import { describe, expect, it } from 'vitest';
import {
  applyLiveCountOffsets,
  buildFrequencySnapshot,
  buildMembership,
  buildMembershipCasefoldIndex,
  casefoldName,
  compareGroupMembers,
  extractLatestSpeciesDetection,
  formatCompactRelativeTime,
  getEffectiveLastSeenMs,
  getRollingWindowDates,
  lookupSnapshotMember,
  mergeSpeciesRows,
  normalizeScientificName,
  rankSpecies,
  recordLiveSighting,
  resolveLiveSpeciesKey,
  selectLatestSpecies,
  selectVisibleGroups,
  toEpochMs,
  VISIBLE_PER_GROUP,
  type FrequencyMember,
  type FrequencySnapshot,
} from './speciesFrequency';

interface RowInput {
  scientific_name: string;
  common_name?: string;
  count?: number;
  first_heard?: string | null;
  last_heard?: string | null;
  thumbnail_url?: string | null;
}

function makeRow(overrides: Partial<RowInput> & { scientific_name: string }): RowInput {
  return {
    common_name: '',
    count: 1,
    first_heard: null,
    last_heard: null,
    thumbnail_url: null,
    ...overrides,
  };
}

function makeRows(count: number): RowInput[] {
  return Array.from({ length: count }, (_, index) => {
    const rank = index + 1;
    return makeRow({
      scientific_name: `Species ${String(rank).padStart(3, '0')}`,
      common_name: `Species ${rank}`,
      count: count - index,
      last_heard: '2026-01-01T00:00:00Z',
    });
  });
}

function member(snapshot: FrequencySnapshot, scientificName: string): FrequencyMember {
  const found = snapshot.members.find(item => item.scientificName === scientificName);
  if (!found) throw new Error(`missing member ${scientificName}`);
  return found;
}

describe('speciesFrequency normalization', () => {
  it('trims and applies NFC without changing the display casing', () => {
    expect(normalizeScientificName('  Turdus merula  ')).toBe('Turdus merula');
    const composed = 'Turdus merula';
    const decomposed = 'Turdus merula'.normalize('NFD');
    expect(normalizeScientificName(decomposed)).toBe(normalizeScientificName(composed));
  });

  it('rejects non-string names and exposes the deterministic casefold', () => {
    expect(normalizeScientificName(null)).toBe('');
    expect(normalizeScientificName(42)).toBe('');
    expect(casefoldName('Turdus Merula')).toBe('turdus merula');
  });
});

describe('speciesFrequency timestamps', () => {
  it('parses RFC3339 timestamps and rejects missing/invalid values', () => {
    expect(toEpochMs('2026-12-01T12:34:56Z')).toBe(Date.parse('2026-12-01T12:34:56Z'));
    expect(toEpochMs('')).toBeNull();
    expect(toEpochMs('   ')).toBeNull();
    expect(toEpochMs(null)).toBeNull();
    expect(toEpochMs(undefined)).toBeNull();
    expect(toEpochMs('not-a-date')).toBeNull();
    expect(toEpochMs(12345)).toBeNull();
  });

  it('extracts only scientificName and timestamp and tolerates missing speciesCode', () => {
    expect(
      extractLatestSpeciesDetection({
        scientificName: '  Turdus merula ',
        timestamp: '2026-12-01T12:00:00Z',
      })
    ).toEqual({
      scientificName: 'Turdus merula',
      timestampMs: Date.parse('2026-12-01T12:00:00Z'),
    });

    expect(
      extractLatestSpeciesDetection({ scientificName: '', timestamp: '2026-12-01T12:00:00Z' })
    ).toBeNull();
    expect(extractLatestSpeciesDetection({ scientificName: 'Turdus merula' })).toBeNull();
    expect(
      extractLatestSpeciesDetection({ scientificName: 'Turdus merula', timestamp: 'bad' })
    ).toBeNull();
    expect(extractLatestSpeciesDetection(null)).toBeNull();
    expect(extractLatestSpeciesDetection('Turdus merula')).toBeNull();
  });
});

describe('speciesFrequency merge', () => {
  it('sums counts, takes min/max valid timestamps and is API-order independent', () => {
    const rows: RowInput[] = [
      makeRow({
        scientific_name: 'Turdus merula',
        common_name: 'Blackbird',
        count: 2,
        first_heard: '2026-01-01T10:00:00Z',
        last_heard: '2026-01-03T10:00:00Z',
        thumbnail_url: 'first.jpg',
      }),
      makeRow({
        scientific_name: 'Turdus merula',
        common_name: 'Amsel',
        count: 3,
        first_heard: '2026-01-02T10:00:00Z',
        last_heard: '2026-01-04T10:00:00Z',
        thumbnail_url: '',
      }),
    ];

    const merged = mergeSpeciesRows(rows);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      key: 'Turdus merula',
      count: 5,
      commonName: 'Amsel',
      firstHeard: '2026-01-01T10:00:00Z',
      lastHeard: '2026-01-04T10:00:00Z',
      thumbnailUrl: 'first.jpg',
    });

    expect(mergeSpeciesRows([...rows].reverse())).toEqual(merged);
  });

  it('discards empty names and invalid timestamps', () => {
    const merged = mergeSpeciesRows([
      makeRow({ scientific_name: '   ', count: 5 }),
      makeRow({ scientific_name: 'Turdus merula', count: 2, last_heard: 'bad' }),
    ]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.lastHeardMs).toBeNull();
    expect(merged[0]?.lastHeard).toBeUndefined();
  });
});

describe('speciesFrequency ranking and grouping', () => {
  it('sorts by count, valid last heard and name, and assigns group boundaries', () => {
    const rows = makeRows(30);
    const members = rankSpecies(mergeSpeciesRows(rows));

    const byRank = (rank: number) => members[rank - 1];
    expect(byRank(12).group).toBe('veryFrequent');
    expect(byRank(13).group).toBe('ratherRare');
    expect(byRank(24).group).toBe('ratherRare');
    expect(byRank(25).group).toBe('rare');
    expect(byRank(30).group).toBe('rare');
  });

  it('places invalid last-heard after valid values within the same count block', () => {
    const members = rankSpecies(
      mergeSpeciesRows([
        makeRow({ scientific_name: 'Valid', count: 5, last_heard: '2026-01-01T00:00:00Z' }),
        makeRow({ scientific_name: 'Invalid', count: 5, last_heard: null }),
        makeRow({ scientific_name: 'Older', count: 5, last_heard: '2025-12-01T00:00:00Z' }),
      ])
    );

    expect(members.map(item => item.scientificName)).toEqual(['Valid', 'Older', 'Invalid']);
  });
});

describe('speciesFrequency snapshot and membership', () => {
  it('contains all members and preserves the full rare group before selection', () => {
    const snapshot = buildFrequencySnapshot(makeRows(100));

    expect(snapshot.members).toHaveLength(100);
    expect(snapshot.memberKeys.size).toBe(100);
    expect(snapshot.members[24]?.group).toBe('rare');
    expect(snapshot.members[34]?.group).toBe('rare');
    expect(snapshot.members[35]?.group).toBe('rare');
    expect(snapshot.members[36]?.group).toBe('rare');
    expect(snapshot.members[49]?.group).toBe('rare');
    expect(snapshot.members[99]?.group).toBe('rare');

    const membership = buildMembership(snapshot);
    expect(membership.size).toBe(100);
    expect(membership.has(normalizeScientificName('Species 100'))).toBe(true);
  });

  it('selects the visible twelve of the complete rare group by effective last seen', () => {
    const freshRanks = new Set([37, 50, 100]);
    const rows = makeRows(100).map((row, index) => {
      return freshRanks.has(index + 1) ? { ...row, last_heard: '2026-02-01T00:00:00Z' } : row;
    });

    const snapshot = buildFrequencySnapshot(rows);
    const groups = selectVisibleGroups(snapshot, new Map());

    expect(groups.veryFrequent).toHaveLength(12);
    expect(groups.ratherRare).toHaveLength(12);
    expect(groups.rare).toHaveLength(12);
    expect(groups.rare.map(item => item.rank)).toEqual(expect.arrayContaining([37, 50, 100]));
  });

  it('slices every group to a configured visible count', () => {
    const snapshot = buildFrequencySnapshot(makeRows(30));

    const groups = selectVisibleGroups(snapshot, new Map(), 6);

    expect(groups.veryFrequent).toHaveLength(6);
    expect(groups.ratherRare).toHaveLength(6);
    expect(groups.rare).toHaveLength(6);
    expect(groups.veryFrequent.map(item => item.rank)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(groups.ratherRare.map(item => item.rank)).toEqual([13, 14, 15, 16, 17, 18]);
    expect(groups.rare.map(item => item.rank)).toEqual([25, 26, 27, 28, 29, 30]);
  });

  it('selects a configured number of newest species across all groups for the half-width list', () => {
    const rows = makeRows(40).map((row, index) => {
      const rank = index + 1;
      if (rank === 13) return { ...row, last_heard: '2026-03-01T00:00:00Z' };
      if (rank === 30) return { ...row, last_heard: '2026-02-01T00:00:00Z' };
      return row;
    });

    const snapshot = buildFrequencySnapshot(rows);
    const latest = selectLatestSpecies(snapshot, new Map(), 8);

    expect(latest).toHaveLength(8);
    expect(latest.slice(0, 2).map(item => item.rank)).toEqual([13, 30]);
  });

  it('selects the newest twelve across all groups for the half-width list', () => {
    const rows = makeRows(40).map((row, index) => {
      const rank = index + 1;
      if (rank === 13) return { ...row, last_heard: '2026-03-01T00:00:00Z' };
      if (rank === 30) return { ...row, last_heard: '2026-02-01T00:00:00Z' };
      return row;
    });

    const snapshot = buildFrequencySnapshot(rows);
    const latest = selectLatestSpecies(snapshot, new Map());

    expect(latest).toHaveLength(VISIBLE_PER_GROUP);
    expect(latest.slice(0, 2).map(item => item.rank)).toEqual([13, 30]);
    expect(latest[0]?.group).toBe('ratherRare');
    expect(latest[1]?.group).toBe('rare');
  });

  it('promotes a live sighting to the top of the half-width list without changing its group', () => {
    const snapshot = buildFrequencySnapshot(makeRows(30));
    const target = member(snapshot, 'Species 030');
    const live = new Map([[target.key, Date.parse('2026-04-01T00:00:00Z')]]);

    const latest = selectLatestSpecies(snapshot, live);

    expect(latest[0]?.key).toBe(target.key);
    expect(latest[0]?.group).toBe('rare');
    expect(latest).toHaveLength(VISIBLE_PER_GROUP);
  });

  it('adds live counts without changing ranks or group membership', () => {
    const snapshot = buildFrequencySnapshot(makeRows(30));
    const target = member(snapshot, 'Species 025');
    expect(target).toMatchObject({ count: 6, rank: 25, group: 'rare' });

    const updated = applyLiveCountOffsets(snapshot, new Map([[target.key, 50]]));
    const after = member(updated, 'Species 025');

    expect(after).toMatchObject({ count: 56, rank: 25, group: 'rare' });
    expect(after.key).toBe(target.key);
    expect(updated.memberKeys).toBe(snapshot.memberKeys);
    expect(updated.casefoldIndex).toBe(snapshot.casefoldIndex);
    expect(applyLiveCountOffsets(snapshot, new Map())).toBe(snapshot);
  });

  it('resolves the same live key as the last-seen pipeline', () => {
    const membership = new Set(['Turdus merula']);
    const index = new Map([['turdus merula', 'Turdus merula']]);

    expect(resolveLiveSpeciesKey(membership, index, 'Turdus merula')).toBe('Turdus merula');
    expect(resolveLiveSpeciesKey(membership, index, 'turdus merula')).toBe('Turdus merula');
    expect(resolveLiveSpeciesKey(membership, index, 'Unknown bird')).toBeNull();
    expect(resolveLiveSpeciesKey(membership, index, '')).toBeNull();
  });

  it('lets an older live override stay harmless against a newer snapshot value', () => {
    const snapshot = buildFrequencySnapshot([
      makeRow({
        scientific_name: 'Turdus merula',
        count: 1,
        last_heard: '2026-02-01T00:00:00Z',
      }),
    ]);
    const item = member(snapshot, 'Turdus merula');
    const live = new Map([[item.key, Date.parse('2026-01-01T00:00:00Z')]]);

    expect(getEffectiveLastSeenMs(item, live)).toBe(Date.parse('2026-02-01T00:00:00Z'));
    expect(compareGroupMembers(item, item, live)).toBe(0);
  });
});

describe('speciesFrequency casefold lookup', () => {
  it('uses the exact match first', () => {
    const snapshot = buildFrequencySnapshot([
      makeRow({ scientific_name: 'Turdus merula', count: 1 }),
    ]);
    const membership = buildMembership(snapshot);
    const index = buildMembershipCasefoldIndex(membership);
    const live = recordLiveSighting(new Map(), membership, index, 'Turdus merula', 1000);

    expect(live.get('Turdus merula')).toBe(1000);
  });

  it('uses a unique casefold fallback', () => {
    const snapshot = buildFrequencySnapshot([
      makeRow({ scientific_name: 'Turdus merula', count: 1 }),
    ]);
    const membership = buildMembership(snapshot);
    const index = buildMembershipCasefoldIndex(membership);
    const resolved = lookupSnapshotMember(snapshot, 'turdus merula');
    const live = recordLiveSighting(new Map(), membership, index, 'turdus merula', 1000);

    expect(resolved?.key).toBe('Turdus merula');
    expect(live.get('Turdus merula')).toBe(1000);
  });

  it('ignores an ambiguous casefold fallback and a missing name', () => {
    const snapshot = buildFrequencySnapshot([
      makeRow({ scientific_name: 'Turdus merula', count: 1 }),
      makeRow({ scientific_name: 'Turdus Merula', count: 1 }),
    ]);
    const membership = buildMembership(snapshot);
    const index = buildMembershipCasefoldIndex(membership);

    expect(index.has('turdus merula')).toBe(false);
    expect(lookupSnapshotMember(snapshot, 'turdus merula')).toBeNull();
    expect(recordLiveSighting(new Map(), membership, index, 'turdus merula', 1000).size).toBe(0);

    expect(recordLiveSighting(new Map(), membership, index, 'Unknown bird', 1000).size).toBe(0);
    expect(recordLiveSighting(new Map(), membership, index, '', 1000).size).toBe(0);
  });

  it('keeps live overrides monotonic and ignores older or equal events', () => {
    const snapshot = buildFrequencySnapshot([
      makeRow({ scientific_name: 'Turdus merula', count: 1 }),
    ]);
    const membership = buildMembership(snapshot);
    const index = buildMembershipCasefoldIndex(membership);
    const first = recordLiveSighting(new Map(), membership, index, 'Turdus merula', 2000);
    const older = recordLiveSighting(first, membership, index, 'Turdus merula', 1000);
    const equal = recordLiveSighting(first, membership, index, 'Turdus merula', 2000);
    const newer = recordLiveSighting(first, membership, index, 'Turdus merula', 3000);

    expect(older).toBe(first);
    expect(equal).toBe(first);
    expect(newer.get('Turdus merula')).toBe(3000);
  });
});

describe('speciesFrequency rolling window', () => {
  it('returns 30 inclusive calendar days', () => {
    expect(getRollingWindowDates('2026-12-01')).toEqual({
      startDate: '2026-11-02',
      endDate: '2026-12-01',
    });
    expect(getRollingWindowDates('2024-03-01')).toEqual({
      startDate: '2024-02-01',
      endDate: '2024-03-01',
    });
  });
});

describe('speciesFrequency relative time', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');

  it.each([
    [0, 'justNow'],
    [9, 'justNow'],
    [10, 'seconds'],
    [59, 'seconds'],
    [60, 'minutes'],
    [3599, 'minutes'],
    [3600, 'hoursOnly'],
    [3660, 'hoursAndMinutes'],
    [86399, 'hoursAndMinutes'],
    [86400, 'daysOnly'],
    [90000, 'daysAndHours'],
  ])('maps an age of %i seconds to %s', (seconds, key) => {
    expect(formatCompactRelativeTime(now, now - seconds * 1000).key).toBe(
      `dashboard.speciesFrequency.relative.${key}`
    );
  });

  it('passes only the parameters the selected key contains', () => {
    expect(formatCompactRelativeTime(now, now - 3600 * 1000).params).toEqual({ hours: 1 });
    expect(formatCompactRelativeTime(now, now - 3660 * 1000).params).toEqual({
      hours: 1,
      minutes: 1,
    });
    expect(formatCompactRelativeTime(now, now - 86400 * 1000).params).toEqual({ days: 1 });
    expect(formatCompactRelativeTime(now, now - 90000 * 1000).params).toEqual({
      days: 1,
      hours: 1,
    });
  });

  it('clamps future values to just now and reports missing/invalid values as unknown', () => {
    expect(formatCompactRelativeTime(now, now + 5000).key).toBe(
      'dashboard.speciesFrequency.relative.justNow'
    );
    expect(formatCompactRelativeTime(now, null).key).toBe('dashboard.speciesFrequency.timeUnknown');
    expect(formatCompactRelativeTime(now, Number.NaN).key).toBe(
      'dashboard.speciesFrequency.timeUnknown'
    );
  });
});
