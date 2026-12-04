/**
 * Pure data and formatting helpers for the species-frequency dashboard element.
 *
 * The element shows the rolling 30-day species summary from
 * `/api/v2/analytics/species/summary` in three frequency groups. These helpers
 * are deliberately free of Svelte and DOM dependencies so they can be unit
 * tested in isolation.
 */

/** Number of visible entries per group. */
export const VISIBLE_PER_GROUP = 12;
/** Highest rank of the "very frequent" group. */
export const VERY_FREQUENT_MAX_RANK = 12;
/** Highest rank of the "rather rare" group. */
export const RATHER_RARE_MAX_RANK = 24;
/** First rank of the "rare" group. */
export const RARE_START_RANK = 25;
/** Length of the rolling window in calendar days, including today. */
export const WINDOW_DAYS = 30;
/** Regular snapshot refresh interval. */
export const REFRESH_INTERVAL_MS = 15 * 60 * 1000;

/** Milliseconds in one second. */
export const MILLISECONDS_PER_SECOND = 1000;
/** Seconds in one minute. */
export const SECONDS_PER_MINUTE = 60;
/** Seconds in one hour. */
export const SECONDS_PER_HOUR = 60 * SECONDS_PER_MINUTE;
/** Seconds in one day. */
export const SECONDS_PER_DAY = 24 * SECONDS_PER_HOUR;
/** Age below which the element shows "just now". */
export const JUST_NOW_MAX_SECONDS = 10;
/** Age below which the element shows whole seconds. */
export const SECONDS_MAX_SECONDS = SECONDS_PER_MINUTE;
/** Age below which the element shows whole minutes. */
export const MINUTES_MAX_SECONDS = SECONDS_PER_HOUR;
/** Age below which the element shows hours (and optionally minutes). */
export const HOURS_MAX_SECONDS = SECONDS_PER_DAY;
/** i18n namespace for the relative-time messages. */
export const RELATIVE_KEY_PREFIX = 'dashboard.speciesFrequency.relative';
/** i18n key for a missing or invalid timestamp. */
export const TIME_UNKNOWN_KEY = 'dashboard.speciesFrequency.timeUnknown';

export type FrequencyGroup = 'veryFrequent' | 'ratherRare' | 'rare';

/** A merged species row with its deterministic rank and group. */
export interface FrequencyMember {
  /** Normalized scientific name used as the stable identity. */
  key: string;
  /** Canonical display spelling from the API response. */
  scientificName: string;
  commonName: string;
  count: number;
  firstHeard?: string;
  lastHeard?: string;
  /** Parsed last-seen time; null when the API omitted or returned an invalid value. */
  lastHeardMs: number | null;
  thumbnailUrl?: string;
  /** Rank across all merged species, 1..N. */
  rank: number;
  group: FrequencyGroup;
}

/** Complete snapshot of all merged species, not capped at the visible count. */
export interface FrequencySnapshot {
  members: FrequencyMember[];
  memberKeys: Set<string>;
  /** Casefold -> all canonical keys sharing that casefold value. */
  casefoldIndex: Map<string, string[]>;
  generatedAt: number;
}

/** A row after duplicate merging but before ranking. */
export interface MergedSpeciesRow {
  key: string;
  scientificName: string;
  commonName: string;
  count: number;
  firstHeard?: string;
  lastHeard?: string;
  lastHeardMs: number | null;
  thumbnailUrl?: string;
}

/** The three column arrays shown by the card. */
export interface VisibleGroups {
  veryFrequent: FrequencyMember[];
  ratherRare: FrequencyMember[];
  rare: FrequencyMember[];
}

/** Result of `formatCompactRelativeTime`. */
export interface RelativeTime {
  key: string;
  params?: Record<string, string | number>;
}

/** Start and end date of the rolling window, inclusive. */
export interface RollingWindow {
  startDate: string;
  endDate: string;
}

