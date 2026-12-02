import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import SpeciesFrequencyCard from './SpeciesFrequencyCard.svelte';
import { REFRESH_INTERVAL_MS, VISIBLE_PER_GROUP } from '../utils/speciesFrequency';

const TODAY = '2026-12-01';
const START = '2026-11-02';

interface Row {
  scientific_name: string;
  common_name: string;
  count: number;
  last_heard: string | null;
  thumbnail_url: string | null;
}

function makeRows(count: number): Row[] {
  return Array.from({ length: count }, (_, index) => {
    const rank = index + 1;
    return {
      scientific_name: `Species ${String(rank).padStart(3, '0')}`,
      common_name: `Rank ${rank}`,
      count: count - index,
      last_heard: '2026-01-01T00:00:00Z',
      thumbnail_url: null,
    };
  });
}

function response(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

function renderCard(
  overrides: Partial<{
    serverTodayDate: string;
    liveLastSeen: ReadonlyMap<string, number>;
    showThumbnails: boolean;
  }> = {}
) {
  const onSnapshotMembershipChange = vi.fn();
  const result = render(SpeciesFrequencyCard, {
    props: {
      serverTodayDate: TODAY,
      liveLastSeen: new Map(),
      showThumbnails: false,
      onSnapshotMembershipChange,
      ...overrides,
    },
  });
  return { ...result, onSnapshotMembershipChange };
}

describe('SpeciesFrequencyCard', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('loads the full 30-day species summary without a limit', async () => {
    fetchMock.mockResolvedValue(response([]));
    renderCard();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain('/api/v2/analytics/species/summary?');
    expect(url).toContain(`start_date=${START}`);
    expect(url).toContain(`end_date=${TODAY}`);
    expect(url).not.toContain('limit=');
    expect(url).not.toContain('min_confidence=');
  });

  it('renders three columns, at most 36 entries and a rank 37 species with a fresh sighting', async () => {
    const freshRanks = new Set([37, 50, 100]);
    const rows = makeRows(100).map((row, index) => {
      return freshRanks.has(index + 1) ? { ...row, last_heard: '2026-02-01T00:00:00Z' } : row;
    });
    fetchMock.mockResolvedValue(response(rows));

    const { container } = renderCard();

    await screen.findByText('dashboard.speciesFrequency.groups.veryFrequent');
    expect(screen.getByText('dashboard.speciesFrequency.groups.ratherRare')).toBeInTheDocument();
    expect(screen.getByText('dashboard.speciesFrequency.groups.rare')).toBeInTheDocument();

    expect(container.querySelectorAll('li')).toHaveLength(36);
    expect(screen.getByText('Rank 37')).toBeInTheDocument();
    expect(screen.getByText('Rank 50')).toBeInTheDocument();
    expect(screen.getByText('Rank 100')).toBeInTheDocument();
  });

  it('reports the complete membership, not only the visible entries', async () => {
    fetchMock.mockResolvedValue(response(makeRows(100)));
    const { onSnapshotMembershipChange } = renderCard();

    await waitFor(() => expect(onSnapshotMembershipChange).toHaveBeenCalledTimes(1));
    const membership = onSnapshotMembershipChange.mock.calls[0]?.[0] as ReadonlySet<string>;
    expect(membership.size).toBe(100);
    expect(membership.has('Species 100')).toBe(true);
  });

  it('reports an empty membership for a successful empty snapshot', async () => {
    fetchMock.mockResolvedValue(response([]));
    const { onSnapshotMembershipChange } = renderCard();

    await screen.findByText('dashboard.speciesFrequency.empty.title');
    expect(onSnapshotMembershipChange).toHaveBeenCalledTimes(1);
    const membership = onSnapshotMembershipChange.mock.calls[0]?.[0] as ReadonlySet<string>;
    expect(membership.size).toBe(0);
  });

  it('keeps the empty state and shows a refresh error with retry', async () => {
    fetchMock.mockResolvedValueOnce(response([]));
    const { rerender, onSnapshotMembershipChange } = renderCard();

    await screen.findByText('dashboard.speciesFrequency.empty.title');
    expect(screen.queryByText('dashboard.speciesFrequency.error.title')).not.toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(response(null, false, 500));
    await rerender({
      serverTodayDate: '2026-12-02',
      liveLastSeen: new Map(),
      showThumbnails: false,
      onSnapshotMembershipChange,
    });

    await screen.findByText('dashboard.speciesFrequency.error.title');
    expect(screen.getByText('dashboard.speciesFrequency.empty.title')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'common.retry' })).toBeInTheDocument();
    expect(onSnapshotMembershipChange).toHaveBeenCalledTimes(1);
  });

  it('reserves the full twelve rows per column in the loading skeleton', async () => {
    fetchMock.mockReturnValueOnce(new Promise<Response>(() => {}));
    const { container } = renderCard();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(container.querySelectorAll('[data-skeleton].h-10')).toHaveLength(3 * VISIBLE_PER_GROUP);
  });

  it('shows an initial error without reporting membership and retries', async () => {
    fetchMock.mockResolvedValueOnce(response(null, false, 500));
    const { onSnapshotMembershipChange } = renderCard();

    await screen.findByText('dashboard.speciesFrequency.error.title');
    expect(onSnapshotMembershipChange).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(response(makeRows(30)));
    await fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));

    await screen.findByText('Rank 1');
    expect(onSnapshotMembershipChange).toHaveBeenCalledTimes(1);
  });

  it('keeps the error visible and shows the retry busy state until the retry settles', async () => {
    fetchMock.mockResolvedValueOnce(response(null, false, 500));
    renderCard();

    await screen.findByText('dashboard.speciesFrequency.error.title');

    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    await fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'common.retrying' })).toBeInTheDocument()
    );
    expect(screen.getByText('dashboard.speciesFrequency.error.title')).toBeInTheDocument();

    pending.resolve(response(makeRows(30)));
    await screen.findByText('Rank 1');
    expect(screen.queryByRole('button', { name: 'common.retrying' })).not.toBeInTheDocument();
  });

  it('keeps the existing snapshot when a refresh fails', async () => {
    fetchMock.mockResolvedValueOnce(response(makeRows(30)));
    const { rerender, onSnapshotMembershipChange } = renderCard();

    await waitFor(() => expect(onSnapshotMembershipChange).toHaveBeenCalledTimes(1));

    fetchMock.mockResolvedValueOnce(response(null, false, 500));
    await rerender({
      serverTodayDate: '2026-12-02',
      liveLastSeen: new Map(),
      showThumbnails: false,
      onSnapshotMembershipChange,
    });

    await screen.findByText('dashboard.speciesFrequency.error.title');
    expect(screen.getByText('Rank 1')).toBeInTheDocument();
    expect(onSnapshotMembershipChange).toHaveBeenCalledTimes(1);
  });

  it('does not start a parallel fetch for an equal-priority trigger', async () => {
    vi.useFakeTimers();
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    renderCard();

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(REFRESH_INTERVAL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    pending.resolve(response([]));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('applies a live last-seen override to the visible rare selection', async () => {
    fetchMock.mockResolvedValue(response(makeRows(100)));
    const { rerender, onSnapshotMembershipChange } = renderCard();

    await screen.findByText('Rank 1');
    expect(screen.queryByText('Rank 100')).not.toBeInTheDocument();

    const liveMs = Date.parse('2026-02-01T00:00:00Z');
    const live = new Map([['Species 100', liveMs]]);
    await rerender({
      serverTodayDate: TODAY,
      liveLastSeen: live,
      showThumbnails: false,
      onSnapshotMembershipChange,
    });

    await waitFor(() => expect(screen.getByText('Rank 100')).toBeInTheDocument());
    const liveRow = screen.getByText('Rank 100').closest('li');
    expect(liveRow?.querySelector('time')?.getAttribute('datetime')).toBe(
      new Date(liveMs).toISOString()
    );
  });

  it('refreshes on visibility when the snapshot is overdue', async () => {
    fetchMock.mockResolvedValue(response(makeRows(30)));
    renderCard();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const now = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now + REFRESH_INTERVAL_MS + 1);
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    nowSpy.mockRestore();
  });

  it('reloads for a new server date', async () => {
    fetchMock.mockResolvedValue(response(makeRows(30)));
    const { rerender } = renderCard();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await rerender({
      serverTodayDate: '2026-12-02',
      liveLastSeen: new Map(),
      showThumbnails: false,
      onSnapshotMembershipChange: vi.fn(),
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('end_date=2026-12-02');
  });

  it('aborts the running fetch on unmount and ignores a late result', async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const { unmount, onSnapshotMembershipChange } = renderCard();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    unmount();
    expect(onSnapshotMembershipChange).toHaveBeenCalledTimes(1);
    expect((onSnapshotMembershipChange.mock.calls[0]?.[0] as ReadonlySet<string>).size).toBe(0);

    pending.resolve(response(makeRows(30)));
    await Promise.resolve();
    await Promise.resolve();

    expect(onSnapshotMembershipChange).toHaveBeenCalledTimes(1);
  });
});
