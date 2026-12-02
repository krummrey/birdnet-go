<!--
SpeciesFrequencyCard.svelte - Species frequency over the rolling 30-day window

Shows three equal-width columns (very frequent, rather rare, rare). The rare
column contains the twelve species with the newest effective last-seen time
from the complete rare group; the snapshot itself is never capped.

Data source: /api/v2/analytics/species/summary with an explicit inclusive
30-day window and no limit or extra filters. The component owns the snapshot
and reports its complete species membership to DashboardPage, which uses it
for the immediate SSE live-last-seen pipeline.

Props:
- serverTodayDate: server/browser "today" used for the window and refresh
- liveLastSeen: live overrides from the existing dashboard SSE connection
- showThumbnails?: whether to render species thumbnails
- onSnapshotMembershipChange: required; reports all snapshot species keys
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Card from '$lib/desktop/components/ui/Card.svelte';
  import EmptyState from '$lib/desktop/components/ui/EmptyState.svelte';
  import ErrorAlert from '$lib/desktop/components/ui/ErrorAlert.svelte';
  import Skeleton from '$lib/desktop/components/ui/Skeleton.svelte';
  import SkeletonStatus from '$lib/desktop/components/ui/SkeletonStatus.svelte';
  import { handleBirdImageError } from '$lib/desktop/components/ui/image-utils';
  import { t } from '$lib/i18n';
  import { buildAppUrl } from '$lib/utils/urlHelpers';
  import { localizeSpeciesName } from '$lib/utils/speciesDisplay';
  import { loggers } from '$lib/utils/logger';
  import {
    REFRESH_INTERVAL_MS,
    VISIBLE_PER_GROUP,
    buildFrequencySnapshot,
    buildMembership,
    formatCompactRelativeTime,
    getEffectiveLastSeenMs,
    getRollingWindowDates,
    selectVisibleGroups,
    type FrequencyGroup,
    type FrequencyMember,
    type FrequencySnapshot,
    type VisibleGroups,
  } from '$lib/desktop/features/dashboard/utils/speciesFrequency';

  const logger = loggers.ui;

  type LoadReason = 'initial' | 'interval' | 'date' | 'visibility' | 'retry';

  interface Props {
    serverTodayDate: string;
    liveLastSeen: ReadonlyMap<string, number>;
    showThumbnails?: boolean;
    onSnapshotMembershipChange: (_membership: ReadonlySet<string>) => void;
  }

  let {
    serverTodayDate,
    liveLastSeen,
    showThumbnails = true,
    onSnapshotMembershipChange,
  }: Props = $props();

  const RELATIVE_TICK_MS = 1000;
  const WINDOW_DAYS = 30;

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

  const groups: VisibleGroups | null = $derived(
    snapshot ? selectVisibleGroups(snapshot, liveLastSeen) : null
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

    const supersedes = reason === 'date' || reason === 'retry';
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

  function countLabel(member: FrequencyMember): string {
    return t('dashboard.newSpeciesHighlights.detections', { count: member.count });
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
  <div class="flex items-start justify-between gap-3">
    <h3 class="min-w-0 font-semibold">{t('dashboard.speciesFrequency.title')}</h3>
    {#if isInitialLoading}
      <SkeletonStatus
        label={t('dashboard.speciesFrequency.loading')}
        className="shrink-0 text-xs"
      />
    {/if}
  </div>
{/snippet}

<Card padding={false} header={cardHeader}>
  {#if isInitialLoading}
    <div class="grid grid-cols-3 gap-3 px-4 pb-4" aria-busy="true">
      {#each ['veryFrequent', 'ratherRare', 'rare'] as group (group)}
        <section class="min-w-0 space-y-2">
          <Skeleton className="h-4 w-24" />
          {#each Array.from({ length: VISIBLE_PER_GROUP }) as _, index (index)}
            <Skeleton className="h-10 w-full rounded-md" />
          {/each}
        </section>
      {/each}
    </div>
  {:else if error && snapshot === null}
    <div class="px-4 pb-4">
      <ErrorAlert
        title={t('dashboard.speciesFrequency.error.title')}
        message={error}
        onRetry={retry}
      />
    </div>
  {:else if isEmpty}
    <div class="space-y-3 px-4 pb-4">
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
    <div class="space-y-3 px-4 pb-4">
      {#if error}
        <ErrorAlert
          title={t('dashboard.speciesFrequency.error.title')}
          message={error}
          onRetry={retry}
        />
      {/if}

      <div class="grid grid-cols-3 gap-3">
        {#each columns as column (column.group)}
          <section class="min-w-0" aria-labelledby={`species-frequency-${column.group}`}>
            <h4
              id={`species-frequency-${column.group}`}
              class="mb-2 truncate text-sm font-semibold"
            >
              {t(groupTitleKey(column.group))}
            </h4>
            <ul class="space-y-1.5">
              {#each column.members as member (member.key)}
                <li
                  class="flex min-w-0 items-center gap-2 rounded-md border border-[var(--color-base-200)] bg-[var(--color-base-100)] p-1.5"
                >
                  {#if showThumbnails}
                    <img
                      src={thumbnailUrl(member)}
                      alt=""
                      loading="lazy"
                      onerror={handleBirdImageError}
                      class="size-8 shrink-0 rounded object-cover"
                    />
                  {/if}
                  <div class="min-w-0 flex-1">
                    <div class="flex min-w-0 items-center justify-between gap-1.5">
                      <span class="truncate text-sm leading-tight" title={member.scientificName}>
                        {displayName(member)}
                      </span>
                      <span
                        class="shrink-0 rounded-full bg-[var(--color-base-200)] px-1.5 py-0.5 text-xs tabular-nums"
                        aria-label={countLabel(member)}
                        title={countLabel(member)}
                      >
                        {member.count}
                      </span>
                    </div>
                    <time
                      class="block truncate text-xs text-[var(--color-base-content)]/60"
                      datetime={effectiveDateTime(member)}
                    >
                      {relativeTime(member)}
                    </time>
                  </div>
                </li>
              {/each}
            </ul>
          </section>
        {/each}
      </div>
    </div>
  {/if}
</Card>
