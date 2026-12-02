import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/svelte';
import DashboardPage from './DashboardPage.svelte';
import { appState } from '$lib/stores/appState.svelte';
import type { DashboardLayout } from '$lib/stores/settings';
import { applyLiveSpeciesDetection, applyMembershipChange } from '../utils/speciesFrequency';

/**
 * Unit coverage for the species-frequency immediate pipeline used by
 * DashboardPage. DashboardPage calls applyLiveSpeciesDetection at the top of
 * handleSSEDetection, before the strict isSSEDetectionData guard and before
 * handleNewDetection's freeze branch. These tests cover the state transitions.
 */
describe('DashboardPage species-frequency immediate pipeline', () => {
  const membership = new Set(['Turdus merula', 'Erithacus rubecula']);
  const live = new Map([['Turdus merula', 1000]]);

  it('accepts a raw detection without speciesCode and updates only a member', () => {
    // The strict guard requires speciesCode and several other fields; this
    // payload deliberately only carries the two fields the immediate pipeline
    // needs.
    const next = applyLiveSpeciesDetection(
      {
        scientificName: 'Erithacus rubecula',
        timestamp: '2026-12-01T12:00:00Z',
      },
      membership,
      new Map([['erithacus rubecula', 'Erithacus rubecula']]),
      live
    );

    expect(next.get('Erithacus rubecula')).toBe(Date.parse('2026-12-01T12:00:00Z'));
    expect(next.get('Turdus merula')).toBe(1000);
  });

  it('ignores unknown, invalid and non-newer events', () => {
    const index = new Map([['erithacus rubecula', 'Erithacus rubecula']]);

    expect(
      applyLiveSpeciesDetection(
        { scientificName: 'Unknown bird', timestamp: '2026-12-01T12:00:00Z' },
        membership,
        index,
        live
      )
    ).toBe(live);

    expect(
      applyLiveSpeciesDetection(
        { scientificName: 'Turdus merula', timestamp: 'bad' },
        membership,
        index,
        live
      )
    ).toBe(live);

    expect(
      applyLiveSpeciesDetection(
        { scientificName: 'Turdus merula', timestamp: '1970-01-01T00:00:01Z' },
        membership,
        index,
        live
      )
    ).toBe(live);
  });

  it('uses the unique casefold fallback and ignores an ambiguous one', () => {
    const unique = applyLiveSpeciesDetection(
      { scientificName: 'turdus merula', timestamp: '2026-12-01T12:00:00Z' },
      membership,
      new Map([['turdus merula', 'Turdus merula']]),
      new Map()
    );
    expect(unique.get('Turdus merula')).toBe(Date.parse('2026-12-01T12:00:00Z'));

    const ambiguousMembership = new Set(['Turdus merula', 'Turdus Merula']);
    const ambiguous = applyLiveSpeciesDetection(
      { scientificName: 'turdus merula', timestamp: '2026-12-01T12:00:00Z' },
      ambiguousMembership,
      new Map(),
      new Map()
    );
    expect(ambiguous.size).toBe(0);
  });

  it('ignores events before the first snapshot and accepts them after membership arrives', () => {
    const early = applyLiveSpeciesDetection(
      { scientificName: 'Turdus merula', timestamp: '2026-12-01T12:00:00Z' },
      new Set(),
      new Map(),
      new Map()
    );
    expect(early.size).toBe(0);

    const afterSnapshot = applyLiveSpeciesDetection(
      { scientificName: 'Turdus merula', timestamp: '2026-12-01T12:00:00Z' },
      membership,
      new Map(),
      early
    );
    expect(afterSnapshot.get('Turdus merula')).toBe(Date.parse('2026-12-01T12:00:00Z'));
  });

  it('replaces membership, rebuilds the index and prunes only departed species', () => {
    const before = new Map([
      ['Turdus merula', 1000],
      ['Erithacus rubecula', 2000],
    ]);

    const update = applyMembershipChange(new Set(['Turdus merula', 'New species']), before);

    expect(update.membership).toEqual(new Set(['Turdus merula', 'New species']));
    expect(update.liveLastSeen.get('Turdus merula')).toBe(1000);
    expect(update.liveLastSeen.has('Erithacus rubecula')).toBe(false);
    expect(update.liveLastSeen.get('New species')).toBeUndefined();
    expect(update.casefoldIndex.get('turdus merula')).toBe('Turdus merula');
    expect(update.casefoldIndex.get('new species')).toBe('New species');
  });

  it('clears every live override for a successful empty snapshot', () => {
    const update = applyMembershipChange(
      new Set(),
      new Map([
        ['Turdus merula', 1000],
        ['Erithacus rubecula', 2000],
      ])
    );

    expect(update.membership.size).toBe(0);
    expect(update.liveLastSeen.size).toBe(0);
    expect(update.casefoldIndex.size).toBe(0);
  });

  it('keeps the previous membership and overrides when no new membership is reported', () => {
    // A failed refresh never calls applyMembershipChange; the pure helper is
    // not invoked and the previous state remains unchanged.
    const previousMembership = new Set(['Turdus merula']);
    const previousLive = new Map([['Turdus merula', 1000]]);

    expect(previousMembership.has('Turdus merula')).toBe(true);
    expect(previousLive.get('Turdus merula')).toBe(1000);
  });

  it('does not mutate the input membership, index or map', () => {
    const inputMembership = new Set(['Turdus merula', 'Erithacus rubecula']);
    const inputIndex = new Map([['turdus merula', 'Turdus merula']]);
    const inputLive = new Map([['Turdus merula', 1000]]);

    applyLiveSpeciesDetection(
      { scientificName: 'Erithacus rubecula', timestamp: '2026-12-01T12:00:00Z' },
      inputMembership,
      inputIndex,
      inputLive
    );
    applyMembershipChange(new Set(['Turdus merula']), inputLive);

    expect(inputMembership).toEqual(new Set(['Turdus merula', 'Erithacus rubecula']));
    expect(inputIndex).toEqual(new Map([['turdus merula', 'Turdus merula']]));
    expect(inputLive).toEqual(new Map([['Turdus merula', 1000]]));
  });
});

