<!--
SpeciesFrequencyCard.svelte - Species frequency over the rolling 30-day window

Shows three equal-width columns (very frequent, rather rare, rare). The rare
column contains the configured number of species (twelve by default) with the
newest effective last-seen time from the complete rare group; the snapshot
itself is never capped. On the half-width dashboard the card instead shows the
configured number of newest species across all groups as one list, each with its
group label.

Data source: /api/v2/analytics/species/summary with an explicit inclusive
30-day window and no limit or extra filters. The component owns the snapshot
and reports its complete species membership to DashboardPage, which uses it
for the immediate SSE live-last-seen pipeline.

Props:
- serverTodayDate: server/browser "today" used for the window and refresh
- liveLastSeen: live overrides from the existing dashboard SSE connection
- liveCounts?: live count increments for species already in the snapshot
- refreshToken?: bumps when an SSE detection names a species outside the snapshot
- showThumbnails?: whether to render species thumbnails
- layoutWidth?: 'full' (three columns) or 'half' (one newest-first list)
- visibleCount?: species shown per group in full width and overall in half width
- onSnapshotMembershipChange: required; reports all snapshot species keys
-->
<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { flip, type AnimationConfig } from 'svelte/animate';
  import { quintOut } from 'svelte/easing';
  import Card from '$lib/desktop/components/ui/Card.svelte';
  import EmptyState from '$lib/desktop/components/ui/EmptyState.svelte';
  import ErrorAlert from '$lib/desktop/components/ui/ErrorAlert.svelte';
  import Skeleton from '$lib/desktop/components/ui/Skeleton.svelte';
  import SkeletonStatus from '$lib/desktop/components/ui/SkeletonStatus.svelte';
  import BirdThumbnailPopup from './BirdThumbnailPopup.svelte';
  import { t } from '$lib/i18n';
  import { buildSpeciesDetectionUrl } from '$lib/utils/detectionUrls';
  import { buildAppUrl } from '$lib/utils/urlHelpers';
  import { localizeSpeciesName } from '$lib/utils/speciesDisplay';
  import { loggers } from '$lib/utils/logger';
  import {
    DEFAULT_SPECIES_FREQUENCY_VISIBLE_COUNT,
    SPECIES_FREQUENCY_VISIBLE_COUNTS,
  } from '$lib/stores/settings';
  import {
    REFRESH_INTERVAL_MS,
    VISIBLE_PER_GROUP,
    applyLiveCountOffsets,
    buildFrequencySnapshot,
    buildMembership,
    formatCompactRelativeTime,
    getEffectiveLastSeenMs,
    getRollingWindowDates,
    selectLatestSpecies,
    selectVisibleGroups,
    type FrequencyGroup,
    type FrequencyMember,
    type FrequencySnapshot,
    type VisibleGroups,
  } from '$lib/desktop/features/dashboard/utils/speciesFrequency';

  const logger = loggers.ui;

  type LoadReason = 'initial' | 'interval' | 'date' | 'visibility' | 'retry' | 'live';

  // Live-detection tint steps, from freshest (0) to the last highlighted step (4).
  type LiveTier = 0 | 1 | 2 | 3 | 4;

  interface Props {
    serverTodayDate: string;
    liveLastSeen: ReadonlyMap<string, number>;
    liveCounts?: ReadonlyMap<string, number>;
    refreshToken?: number;
    showThumbnails?: boolean;
    layoutWidth?: 'full' | 'half';
    visibleCount?: number;
    onSnapshotMembershipChange: (_membership: ReadonlySet<string>) => void;
  }

  let {
    serverTodayDate,
    liveLastSeen,
    liveCounts = new Map<string, number>(),
    refreshToken = 0,
    showThumbnails = true,
    layoutWidth = 'full',
    visibleCount = VISIBLE_PER_GROUP,
    onSnapshotMembershipChange,
  }: Props = $props();

  // Backend configs may carry 0 (the stored "use the default") or a value from
  // an older file; only the selectable counts are ever rendered.
  const resolvedVisibleCount: number = $derived(
    SPECIES_FREQUENCY_VISIBLE_COUNTS.some(count => count === visibleCount)
      ? visibleCount
      : DEFAULT_SPECIES_FREQUENCY_VISIBLE_COUNT
  );

  const RELATIVE_TICK_MS = 1000;
  const WINDOW_DAYS = 30;
  // First-pass duration for the reorder movement; tuned to stay quick while
  // still making the new position readable.
  const FLIP_DURATION_MS = 1000;
  // Age thresholds for the live-detection tint, in milliseconds. The tint runs
  // from its most intense tone at detection time through progressively calmer
  // steps until the card returns to its resting surface at 120 s. The heatmap
  // ramps run in opposite directions, so that is dark -> light in the light
  // theme and light -> dark in the dark theme. Every tier is derived from the
  // live last-seen timestamp, so a re-detection restarts the whole staircase
  // from the freshest tone.
  const LIVE_TIER_1_MS = 10_000;
  const LIVE_TIER_2_MS = 30_000;
  const LIVE_TIER_3_MS = 60_000;
  const LIVE_TIER_4_MS = 90_000;
  const LIVE_TIER_RESET_MS = 120_000;
  // First tier whose light-theme surface needs dark text instead of white
  // text; the dark theme swaps these colours in CSS with its reversed ramp.
  const LIVE_DARK_TEXT_TIER = 3;

  type FlipFromTo = Parameters<typeof flip>[1];

  // Moves a card from its old slot to its new one when the sort order changes.
  // An unchanged slot returns no duration, so idle updates schedule no
  // animation at all.
  function flipCard(node: HTMLElement, { from, to }: FlipFromTo): AnimationConfig {
    if (from.top === to.top && from.left === to.left) return { duration: 0 };
    return flip(node, { from, to }, { duration: FLIP_DURATION_MS, easing: quintOut });
  }

  let snapshot = $state<FrequencySnapshot | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let nowMs = $state(Date.now());

  let fetchController: AbortController | null = null;
  let inFlight = false;
  let destroyed = false;
  let lastSuccessfulAt: number | null = null;
  let lastSuccessfulDate: string | null = null;
  let lastServerTodayDate: string | undefined;
  // Seeded from the mount value so a token change that arrives before the
  // effect's first run still counts as a change.
  let lastRefreshToken = untrack(() => refreshToken);
  let liveRefreshInFlight = false;
  let liveRefreshPending = false;

  const groups: VisibleGroups | null = $derived(
    snapshot
      ? selectVisibleGroups(
          applyLiveCountOffsets(snapshot, liveCounts),
          liveLastSeen,
          resolvedVisibleCount
        )
      : null
  );
  // Half-width layout: the newest species across every group, newest first.
  const latestMembers: FrequencyMember[] = $derived(
    snapshot && layoutWidth === 'half'
      ? selectLatestSpecies(
          applyLiveCountOffsets(snapshot, liveCounts),
          liveLastSeen,
          resolvedVisibleCount
        )
      : []
  );
  const isEmpty = $derived(snapshot !== null && snapshot.members.length === 0);
  const isInitialLoading = $derived(loading && snapshot === null);

  const columns = $derived(
    groups
      ? [
          { group: 'veryFrequent' as const, members: groups.veryFrequent },
          { group: 'ratherRare' as const, members: groups.ratherRare },
          { group: 'rare' as const, members: groups.rare },
        ]
      : []
  );

  function getLiveAge(key: string): number | null {
    const liveMs = liveLastSeen.get(key);
    if (liveMs === undefined || !Number.isFinite(liveMs)) return null;
    return nowMs - liveMs;
  }

  // Maps the age of a live detection onto its tint step. Null means the card is
  // at rest: no live timestamp, or the 120 s window has elapsed. A negative age
  // (server clock slightly ahead) counts as freshly detected.
  function liveTierFor(ageMs: number | null): LiveTier | null {
    if (ageMs === null || !Number.isFinite(ageMs)) return null;
    if (ageMs < LIVE_TIER_1_MS) return 0;
    if (ageMs < LIVE_TIER_2_MS) return 1;
    if (ageMs < LIVE_TIER_3_MS) return 2;
    if (ageMs < LIVE_TIER_4_MS) return 3;
    if (ageMs < LIVE_TIER_RESET_MS) return 4;
    return null;
  }

  // Resting cards keep the shared grey surface with no border. A live tier
  // replaces the surface with its palette tone and pairs it with the matching
  // text colour; the class transition makes each step fade in softly.
  function memberCardClass(tier: LiveTier | null, group?: FrequencyGroup): string {
    const base =
      'relative flex min-w-0 items-center gap-2 rounded-lg p-1.5 transition-colors duration-1000 ease-out motion-reduce:transition-none';
    // Half-width rows carry their group so the scoped palette overrides below
    // can recolour the shared tier classes. The full-width columns pass no
    // group and keep the mirrored blue palette untouched.
    const groupClass = group === undefined ? '' : ` species-live-group-${group}`;
    if (tier === null) return `${base}${groupClass} bg-[var(--color-base-200)]`;
    const textClass =
      tier >= LIVE_DARK_TEXT_TIER ? 'species-live-text-dark' : 'species-live-text-light';
    return `${base} species-live-tier-${tier}${groupClass} ${textClass}`;
  }

  function isStale(controller: AbortController): boolean {
    return destroyed || controller.signal.aborted || fetchController !== controller;
  }

  function isAbortError(cause: unknown): boolean {
    return (
      typeof cause === 'object' &&
      cause !== null &&
      'name' in cause &&
      (cause as { name?: unknown }).name === 'AbortError'
    );
  }

  async function loadSnapshot(reason: LoadReason): Promise<void> {
    if (destroyed) return;

    const supersedes = reason === 'date' || reason === 'retry' || reason === 'live';
    if (inFlight && !supersedes) return;
    if (inFlight) fetchController?.abort();

    const controller = new AbortController();
    fetchController = controller;
    inFlight = true;
    // Keep a previous error visible while a fetch is in flight (including a
    // retry, so the ErrorAlert's busy "Retrying" label stays mounted). Only a
    // successful snapshot clears it below; a new failure replaces it.
    if (snapshot === null && reason !== 'retry') loading = true;

    try {
      const { startDate, endDate } = getRollingWindowDates(serverTodayDate, WINDOW_DAYS);
      const query = new URLSearchParams({
        start_date: startDate,
        end_date: endDate,
      });
      const response = await fetch(
        buildAppUrl(`/api/v2/analytics/species/summary?${query.toString()}`),
        { signal: controller.signal }
      );
      if (isStale(controller)) return;
      if (!response.ok) {
        throw new Error(`Species summary request failed (${response.status})`);
      }

      const payload: unknown = await response.json();
      if (isStale(controller)) return;
      if (!Array.isArray(payload)) {
        throw new Error('Species summary response was not an array');
      }
      const nextSnapshot = buildFrequencySnapshot(payload);
      if (isStale(controller)) return;

      snapshot = nextSnapshot;
      lastSuccessfulAt = Date.now();
      lastSuccessfulDate = serverTodayDate;
      error = null;
      loading = false;
      onSnapshotMembershipChange(buildMembership(nextSnapshot));
    } catch (cause) {
      if (isStale(controller) || isAbortError(cause)) return;
      logger.warn('Failed to load species frequency snapshot', cause);
      error = t('dashboard.speciesFrequency.error.message');
      if (snapshot === null) loading = false;
    } finally {
      if (fetchController === controller) {
        inFlight = false;
        fetchController = null;
      }
    }
  }

  function retry(): Promise<void> {
    return loadSnapshot('retry');
  }

  // Collapses a burst of live refreshes into one running request. Token
  // changes that arrive while it runs mark another pass instead of aborting
  // the request in flight; one more refresh follows when it settles.
  function requestLiveRefresh(): void {
    if (destroyed) return;
    liveRefreshPending = true;
    void drainLiveRefreshes();
  }

  async function drainLiveRefreshes(): Promise<void> {
    if (liveRefreshInFlight || destroyed) return;
    liveRefreshInFlight = true;
    try {
      while (liveRefreshPending && !destroyed) {
        liveRefreshPending = false;
        await loadSnapshot('live');
      }
    } finally {
      liveRefreshInFlight = false;
    }
  }

  function handleVisibilityChange(): void {
    if (destroyed || document.visibilityState !== 'visible') return;
    const overdueSince =
      lastSuccessfulAt === null || Date.now() - lastSuccessfulAt >= REFRESH_INTERVAL_MS;
    const dateChanged = lastSuccessfulDate !== serverTodayDate;
    if (overdueSince || dateChanged) void loadSnapshot('visibility');
  }

  function groupTitleKey(group: FrequencyGroup): string {
    switch (group) {
      case 'veryFrequent':
        return 'dashboard.speciesFrequency.groups.veryFrequent';
      case 'ratherRare':
        return 'dashboard.speciesFrequency.groups.ratherRare';
      case 'rare':
        return 'dashboard.speciesFrequency.groups.rare';
    }
  }

  function displayName(member: FrequencyMember): string {
    return localizeSpeciesName(member.scientificName, member.commonName) || member.scientificName;
  }

  function thumbnailUrl(member: FrequencyMember): string {
    return member.thumbnailUrl
      ? buildAppUrl(member.thumbnailUrl)
      : buildAppUrl(
          `/api/v2/media/species-image?name=${encodeURIComponent(member.scientificName)}`
        );
  }

  // Same detection-list target as the daily-activity species rows: the species
  // filter for today's date.
  function detectionUrl(member: FrequencyMember): string {
    return buildSpeciesDetectionUrl(member.scientificName, serverTodayDate);
  }

  function relativeTime(member: FrequencyMember): string {
    const effectiveMs = getEffectiveLastSeenMs(member, liveLastSeen);
    const relative = formatCompactRelativeTime(nowMs, effectiveMs);
    return t(relative.key, relative.params);
  }

  function effectiveDateTime(member: FrequencyMember): string | undefined {
    const effectiveMs = getEffectiveLastSeenMs(member, liveLastSeen);
    if (effectiveMs === null) return undefined;
    if (member.lastHeardMs !== null && effectiveMs === member.lastHeardMs) {
      return member.lastHeard;
    }
    // Machine-readable attribute, not a displayed date: an absolute ISO
    // timestamp is the correct value for <time datetime>.
    return new Date(effectiveMs).toISOString();
  }

  $effect(() => {
    const id = setInterval(() => {
      nowMs = Date.now();
    }, RELATIVE_TICK_MS);
    return () => clearInterval(id);
  });

  $effect(() => {
    const currentDate = serverTodayDate;
    if (lastServerTodayDate !== undefined && currentDate !== lastServerTodayDate) {
      void loadSnapshot('date');
    }
    lastServerTodayDate = currentDate;
  });

  $effect(() => {
    const nextToken = refreshToken;
    if (nextToken !== lastRefreshToken) {
      lastRefreshToken = nextToken;
      // Keep this effect dependent on the token alone; loadSnapshot reads
      // other reactive values synchronously.
      untrack(() => requestLiveRefresh());
    }
  });

  onMount(() => {
    void loadSnapshot('initial');
    const refreshTimer = setInterval(() => {
      void loadSnapshot('interval');
    }, REFRESH_INTERVAL_MS);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      destroyed = true;
      fetchController?.abort();
      fetchController = null;
      clearInterval(refreshTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      // Parent cleanup contract: reset the membership this card reported. The
      // handler only assigns page-local state, so a simultaneous page teardown
      // makes this a no-op instead of a stale-state leak.
      onSnapshotMembershipChange(new Set());
    };
  });