/** Result of extracting the two fields used by the immediate SSE pipeline. */
export interface ExtractedSpeciesDetection {
  /** Normalized scientific name. */
  scientificName: string;
  timestampMs: number;
}

interface CommonNameCandidate {
  name: string;
  count: number;
  normalizedName: string;
}

interface ThumbnailCandidate {
  url: string;
  count: number;
  normalizedCommonName: string;
}

interface MergeAccumulator {
  key: string;
  scientificName: string;
  count: number;
  firstHeardMs: number | null;
  firstHeard?: string;
  lastHeardMs: number | null;
  lastHeard?: string;
  commonNames: CommonNameCandidate[];
  thumbnails: ThumbnailCandidate[];
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toStringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toCount(value: unknown): number {
  const parsed = toFiniteNumber(value);
  if (parsed === null || parsed <= 0) return 0;
  return Math.trunc(parsed);
}

/**
 * Normalizes a scientific name to the identity key used by merge, membership
 * and lookup: trim, then Unicode NFC. The original casing is preserved for
 * display and only changed by the separate casefold step.
 */
export function normalizeScientificName(name: unknown): string {
  if (typeof name !== 'string') return '';
  return name.trim().normalize('NFC');
}

/**
 * Casefold used only for the optional, collision-checked lookup fallback.
 * The project has no full Unicode casefold implementation; `toLowerCase()`
 * without locale-sensitive handling is the deliberate, deterministic rule.
 */
export function casefoldName(normalizedName: string): string {
  return normalizedName.toLowerCase();
}

/**
 * Parses a timestamp from the API or SSE payload. Returns null for anything
 * that is not a non-empty, parseable string.
 */
export function toEpochMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Extracts the only two fields needed by the immediate SSE pipeline. The raw
 * event may be any shape; missing/empty `scientificName` or a missing/invalid
 * `timestamp` yields null instead of throwing. There is no fallback to the
 * `date`/`time` fields.
 */
export function extractLatestSpeciesDetection(raw: unknown): ExtractedSpeciesDetection | null {
  if (!isRecord(raw)) return null;
  const scientificName = normalizeScientificName(raw.scientificName);
  if (scientificName === '') return null;
  const timestampMs = toEpochMs(raw.timestamp);
  if (timestampMs === null) return null;
  return { scientificName, timestampMs };
}

function chooseCommonName(candidates: CommonNameCandidate[]): string {
  const sorted = [...candidates].sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count;
    const aEmpty = a.name === '';
    const bEmpty = b.name === '';
    if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
    return compareStrings(a.normalizedName, b.normalizedName);
  });
  return sorted[0]?.name ?? '';
}

function chooseThumbnail(candidates: ThumbnailCandidate[]): string | undefined {
  const sorted = [...candidates].sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count;
    const commonCompare = compareStrings(a.normalizedCommonName, b.normalizedCommonName);
    if (commonCompare !== 0) return commonCompare;
    return compareStrings(a.url, b.url);
  });
  return sorted.find(candidate => candidate.url !== '')?.url;
}

function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function accumulateRow(
  accumulator: MergeAccumulator,
  row: Record<string, unknown>,
  scientificName: string
): void {
  const count = toCount(row.count);
  const firstHeard = toStringValue(row.first_heard).trim();
  const firstHeardMs = toEpochMs(firstHeard);
  const lastHeard = toStringValue(row.last_heard).trim();
  const lastHeardMs = toEpochMs(lastHeard);
  const commonName = toStringValue(row.common_name).trim();
  const thumbnailUrl = toStringValue(row.thumbnail_url).trim();

  accumulator.count += count;
  accumulator.scientificName = accumulator.scientificName || scientificName;

  if (
    firstHeardMs !== null &&
    (accumulator.firstHeardMs === null || firstHeardMs < accumulator.firstHeardMs)
  ) {
    accumulator.firstHeardMs = firstHeardMs;
    accumulator.firstHeard = firstHeard;
  }
  if (
    lastHeardMs !== null &&
    (accumulator.lastHeardMs === null || lastHeardMs > accumulator.lastHeardMs)
  ) {
    accumulator.lastHeardMs = lastHeardMs;
    accumulator.lastHeard = lastHeard;
  }

  accumulator.commonNames.push({
    name: commonName,
    count,
    normalizedName: normalizeScientificName(commonName),
  });
  accumulator.thumbnails.push({
    url: thumbnailUrl,
    count,
    normalizedCommonName: normalizeScientificName(commonName),
  });
}