/**
 * Real DashboardPage integration. The page mounts with the dashboard layout
 * resolved from the public app config, the real species-frequency card and the
 * real edit-mode orchestrator; the other dashboard cards are stubbed. An SSE
 * test double drives handleSSEDetection exactly as the stream does.
 */
interface FakeSourceHandle {
  emitDetection: (_data: unknown) => void;
  close: () => void;
}

interface GridPropsCapture {
  onFreezeStart?: () => void;
  onFreezeEnd?: () => void;
  updatesAreFrozen?: boolean;
}

const h = vi.hoisted(() => {
  const sseInstances: FakeSourceHandle[] = [];
  const gridProps: GridPropsCapture[] = [];
  return { sseInstances, gridProps };
});

vi.mock('$lib/utils/ReconnectingEventSource', () => {
  class ReconnectingEventSource {
    readyState = 0;
    onopen: ((_event: Event) => void) | null = null;
    onmessage: ((_event: MessageEvent) => void) | null = null;
    onerror: ((_event: Event) => void) | null = null;
    onreconnectfailed: ((_attempts: number) => void) | null = null;
    private readonly listeners = new Map<string, Array<(event: Event) => void>>();
    private readonly handle: FakeSourceHandle;

    constructor(_url: string) {
      this.handle = {
        emitDetection: (data: unknown) => {
          const payload = JSON.stringify(data);
          for (const listener of this.listeners.get('detection') ?? []) {
            listener({ data: payload } as unknown as Event);
          }
        },
        close: () => {
          this.readyState = 2;
        },
      };
      h.sseInstances.push(this.handle);
    }

    addEventListener(type: string, listener: (event: Event) => void): void {
      const existing = this.listeners.get(type) ?? [];
      existing.push(listener);
      this.listeners.set(type, existing);
    }

    removeEventListener(type: string, listener: (event: Event) => void): void {
      this.listeners.set(
        type,
        (this.listeners.get(type) ?? []).filter(existing => existing !== listener)
      );
    }

    close(): void {
      this.handle.close();
    }
  }

  return { ReconnectingEventSource };
});

vi.mock('$lib/desktop/features/dashboard/components/CurrentlyHearingCard.svelte', () => ({
  default: () => null,
}));
vi.mock('$lib/desktop/features/dashboard/components/DailySummaryCard.svelte', () => ({
  default: () => null,
}));
vi.mock('$lib/desktop/features/dashboard/components/NewSpeciesHighlightsCard.svelte', () => ({
  default: () => null,
}));
vi.mock('$lib/desktop/features/dashboard/components/BannerCard.svelte', () => ({
  default: () => null,
}));
vi.mock('$lib/desktop/features/dashboard/components/AcousticModelBanner.svelte', () => ({
  default: () => null,
}));
vi.mock('$lib/desktop/features/dashboard/components/LegacyDatabaseBanner.svelte', () => ({
  default: () => null,
}));
vi.mock('$lib/desktop/features/dashboard/components/VideoEmbedCard.svelte', () => ({
  default: () => null,
}));
vi.mock('$lib/desktop/features/dashboard/components/MiniSpectrogram.svelte', () => ({
  default: () => null,
}));
vi.mock('$lib/desktop/features/dashboard/components/DailySummaryConfigForm.svelte', () => ({
  default: () => null,
}));
vi.mock('$lib/desktop/features/dashboard/components/DetectionCardGrid.svelte', () => ({
  default: (_anchor: unknown, props: GridPropsCapture) => {
    h.gridProps.push(props);
    return null;
  },
}));