</script>

{#snippet cardHeader()}
  <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
    <h3 class="min-w-0 font-semibold">{t('dashboard.speciesFrequency.title')}</h3>
    {#if isInitialLoading}
      <SkeletonStatus
        label={t('dashboard.speciesFrequency.loading')}
        className="shrink-0 text-xs"
      />
    {:else}
      <p class="min-w-0 text-right text-sm text-[var(--color-base-content)]/60">
        {t('dashboard.speciesFrequency.subtitle')}
      </p>
    {/if}
  </div>
{/snippet}

{#snippet memberRow(member: FrequencyMember, showGroup: boolean)}
  {#if showThumbnails}
    <BirdThumbnailPopup
      thumbnailUrl={thumbnailUrl(member)}
      commonName={member.commonName}
      scientificName={member.scientificName}
      detectionUrl={detectionUrl(member)}
      className="shrink-0"
    />
  {/if}
  <div class="min-w-0 flex-1">
    <div class="flex min-w-0 items-center justify-between gap-1.5">
      <span
        class="min-w-0 truncate text-base font-medium leading-tight"
        title={member.scientificName}
      >
        {displayName(member)}
      </span>
      <time
        class="species-live-time shrink-0 text-right text-xs"
        datetime={effectiveDateTime(member)}
      >
        {relativeTime(member)}
      </time>
    </div>
    {#if showGroup}
      <span class="mt-0.5 block truncate text-xs" data-frequency-group={member.group}>
        {t(groupTitleKey(member.group))}
      </span>
    {/if}
  </div>
{/snippet}

<Card padding={false} header={cardHeader}>
  {#if isInitialLoading}
    {#if layoutWidth === 'half'}
      <div class="space-y-2 px-6 pb-4" aria-busy="true">
        {#each Array.from({ length: resolvedVisibleCount }) as _, index (index)}
          <Skeleton className="h-10 w-full rounded-md" />
        {/each}
      </div>
    {:else}
      <div class="grid grid-cols-3 gap-x-6 gap-y-3 px-6 pb-4" aria-busy="true">
        {#each ['veryFrequent', 'ratherRare', 'rare'] as group (group)}
          <section class="min-w-0 space-y-2">
            <Skeleton className="h-4 w-24" />
            {#each Array.from({ length: resolvedVisibleCount }) as _, index (index)}
              <Skeleton className="h-10 w-full rounded-md" />
            {/each}
          </section>
        {/each}
      </div>
    {/if}
  {:else if error && snapshot === null}
    <div class="px-6 pb-4">
      <ErrorAlert
        title={t('dashboard.speciesFrequency.error.title')}
        message={error}
        onRetry={retry}
      />
    </div>
  {:else if isEmpty}
    <div class="space-y-3 px-6 pb-4">
      {#if error}
        <ErrorAlert
          title={t('dashboard.speciesFrequency.error.title')}
          message={error}
          onRetry={retry}
        />
      {/if}
      <EmptyState
        title={t('dashboard.speciesFrequency.empty.title')}
        description={t('dashboard.speciesFrequency.empty.description')}
      />
    </div>
  {:else if groups}
    <div class="space-y-3 px-6 pb-4">
      {#if error}
        <ErrorAlert
          title={t('dashboard.speciesFrequency.error.title')}
          message={error}
          onRetry={retry}
        />
      {/if}

      {#if layoutWidth === 'half'}
        <ul class="species-frequency-live species-frequency-half space-y-1.5">
          {#each latestMembers as member, index (member.key)}
            {@const liveTier = liveTierFor(getLiveAge(member.key))}
            <li
              class={memberCardClass(liveTier, member.group)}
              data-live-tier={liveTier}
              style:z-index={latestMembers.length - index}
              animate:flipCard
            >
              {@render memberRow(member, true)}
            </li>
          {/each}
        </ul>
      {:else}
        <div class="species-frequency-live grid grid-cols-3 gap-x-6 gap-y-3">
          {#each columns as column (column.group)}
            <section class="min-w-0" aria-labelledby={`species-frequency-${column.group}`}>
              <h4
                id={`species-frequency-${column.group}`}
                class="mb-2 truncate text-sm font-semibold"
              >
                {t(groupTitleKey(column.group))}
              </h4>
              <ul class="space-y-1.5">
                {#each column.members as member, index (member.key)}
                  {@const liveTier = liveTierFor(getLiveAge(member.key))}
                  <li
                    class={memberCardClass(liveTier)}
                    data-live-tier={liveTier}
                    style:z-index={column.members.length - index}
                    animate:flipCard
                  >
                    {@render memberRow(member, false)}
                  </li>
                {/each}
              </ul>
            </section>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</Card>

<style>
  /* Live-detection tint tiers. The palette mirrors DailySummaryCard's
     daily-activity heatmap (--heatmap-color-*). That component scopes its
     variables to its own card, so the same values are mirrored here under the
     same names; SpeciesFrequencyCard.test.ts asserts both stay in sync. A fresh
     detection starts at the strongest step and calms in stages until the card
     returns to its resting surface at 120 s.

     The same five heatmap steps are used in both themes, but the ramps run in
     opposite directions: light theme's high steps are dark, dark theme's high
     steps are light. A fresh detection therefore reads dark -> light by day and
     light -> dark at night. */
  .species-frequency-live {
    --heatmap-color-2: #ccebf6;
    --heatmap-color-3: #99d7ed;
    --heatmap-color-7: #0077be;
    --heatmap-color-8: #005595;
    --heatmap-color-9: #036;
  }

  :global([data-theme='dark']) .species-frequency-live {
    --heatmap-color-2: #0e7490;
    --heatmap-color-3: #0891b2;
    --heatmap-color-7: #60a5fa;
    --heatmap-color-8: #93c5fd;
    --heatmap-color-9: #bfdbfe;
  }

  /* Half-width group palettes. Each row keeps the shared tier classes and text
     colours above; only the resolved --heatmap-color-* steps change with the
     row's frequency group. Scoped to .species-frequency-half, so the
     full-width three-column view keeps the blue palette unchanged. The ochre
     and burgundy ramps mirror the blue ramp's lightness steps in both themes:
     fresh detections stay high-contrast and fade towards the resting surface. */
  .species-frequency-half .species-live-group-ratherRare {
    --heatmap-color-2: #f2e8d0;
    --heatmap-color-3: #e6d1a0;
    --heatmap-color-7: #a36b0a;
    --heatmap-color-8: #865a0f;
    --heatmap-color-9: #5b3b0b;
  }

  :global([data-theme='dark']) .species-frequency-half .species-live-group-ratherRare {
    --heatmap-color-2: #8a5915;
    --heatmap-color-3: #a06d1a;
    --heatmap-color-7: #debd7c;
    --heatmap-color-8: #e8d5a8;
    --heatmap-color-9: #f1e7cc;
  }

  .species-frequency-half .species-live-group-rare {
    --heatmap-color-2: #efd3db;
    --heatmap-color-3: #e0a6b8;
    --heatmap-color-7: #9e2046;
    --heatmap-color-8: #7d183a;
    --heatmap-color-9: #56102a;
  }

  :global([data-theme='dark']) .species-frequency-half .species-live-group-rare {
    --heatmap-color-2: #851941;
    --heatmap-color-3: #9b2049;
    --heatmap-color-7: #d8829a;
    --heatmap-color-8: #e3acbb;
    --heatmap-color-9: #eecfd7;
  }

  .species-live-tier-0 {
    background-color: var(--heatmap-color-9);
  }

  .species-live-tier-1 {
    background-color: var(--heatmap-color-8);
  }

  .species-live-tier-2 {
    background-color: var(--heatmap-color-7);
  }

  .species-live-tier-3 {
    background-color: var(--heatmap-color-3);
  }

  .species-live-tier-4 {
    background-color: var(--heatmap-color-2);
  }

  :global([data-theme='dark']) .species-live-tier-0 {
    background-color: var(--heatmap-color-9);
  }

  :global([data-theme='dark']) .species-live-tier-1 {
    background-color: var(--heatmap-color-8);
  }

  :global([data-theme='dark']) .species-live-tier-2 {
    background-color: var(--heatmap-color-7);
  }

  :global([data-theme='dark']) .species-live-tier-3 {
    background-color: var(--heatmap-color-3);
  }

  :global([data-theme='dark']) .species-live-tier-4 {
    background-color: var(--heatmap-color-2);
  }

  /* In the light theme tiers 0-2 sit on dark steps with white text and tiers
     3-4 on light steps with black text. The dark theme's reversed ramp flips
     both pairings. */
  .species-live-text-light {
    color: #fff;
  }

  .species-live-text-dark {
    color: #000;
  }

  :global([data-theme='dark']) .species-live-text-light {
    color: #000;
  }

  :global([data-theme='dark']) .species-live-text-dark {
    color: #fff;
  }

  /* The relative time follows the card's text colour instead of the shared
     base-content token, so it stays legible on every tier. */
  .species-live-time {
    color: color-mix(in srgb, currentcolor 70%, transparent);
  }
</style>