function finishAccumulator(accumulator: MergeAccumulator): MergedSpeciesRow {
  return {
    key: accumulator.key,
    scientificName: accumulator.scientificName,
    commonName: chooseCommonName(accumulator.commonNames),
    count: accumulator.count,
    firstHeard: accumulator.firstHeard,
    lastHeard: accumulator.lastHeard,
    lastHeardMs: accumulator.lastHeardMs,
    thumbnailUrl: chooseThumbnail(accumulator.thumbnails),
  };
}

/**
 * Merges API rows that share the same normalized scientific name. Counts are
 * summed, first/last seen are the min/max valid timestamps, and the common
 * name and thumbnail are selected deterministically. The input order never
 * affects the result.
 */
export function mergeSpeciesRows(rows: unknown[]): MergedSpeciesRow[] {
  const accumulators = new Map<string, MergeAccumulator>();

  for (const rawRow of rows) {
    if (!isRecord(rawRow)) continue;
    const scientificName = toStringValue(rawRow.scientific_name).trim();
    const key = normalizeScientificName(scientificName);
    if (key === '') continue;

    let accumulator = accumulators.get(key);
    if (!accumulator) {
      accumulator = {
        key,
        scientificName,
        count: 0,
        firstHeardMs: null,
        lastHeardMs: null,
        commonNames: [],
        thumbnails: [],
      };
      accumulators.set(key, accumulator);
    }
    accumulateRow(accumulator, rawRow, scientificName);
  }

  return Array.from(accumulators.values(), finishAccumulator);
}

function groupForRank(rank: number): FrequencyGroup {
  if (rank <= VERY_FREQUENT_MAX_RANK) return 'veryFrequent';
  if (rank <= RATHER_RARE_MAX_RANK) return 'ratherRare';
  return 'rare';
}

function compareRank(a: MergedSpeciesRow, b: MergedSpeciesRow): number {
  if (a.count !== b.count) return b.count - a.count;

  const aValid = a.lastHeardMs !== null;
  const bValid = b.lastHeardMs !== null;
  if (aValid !== bValid) return aValid ? -1 : 1;
  if (aValid && bValid && a.lastHeardMs !== b.lastHeardMs) {
    return (b.lastHeardMs as number) - (a.lastHeardMs as number);
  }
  return compareStrings(a.key, b.key);
}

/**
 * Sorts merged rows by `count DESC`, valid `last_heard DESC`, normalized
 * `scientific_name ASC`, then assigns ranks and groups. Ranks cover all rows;
 * there is no cap on the snapshot.
 */
export function rankSpecies(rows: MergedSpeciesRow[]): FrequencyMember[] {
  const sorted = [...rows].sort(compareRank);
  return sorted.map((row, index) => {
    const rank = index + 1;
    return { ...row, rank, group: groupForRank(rank) };
  });
}

/**
 * Builds the complete snapshot from raw API rows. The result is never capped;
 * the visible selection happens later in `selectVisibleGroups`.
 */
export function buildFrequencySnapshot(rows: unknown[]): FrequencySnapshot {
  const members = rankSpecies(mergeSpeciesRows(rows));
  const memberKeys = new Set(members.map(member => member.key));
  const casefoldIndex = new Map<string, string[]>();

  for (const member of members) {
    const folded = casefoldName(member.key);
    const existing = casefoldIndex.get(folded);
    if (existing) {
      existing.push(member.key);
    } else {
      casefoldIndex.set(folded, [member.key]);
    }
  }

  return { members, memberKeys, casefoldIndex, generatedAt: Date.now() };
}