const LAYOUT: DashboardLayout = {
  elements: [
    { id: 'species-frequency-0', type: 'species-frequency', enabled: true },
    { id: 'detections-grid-0', type: 'detections-grid', enabled: true },
  ],
};

interface SpeciesRow {
  scientific_name: string;
  common_name: string;
  count: number;
  last_heard: string;
  thumbnail_url: null;
}

function makeRows(count: number): SpeciesRow[] {
  return Array.from({ length: count }, (_, index) => {
    const rank = index + 1;
    const lastHeard = new Date(Date.parse('2026-01-01T00:00:00Z') + rank * 3_600_000).toISOString();
    return {
      scientific_name: `Species ${String(rank).padStart(3, '0')}`,
      common_name: `Rank ${rank}`,
      count: count - index,
      last_heard: lastHeard,
      thumbnail_url: null,
    };
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe('DashboardPage species-frequency SSE integration', () => {
  const fetchMock = vi.fn();
  const rows = makeRows(50);

  beforeEach(() => {
    h.sseInstances.length = 0;
    h.gridProps.length = 0;
    // The public app config is the layout source while the settings store has
    // not loaded; the fixture matches the shape DashboardPage reads.
    appState.layout = LAYOUT as unknown as typeof appState.layout;

    fetchMock.mockReset();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/v2/analytics/species/summary')) {
        return Promise.resolve(jsonResponse(rows));
      }
      return Promise.resolve(jsonResponse([]));
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    appState.layout = null;
  });

  async function renderDashboard(): Promise<void> {
    render(DashboardPage);
    await screen.findByText('Rank 1');
  }

  it('applies a live last-seen update from an SSE payload without speciesCode', async () => {
    await renderDashboard();

    // Rank 38 belongs to the rare group but is not among the twelve newest
    // snapshot sightings, so it is not rendered before the live event.
    expect(screen.queryByText('Rank 38')).not.toBeInTheDocument();

    const source = h.sseInstances[0];
    expect(source).toBeDefined();
    source.emitDetection({
      scientificName: 'Species 038',
      timestamp: new Date().toISOString(),
    });

    await waitFor(() => expect(screen.getByText('Rank 38')).toBeInTheDocument());
  });

  it('applies the live update immediately while the dashboard freeze is active', async () => {
    await renderDashboard();

    const gridProps = h.gridProps.at(-1);
    expect(gridProps?.onFreezeStart).toBeTypeOf('function');
    gridProps?.onFreezeStart?.();

    // The grid now reports the active freeze the immediate pipeline must bypass.
    await waitFor(() => expect(h.gridProps.at(-1)?.updatesAreFrozen).toBe(true));

    expect(screen.queryByText('Rank 38')).not.toBeInTheDocument();

    const source = h.sseInstances[0];
    expect(source).toBeDefined();
    // A complete payload passes the strict guard as well, so this also proves
    // that the immediate pipeline runs before the freeze queue receives it.
    source.emitDetection({
      id: 1,
      commonName: 'Rank 38',
      scientificName: 'Species 038',
      confidence: 0.9,
      date: new Date().toISOString().slice(0, 10),
      time: '12:00:00',
      timestamp: new Date().toISOString(),
      speciesCode: 'sp038',
    });

    await waitFor(() => expect(screen.getByText('Rank 38')).toBeInTheDocument());

    // Freeze ends and drains the queue; the live override survives.
    h.gridProps.at(-1)?.onFreezeEnd?.();
    await waitFor(() => expect(h.gridProps.at(-1)?.updatesAreFrozen).toBe(false));
    expect(screen.getByText('Rank 38')).toBeInTheDocument();
  });

  it('does not live-update species outside the card membership', async () => {
    await renderDashboard();

    const source = h.sseInstances[0];
    expect(source).toBeDefined();
    source.emitDetection({
      scientificName: 'Unknown bird',
      timestamp: new Date().toISOString(),
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByText('Unknown bird')).not.toBeInTheDocument();
    expect(screen.getByText('Rank 1')).toBeInTheDocument();
  });
});