/** Membership keys reported to DashboardPage: all species, not only visible ones. */
export function buildMembership(snapshot: FrequencySnapshot): ReadonlySet<string> {
  return new Set(snapshot.memberKeys);
}

/**
 * Builds the parent-side casefold lookup for the SSE hook. Only casefold
 * values with exactly one member are included; ambiguous values are omitted
 * so the hook can never update the wrong species.
 */
export function buildMembershipCasefoldIndex(
  membership: ReadonlySet<string>
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const key of membership) {
    const folded = casefoldName(key);
    counts.set(folded, (counts.get(folded) ?? 0) + 1);
  }

  const index = new Map<string, string>();
  for (const key of membership) {
    const folded = casefoldName(key);
    if (counts.get(folded) === 1) index.set(folded, key);
  }
  return index;
}

/** Exact, then unique case-insensitive lookup inside the component snapshot. */
export function lookupSnapshotMember(
  snapshot: FrequencySnapshot,
  scientificName: unknown
): FrequencyMember | null {
  const normalized = normalizeScientificName(scientificName);
  if (normalized === '') return null;

  const exact = snapshot.members.find(member => member.key === normalized);
  if (exact) return exact;

  const candidates = snapshot.casefoldIndex.get(casefoldName(normalized));
  if (candidates?.length !== 1) return null;
  const candidateKey = candidates[0];
  return snapshot.members.find(member => member.key === candidateKey) ?? null;
}

/**
 * Resolves an SSE scientific name to the canonical snapshot key using the same
 * exact-then-unique-casefold rule as the live last-seen pipeline. Returns null
 * when the species is not part of the current snapshot.
 */
export function resolveLiveSpeciesKey(
  membership: ReadonlySet<string>,
  membershipCasefoldIndex: ReadonlyMap<string, string>,
  scientificName: unknown
): string | null {
  const normalized = normalizeScientificName(scientificName);
  if (normalized === '') return null;
  if (membership.has(normalized)) return normalized;
  return membershipCasefoldIndex.get(casefoldName(normalized)) ?? null;
}

/**
 * Adds live detection counts to matching snapshot members without changing
 * their ranks or groups. Group membership stays snapshot-owned until the next
 * full refresh; only the displayed count and the within-group ordering (driven
 * by the live last-seen map) change in the meantime.
 */
export function applyLiveCountOffsets(
  snapshot: FrequencySnapshot,
  liveCounts: ReadonlyMap<string, number>
): FrequencySnapshot {
  if (liveCounts.size === 0) return snapshot;

  const members = snapshot.members.map(member => {
    const offset = liveCounts.get(member.key);
    if (offset === undefined || !Number.isFinite(offset) || offset <= 0) return member;
    return { ...member, count: member.count + Math.trunc(offset) };
  });

  return members.some((member, index) => member !== snapshot.members.at(index))
    ? { ...snapshot, members }
    : snapshot;
}

/** Maximum of the valid snapshot and live timestamps; null when both are missing. */
export function getEffectiveLastSeenMs(
  member: FrequencyMember,
  liveLastSeen: ReadonlyMap<string, number>
): number | null {
  const snapshotMs = member.lastHeardMs;
  const liveValue = liveLastSeen.get(member.key);
  const liveMs = liveValue !== undefined && Number.isFinite(liveValue) ? liveValue : null;

  if (snapshotMs === null) return liveMs;
  if (liveMs === null) return snapshotMs;
  return Math.max(snapshotMs, liveMs);
}

/** Display comparator: valid last seen first, then newest, then key ASC. */
export function compareGroupMembers(
  a: FrequencyMember,
  b: FrequencyMember,
  liveLastSeen: ReadonlyMap<string, number>
): number {
  const aMs = getEffectiveLastSeenMs(a, liveLastSeen);
  const bMs = getEffectiveLastSeenMs(b, liveLastSeen);

  if (aMs === null && bMs !== null) return 1;
  if (aMs !== null && bMs === null) return -1;
  if (aMs !== null && bMs !== null && aMs !== bMs) return bMs - aMs;
  return compareStrings(a.key, b.key);
}

/**
 * Sorts every group by effective last seen and slices each group to the visible
 * count (default twelve). The rare group is complete before this slice, so its
 * most recently detected species survive.
 */
export function selectVisibleGroups(
  snapshot: FrequencySnapshot,
  liveLastSeen: ReadonlyMap<string, number>,
  limit: number = VISIBLE_PER_GROUP
): VisibleGroups {
  const visibleCount = Math.max(0, Math.trunc(limit));
  const groups: VisibleGroups = { veryFrequent: [], ratherRare: [], rare: [] };

  for (const member of snapshot.members) {
    groups[member.group].push(member);
  }

  for (const members of [groups.veryFrequent, groups.ratherRare, groups.rare]) {
    members.sort((a, b) => compareGroupMembers(a, b, liveLastSeen));
  }

  groups.veryFrequent = groups.veryFrequent.slice(0, visibleCount);
  groups.ratherRare = groups.ratherRare.slice(0, visibleCount);
  groups.rare = groups.rare.slice(0, visibleCount);
  return groups;
}

/**
 * Selects the newest species across every frequency group for the half-width
 * layout. Sorting uses the same effective last-seen comparator as the group
 * columns, so snapshot timestamps and live overrides behave identically. Each
 * member keeps its snapshot group.
 */
export function selectLatestSpecies(
  snapshot: FrequencySnapshot,
  liveLastSeen: ReadonlyMap<string, number>,
  limit: number = VISIBLE_PER_GROUP
): FrequencyMember[] {
  return [...snapshot.members]
    .sort((a, b) => compareGroupMembers(a, b, liveLastSeen))
    .slice(0, Math.max(0, Math.trunc(limit)));
}

/** Result of applying a new snapshot membership. */
export interface MembershipUpdate {
  membership: ReadonlySet<string>;
  casefoldIndex: ReadonlyMap<string, string>;
  liveLastSeen: ReadonlyMap<string, number>;
}

/**
 * Applies a membership reported by the card: stores it, rebuilds the unique
 * casefold index and removes live overrides for species that are no longer
 * members. Overrides for remaining species are kept; the card's maximum
 * comparison makes an older override harmless.
 */
export function applyMembershipChange(
  nextMembership: ReadonlySet<string>,
  liveLastSeen: ReadonlyMap<string, number>
): MembershipUpdate {
  const membership = new Set(nextMembership);
  const casefoldIndex = buildMembershipCasefoldIndex(membership);

  const pruned = new Map(liveLastSeen);
  let changed = false;
  for (const key of liveLastSeen.keys()) {
    if (!membership.has(key)) {
      pruned.delete(key);
      changed = true;
    }
  }

  return {
    membership,
    casefoldIndex,
    liveLastSeen: changed ? pruned : liveLastSeen,
  };
}

/**
 * Immediate SSE pipeline used before the strict detection guard. Returns the
 * unchanged map when the event has no usable scientificName/timestamp, is not
 * a current member, or is not newer than the previous live override.
 */
export function applyLiveSpeciesDetection(
  raw: unknown,
  membership: ReadonlySet<string>,
  membershipCasefoldIndex: ReadonlyMap<string, string>,
  liveLastSeen: ReadonlyMap<string, number>
): ReadonlyMap<string, number> {
  const extracted = extractLatestSpeciesDetection(raw);
  if (!extracted) return liveLastSeen;
  return recordLiveSighting(
    liveLastSeen,
    membership,
    membershipCasefoldIndex,
    extracted.scientificName,
    extracted.timestampMs
  );
}

/**
 * Applies one live sighting to the override map. The name must be in the
 * membership (exact or unique casefold). Live overrides are monotonic against
 * the previous live override only: the parent does not know the snapshot
 * timestamp and never compares against it. The card's effective display value
 * is the maximum of the snapshot timestamp and the live override, so an older
 * live value can never override a newer snapshot value.
 */
export function recordLiveSighting(
  liveLastSeen: ReadonlyMap<string, number>,
  membership: ReadonlySet<string>,
  membershipCasefoldIndex: ReadonlyMap<string, string>,
  scientificName: unknown,
  timestampMs: number
): ReadonlyMap<string, number> {
  if (!Number.isFinite(timestampMs)) return liveLastSeen;

  const key = resolveLiveSpeciesKey(membership, membershipCasefoldIndex, scientificName);
  if (!key) return liveLastSeen;

  const existing = liveLastSeen.get(key);
  if (existing !== undefined && timestampMs <= existing) return liveLastSeen;

  const next = new Map(liveLastSeen);
  next.set(key, timestampMs);
  return next;
}

function formatIsoDatePart(value: number): string {
  return String(value).padStart(2, '0');
}

function formatIsoDate(date: Date): string {
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${formatIsoDatePart(
    date.getUTCMonth() + 1
  )}-${formatIsoDatePart(date.getUTCDate())}`;
}

/**
 * Returns the inclusive rolling window. Date arithmetic uses UTC calendar
 * components so daylight-saving transitions cannot shift the day count.
 */
export function getRollingWindowDates(today: string, days: number = WINDOW_DAYS): RollingWindow {
  const match = ISO_DATE_PATTERN.exec(today);
  if (!match) return { startDate: today, endDate: today };

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const end = new Date(Date.UTC(year, month - 1, day));
  if (!Number.isFinite(end.getTime())) return { startDate: today, endDate: today };

  const windowDays = Math.max(1, Math.trunc(days));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - (windowDays - 1));
  return { startDate: formatIsoDate(start), endDate: formatIsoDate(end) };
}

/**
 * Compact relative-time formatting for the card. Returns a message key and
 * the parameters that key actually contains; optional placeholders are never
 * emitted, so no unresolved `{...}` can reach the UI.
 */
export function formatCompactRelativeTime(
  nowMs: number,
  lastSeenMs: number | null | undefined
): RelativeTime {
  if (lastSeenMs === null || lastSeenMs === undefined || !Number.isFinite(lastSeenMs)) {
    return { key: TIME_UNKNOWN_KEY };
  }

  const diffSeconds = Math.max(0, Math.floor((nowMs - lastSeenMs) / MILLISECONDS_PER_SECOND));

  if (diffSeconds < JUST_NOW_MAX_SECONDS) {
    return { key: `${RELATIVE_KEY_PREFIX}.justNow` };
  }
  if (diffSeconds < SECONDS_MAX_SECONDS) {
    return {
      key: `${RELATIVE_KEY_PREFIX}.seconds`,
      params: { value: diffSeconds },
    };
  }
  if (diffSeconds < MINUTES_MAX_SECONDS) {
    return {
      key: `${RELATIVE_KEY_PREFIX}.minutes`,
      params: { value: Math.floor(diffSeconds / SECONDS_PER_MINUTE) },
    };
  }
  if (diffSeconds < HOURS_MAX_SECONDS) {
    const hours = Math.floor(diffSeconds / SECONDS_PER_HOUR);
    const minutes = Math.floor((diffSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
    if (minutes > 0) {
      return {
        key: `${RELATIVE_KEY_PREFIX}.hoursAndMinutes`,
        params: { hours, minutes },
      };
    }
    return { key: `${RELATIVE_KEY_PREFIX}.hoursOnly`, params: { hours } };
  }

  const days = Math.floor(diffSeconds / SECONDS_PER_DAY);
  const hours = Math.floor((diffSeconds % SECONDS_PER_DAY) / SECONDS_PER_HOUR);
  if (hours > 0) {
    return {
      key: `${RELATIVE_KEY_PREFIX}.daysAndHours`,
      params: { days, hours },
    };
  }
  return { key: `${RELATIVE_KEY_PREFIX}.daysOnly`, params: { days } };
}
