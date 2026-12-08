import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import SpeciesFrequencyCard from './SpeciesFrequencyCard.svelte';
import dailySummarySource from './DailySummaryCard.svelte?raw';
import speciesFrequencySource from './SpeciesFrequencyCard.svelte?raw';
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

type ThemeName = 'light' | 'dark';

/** Expands #rgb to #rrggbb so equivalent palette values compare equal. */
function normalizeHex(value: string): string {
  const hex = value.trim().toLowerCase();
  if (hex.length === 4) {
    return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  }
  return hex;
}

/** Body of the first rule whose selector line is exactly `${selector} {`. */
function ruleBody(source: string, selector: string): string {
  const lines = source.split('\n');
  const start = lines.findIndex(line => line.trim() === `${selector} {`);
  expect(start, `missing ${selector} rule`).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((line, index) => index > start && line.trim() === '}');
  expect(end, `unterminated ${selector} rule`).toBeGreaterThan(start);
  return lines.slice(start + 1, end).join('\n');
}

/** --heatmap-color-* declarations keyed by their palette index. */
function paletteSteps(source: string, selector: string): Map<number, string> {
  const steps = new Map<number, string>();
  for (const match of ruleBody(source, selector).matchAll(
    /--heatmap-color-(\d+):\s*(#[0-9a-fA-F]{3,6});/g
  )) {
    steps.set(Number(match[1]), normalizeHex(match[2]));
  }
  return steps;
}

/** Palette step referenced by a live tier in one theme. */
function tierPaletteIndex(source: string, tier: number, theme: ThemeName): number {
  const prefix = theme === 'dark' ? ":global([data-theme='dark']) " : '';
  const body = ruleBody(source, `${prefix}.species-live-tier-${tier}`);
  const match = body.match(/background-color:\s*var\(--heatmap-color-(\d+)\);/);
  expect(match, `tier ${tier} (${theme}) background colour`).not.toBeNull();
  return Number(match?.[1]);
}

/** Effective text colour applied to a live tier in one theme. */
function tierTextColor(source: string, tier: number, theme: ThemeName): string {
  const textClass = tier >= 3 ? 'dark' : 'light';
  const selector =
    theme === 'dark'
      ? `:global([data-theme='dark']) .species-live-text-${textClass}`
      : `.species-live-text-${textClass}`;
  const match = ruleBody(source, selector).match(/color:\s*(#[0-9a-fA-F]{3,6});/);
  expect(match, `${selector} colour`).not.toBeNull();
  return normalizeHex(match?.[1] ?? '');
}

/**
 * DailySummaryCard's effective heatmap text colour for a palette step: the
 * light theme falls back to black for steps 1-4 and white for 5-9, while the
 * dark theme sets white for 1-3 and black for 4-9.
 */
function dailySummaryTextColor(index: number, theme: ThemeName): string {
  if (theme === 'dark') {
    return index <= 3 ? '#ffffff' : '#000000';
  }
  return index <= 4 ? '#000000' : '#ffffff';
}

function renderCard(
  overrides: Partial<{
    serverTodayDate: string;
    liveLastSeen: ReadonlyMap<string, number>;
    refreshToken: number;
    showThumbnails: boolean;
    layoutWidth: 'full' | 'half';
    visibleCount: number;
  }> = {}
) {
  const onSnapshotMembershipChange = vi.fn();
  const result = render(SpeciesFrequencyCard, {
    props: {
      serverTodayDate: TODAY,
      liveLastSeen: new Map(),
      refreshToken: 0,
      showThumbnails: false,
      layoutWidth: 'full',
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

  it('limits each full-width column to the configured visible count', async () => {
    fetchMock.mockResolvedValue(response(makeRows(30)));
    const { container } = renderCard({ visibleCount: 6 });

    await screen.findByText('Rank 1');

    expect(container.querySelectorAll('li')).toHaveLength(18);
    expect(screen.queryByText('Rank 7')).not.toBeInTheDocument();
    expect(screen.getByText('Rank 6')).toBeInTheDocument();
    expect(screen.getByText('Rank 18')).toBeInTheDocument();
    expect(screen.getByText('Rank 25')).toBeInTheDocument();
  });

  it('falls back to the default when the configured count is not selectable', async () => {
    fetchMock.mockResolvedValue(response(makeRows(30)));
    const { container } = renderCard({ visibleCount: 0 });

    await screen.findByText('Rank 1');

    // 12 very frequent + 12 rather rare + the 6 remaining rare species.
    expect(container.querySelectorAll('li')).toHaveLength(30);
  });

  it('renders each member card on the shared grey surface with a stacked elevation', async () => {
    fetchMock.mockResolvedValue(response(makeRows(30)));
    const { container } = renderCard();

    await screen.findByText('Rank 1');

    // Same horizontal padding as the card header and the other dashboard cards.
    const grid = container.querySelector('.grid-cols-3');
    expect(grid?.parentElement?.className).toContain('px-6');
    expect(grid?.parentElement?.className).not.toContain('px-4');

    // Same card definition as the "currently hearing" chips: a grey surface
    // with a transparent border, not the page background.
    const columns = Array.from(container.querySelectorAll('section'));
    expect(columns).toHaveLength(3);
    for (const column of columns) {
      const cards = Array.from(column.querySelectorAll('li'));
      expect(cards.length).toBeGreaterThan(0);
      for (const card of cards) {
        expect(card.className).toContain('relative');
        expect(card.className).toContain('bg-[var(--color-base-200)]');
        // No card carries a border, neither at rest nor when highlighted.
        expect(card.className).not.toContain('border');
      }
      // The topmost card carries the highest z-index, so a card moving up
      // passes in front of the rows it crosses without clipping them.
      expect(cards.map(card => Number(card.style.zIndex))).toEqual(
        cards.map((_, index) => cards.length - index)
      );
    }
  });

  it('opens the species image popup and links the thumbnail to the detections', async () => {
    fetchMock.mockResolvedValue(response(makeRows(3)));
    renderCard({ showThumbnails: true });

    await screen.findByText('Rank 1');

    const row = screen.getByText('Rank 1').closest('li');
    const trigger = row?.querySelector('a');
    expect(trigger).not.toBeNull();

    // Same detection-list target as the daily-activity species rows.
    const href = trigger?.getAttribute('href');
    expect(href).toContain('/ui/detections?');
    expect(href).toContain('queryType=species');
    expect(href).toContain('species=Species+001');
    expect(href).toContain(`date=${TODAY}`);

    // The popup enlarges the same original image the row thumbnail uses.
    if (trigger) await fireEvent.mouseEnter(trigger);
    const popup = await screen.findByRole('tooltip');
    const popupImage = popup.querySelector('img');
    expect(popupImage?.getAttribute('src')).toContain(
      `/api/v2/media/species-image?name=${encodeURIComponent('Species 001')}`
    );
  });

  it('tints a live-detected species by age and returns to the resting surface after 120 s', async () => {
    fetchMock.mockResolvedValue(response(makeRows(30)));
    const { rerender } = renderCard();

    await screen.findByText('Rank 1');

    const rank1Card = screen.getByText('Rank 1').closest('li');
    expect(rank1Card?.className).toContain('bg-[var(--color-base-200)]');
    expect(rank1Card?.hasAttribute('data-live-tier')).toBe(false);

    // A fresh detection starts at the darkest tier with white text, no border
    // and no coloured shadow.
    const live = new Map([['Species 001', Date.now() - 1_000]]);
    await rerender({
      serverTodayDate: TODAY,
      liveLastSeen: live,
      showThumbnails: false,
      onSnapshotMembershipChange: vi.fn(),
    });

    const freshCard = screen.getByText('Rank 1').closest('li');
    expect(freshCard?.getAttribute('data-live-tier')).toBe('0');
    expect(freshCard?.className).toContain('species-live-tier-0');
    expect(freshCard?.className).toContain('species-live-text-light');
    expect(freshCard?.className).not.toContain('border');
    expect(freshCard?.style.boxShadow).toBe('');

    // A 75 s old detection sits in the light tier and switches to dark text.
    const aged = new Map([['Species 001', Date.now() - 75_000]]);
    await rerender({
      serverTodayDate: TODAY,
      liveLastSeen: aged,
      showThumbnails: false,
      onSnapshotMembershipChange: vi.fn(),
    });
    const agedCard = screen.getByText('Rank 1').closest('li');
    expect(agedCard?.getAttribute('data-live-tier')).toBe('3');
    expect(agedCard?.className).toContain('species-live-tier-3');
    expect(agedCard?.className).toContain('species-live-text-dark');

    // Once the 120 s staircase has elapsed the card fades back to the resting
    // surface.
    const stale = new Map([['Species 001', Date.now() - 130_000]]);
    await rerender({
      serverTodayDate: TODAY,
      liveLastSeen: stale,
      showThumbnails: false,
      onSnapshotMembershipChange: vi.fn(),
    });
    const fadedCard = screen.getByText('Rank 1').closest('li');
    expect(fadedCard?.hasAttribute('data-live-tier')).toBe(false);
    expect(fadedCard?.className).toContain('bg-[var(--color-base-200)]');

    // A re-detection restarts the staircase from the freshest tier.
    const again = new Map([['Species 001', Date.now() - 1_000]]);
    await rerender({
      serverTodayDate: TODAY,
      liveLastSeen: again,
      showThumbnails: false,
      onSnapshotMembershipChange: vi.fn(),
    });
    expect(screen.getByText('Rank 1').closest('li')?.getAttribute('data-live-tier')).toBe('0');
  });

  describe('live tint time boundaries', () => {
    const NOW = 1_800_000_000_000;

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
    });

    async function renderAtAge(ageMs: number): Promise<HTMLElement | null> {
      fetchMock.mockResolvedValue(response(makeRows(30)));
      renderCard({ liveLastSeen: new Map([['Species 001', NOW - ageMs]]) });
      await vi.advanceTimersByTimeAsync(0);
      return screen.getByText('Rank 1').closest('li');
    }

    it.each([
      [0, '0', 'species-live-text-light'],
      [9_999, '0', 'species-live-text-light'],
      [10_000, '1', 'species-live-text-light'],
      [29_999, '1', 'species-live-text-light'],
      [30_000, '2', 'species-live-text-light'],
      [59_999, '2', 'species-live-text-light'],
      [60_000, '3', 'species-live-text-dark'],
      [89_999, '3', 'species-live-text-dark'],
      [90_000, '4', 'species-live-text-dark'],
      [119_999, '4', 'species-live-text-dark'],
    ])('maps an age of %i ms to tier %s', async (ageMs, tier, textClass) => {
      const card = await renderAtAge(ageMs);

      expect(card?.getAttribute('data-live-tier')).toBe(tier);
      expect(card?.className).toContain(`species-live-tier-${tier}`);
      expect(card?.className).toContain(textClass);
    });

    it.each([120_000, 600_000])(
      'returns a %i ms old detection to the resting surface',
      async ageMs => {
        const card = await renderAtAge(ageMs);

        expect(card?.hasAttribute('data-live-tier')).toBe(false);
        expect(card?.className).toContain('bg-[var(--color-base-200)]');
        expect(card?.className).not.toContain('species-live-tier-');
        expect(card?.className).not.toContain('species-live-text-');
      }
    );

    it('advances the tier with the shared one-second time tick', async () => {
      const card = await renderAtAge(9_500);
      expect(card?.getAttribute('data-live-tier')).toBe('0');

      await vi.advanceTimersByTimeAsync(1_000);

      const advanced = screen.getByText('Rank 1').closest('li');
      expect(advanced?.getAttribute('data-live-tier')).toBe('1');
      expect(advanced?.className).toContain('species-live-text-light');
    });
  });

  it('renders the species name and the relative time without the sighting count', async () => {
    fetchMock.mockResolvedValue(response(makeRows(30)));
    const { container } = renderCard();

    await screen.findByText('Rank 1');

    // The 30-day sighting count is no longer part of the card.
    expect(container.querySelector('span.tabular-nums')).toBeNull();

    const name = screen.getByText('Rank 1');
    const time = name.closest('li')?.querySelector('time');
    expect(time).not.toBeNull();
    // The name sits left and the relative time right, with the larger name font.
    expect(name.className).toContain('text-base');
    expect(name.className).toContain('truncate');
    expect(time?.className).toContain('shrink-0');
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

  it('reserves twelve rows in the half-width loading skeleton', async () => {
    fetchMock.mockReturnValueOnce(new Promise<Response>(() => {}));
    const { container } = renderCard({ layoutWidth: 'half' });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(container.querySelectorAll('[data-skeleton].h-10')).toHaveLength(VISIBLE_PER_GROUP);
  });

  it('reserves the configured number of rows in both loading skeletons', async () => {
    fetchMock.mockReturnValueOnce(new Promise<Response>(() => {}));
    const full = renderCard({ visibleCount: 8 });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(full.container.querySelectorAll('[data-skeleton].h-10')).toHaveLength(3 * 8);

    cleanup();
    fetchMock.mockReturnValueOnce(new Promise<Response>(() => {}));
    const half = renderCard({ layoutWidth: 'half', visibleCount: 6 });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(half.container.querySelectorAll('[data-skeleton].h-10')).toHaveLength(6);
  });

  it('keeps the three-column layout and no row labels in full width', async () => {
    fetchMock.mockResolvedValue(response(makeRows(30)));
    const { container } = renderCard();

    await screen.findByText('Rank 1');

    expect(container.querySelectorAll('.species-frequency-live > section')).toHaveLength(3);
    expect(container.querySelector('[data-frequency-group]')).toBeNull();
    // The group palette scope is half-width only.
    expect(container.querySelector('[class*="species-live-group-"]')).toBeNull();
  });

  it('applies the group palette class to half-width rows', async () => {
    const rows = makeRows(40).map((row, index) => {
      const rank = index + 1;
      if (rank === 13) return { ...row, last_heard: '2026-03-01T00:00:00Z' };
      if (rank === 30) return { ...row, last_heard: '2026-02-01T00:00:00Z' };
      return row;
    });
    fetchMock.mockResolvedValue(response(rows));
    const { container } = renderCard({ layoutWidth: 'half' });

    await screen.findByText('Rank 13');

    const halfRows = Array.from(container.querySelectorAll('.species-frequency-half > li'));
    expect(halfRows).toHaveLength(VISIBLE_PER_GROUP);
    for (const row of halfRows) {
      const group = row
        .querySelector('[data-frequency-group]')
        ?.getAttribute('data-frequency-group');
      expect(group).not.toBeNull();
      expect(row.className).toContain(`species-live-group-${group}`);
    }
    expect(halfRows[0].className).toContain('species-live-group-ratherRare');
    expect(halfRows[1].className).toContain('species-live-group-rare');
  });

  it('reuses the shared tier and text classes on half-width group rows', async () => {
    fetchMock.mockResolvedValue(response(makeRows(30)));
    const live = new Map([['Species 001', Date.now() - 1_000]]);
    renderCard({ layoutWidth: 'half', liveLastSeen: live });

    await screen.findByText('Rank 1');

    const rank1 = screen.getByText('Rank 1').closest('li');
    if (!(rank1 instanceof HTMLElement)) throw new Error('missing rank 1 row');
    expect(rank1.getAttribute('data-live-tier')).toBe('0');
    expect(rank1.className).toContain('species-live-tier-0');
    expect(rank1.className).toContain('species-live-text-light');
    expect(rank1.className).toContain('species-live-group-veryFrequent');
  });

  it('shows the newest twelve species as one labeled list in half width', async () => {
    const rows = makeRows(40).map((row, index) => {
      const rank = index + 1;
      if (rank === 13) return { ...row, last_heard: '2026-03-01T00:00:00Z' };
      if (rank === 30) return { ...row, last_heard: '2026-02-01T00:00:00Z' };
      return row;
    });
    fetchMock.mockResolvedValue(response(rows));
    const { container } = renderCard({ layoutWidth: 'half' });

    await screen.findByText('Rank 13');

    const list = container.querySelector('.species-frequency-live');
    if (!(list instanceof HTMLElement)) throw new Error('missing half-width list');

    expect(list.children).toHaveLength(VISIBLE_PER_GROUP);
    expect(list.children[0].textContent).toContain('Rank 13');
    expect(list.children[1].textContent).toContain('Rank 30');

    const labels = list.querySelectorAll('[data-frequency-group]');
    expect(labels).toHaveLength(VISIBLE_PER_GROUP);
    expect(labels[0].getAttribute('data-frequency-group')).toBe('ratherRare');
    expect(labels[0].textContent.trim()).toBe('dashboard.speciesFrequency.groups.ratherRare');
    expect(labels[1].getAttribute('data-frequency-group')).toBe('rare');
  });

  it('shows the configured number of newest species in the half-width list', async () => {
    const rows = makeRows(40).map((row, index) => {
      const rank = index + 1;
      if (rank === 13) return { ...row, last_heard: '2026-03-01T00:00:00Z' };
      if (rank === 30) return { ...row, last_heard: '2026-02-01T00:00:00Z' };
      return row;
    });
    fetchMock.mockResolvedValue(response(rows));
    const { container } = renderCard({ layoutWidth: 'half', visibleCount: 8 });

    await screen.findByText('Rank 13');

    const list = container.querySelector('.species-frequency-live');
    if (!(list instanceof HTMLElement)) throw new Error('missing half-width list');

    expect(list.children).toHaveLength(8);
    expect(list.children[0].textContent).toContain('Rank 13');
    expect(list.children[7].textContent).toContain('Rank 6');
    expect(screen.queryByText('Rank 7')).not.toBeInTheDocument();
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

  it('reloads immediately when the refresh token changes', async () => {
    fetchMock.mockResolvedValueOnce(response(makeRows(30)));
    const { rerender, onSnapshotMembershipChange } = renderCard();

    await screen.findByText('Rank 1');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(response(makeRows(31)));
    await rerender({
      serverTodayDate: TODAY,
      liveLastSeen: new Map(),
      refreshToken: 1,
      showThumbnails: false,
      onSnapshotMembershipChange,
    });

    await screen.findByText('Rank 31');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reloads when the token changes immediately after mount', async () => {
    const initial = deferred<Response>();
    let initialSignal: AbortSignal | null | undefined;
    fetchMock.mockImplementationOnce((_input: RequestInfo | URL, init?: RequestInit) => {
      initialSignal = init?.signal;
      return initial.promise;
    });
    const { rerender, onSnapshotMembershipChange } = renderCard();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const live = deferred<Response>();
    fetchMock.mockReturnValueOnce(live.promise);
    await rerender({
      serverTodayDate: TODAY,
      liveLastSeen: new Map(),
      refreshToken: 1,
      showThumbnails: false,
      onSnapshotMembershipChange,
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(initialSignal?.aborted).toBe(true);

    live.resolve(response(makeRows(30)));
    await screen.findByText('Rank 1');

    initial.resolve(response([]));
    await Promise.resolve();
    await Promise.resolve();

    expect(screen.queryByText('dashboard.speciesFrequency.empty.title')).not.toBeInTheDocument();
  });

  it('coalesces live refresh tokens and runs one trailing reload', async () => {
    const initial = deferred<Response>();
    const live = deferred<Response>();
    const trailing = deferred<Response>();
    let liveSignal: AbortSignal | null | undefined;

    fetchMock
      .mockReturnValueOnce(initial.promise)
      .mockImplementationOnce((_input: RequestInfo | URL, init?: RequestInit) => {
        liveSignal = init?.signal;
        return live.promise;
      })
      .mockReturnValueOnce(trailing.promise);

    const { rerender, onSnapshotMembershipChange } = renderCard();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const props = {
      serverTodayDate: TODAY,
      liveLastSeen: new Map<string, number>(),
      showThumbnails: false,
      onSnapshotMembershipChange,
    };

    await rerender({ ...props, refreshToken: 1 });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(liveSignal?.aborted).toBe(false);

    // Two more new species arrive while the live request is running: they must
    // not abort it, only schedule the trailing reload.
    await rerender({ ...props, refreshToken: 2 });
    await rerender({ ...props, refreshToken: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(liveSignal?.aborted).toBe(false);

    live.resolve(response(makeRows(30)));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    trailing.resolve(response(makeRows(31)));
    await screen.findByText('Rank 31');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    initial.resolve(response([]));
    await Promise.resolve();
    await Promise.resolve();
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

/**
 * DailySummaryCard scopes its --heatmap-color-* palette to its own card, so
 * SpeciesFrequencyCard mirrors the steps it needs. jsdom does not resolve CSS
 * custom properties, so this test reads both Svelte sources and asserts the
 * mirrored values, tier mapping and text colours stay identical.
 */
describe('heatmap palette parity with DailySummaryCard', () => {
  const selectors = {
    dailySummary: {
      light: '.daily-summary-card',
      dark: ":global([data-theme='dark']) .daily-summary-card",
    },
    speciesFrequency: {
      light: '.species-frequency-live',
      dark: ":global([data-theme='dark']) .species-frequency-live",
    },
  } as const;

  const dailyPalette = (theme: ThemeName) =>
    paletteSteps(dailySummarySource, selectors.dailySummary[theme]);
  const speciesPalette = (theme: ThemeName) =>
    paletteSteps(speciesFrequencySource, selectors.speciesFrequency[theme]);

  it.each(['light', 'dark'] as const)(
    'mirrors only palette steps DailySummaryCard defines in the %s theme',
    theme => {
      const daily = dailyPalette(theme);
      const species = speciesPalette(theme);

      expect(species.size).toBeGreaterThan(0);
      for (const [index, value] of species) {
        expect(daily.get(index), `${theme} --heatmap-color-${index}`).toBe(value);
      }
    }
  );

  it.each(['light', 'dark'] as const)(
    'maps every live tier to DailySummaryCard’s palette step in the %s theme',
    theme => {
      const daily = dailyPalette(theme);
      const species = speciesPalette(theme);

      for (let tier = 0; tier < 5; tier++) {
        const index = tierPaletteIndex(speciesFrequencySource, tier, theme);
        expect(
          species.get(index),
          `tier ${tier} uses ${theme} --heatmap-color-${index}`
        ).toBeDefined();
        expect(species.get(index)).toBe(daily.get(index));
      }
    }
  );

  it.each(['light', 'dark'] as const)(
    'uses DailySummaryCard’s text colour for every live tier in the %s theme',
    theme => {
      for (let tier = 0; tier < 5; tier++) {
        const index = tierPaletteIndex(speciesFrequencySource, tier, theme);
        expect(tierTextColor(speciesFrequencySource, tier, theme), `tier ${tier} (${theme})`).toBe(
          dailySummaryTextColor(index, theme)
        );
      }
    }
  );
});

/**
 * Half-width rows resolve the shared --heatmap-color-* tier variables through
 * their group scope, so the blue base palette stays untouched. jsdom cannot
 * resolve custom properties, so these tests read the Svelte source directly.
 */
describe('half-width group palettes', () => {
  const groupSelectors = {
    ratherRare: {
      light: '.species-frequency-half .species-live-group-ratherRare',
      dark: ":global([data-theme='dark']) .species-frequency-half .species-live-group-ratherRare",
    },
    rare: {
      light: '.species-frequency-half .species-live-group-rare',
      dark: ":global([data-theme='dark']) .species-frequency-half .species-live-group-rare",
    },
  } as const;

  const ochre: Record<ThemeName, Map<number, string>> = {
    light: new Map<number, string>([
      [2, '#f2e8d0'],
      [3, '#e6d1a0'],
      [7, '#a36b0a'],
      [8, '#865a0f'],
      [9, '#5b3b0b'],
    ]),
    dark: new Map<number, string>([
      [2, '#8a5915'],
      [3, '#a06d1a'],
      [7, '#debd7c'],
      [8, '#e8d5a8'],
      [9, '#f1e7cc'],
    ]),
  };
  const burgundy: Record<ThemeName, Map<number, string>> = {
    light: new Map<number, string>([
      [2, '#efd3db'],
      [3, '#e0a6b8'],
      [7, '#9e2046'],
      [8, '#7d183a'],
      [9, '#56102a'],
    ]),
    dark: new Map<number, string>([
      [2, '#851941'],
      [3, '#9b2049'],
      [7, '#d8829a'],
      [8, '#e3acbb'],
      [9, '#eecfd7'],
    ]),
  };

  it.each(['light', 'dark'] as const)(
    'uses the earthy ochre ramp for occasional species in the %s theme',
    theme => {
      expect(paletteSteps(speciesFrequencySource, groupSelectors.ratherRare[theme])).toEqual(
        ochre[theme]
      );
    }
  );

  it.each(['light', 'dark'] as const)(
    'uses the burgundy ramp for rare species in the %s theme',
    theme => {
      expect(paletteSteps(speciesFrequencySource, groupSelectors.rare[theme])).toEqual(
        burgundy[theme]
      );
    }
  );

  it('keeps the base blue palette unchanged so full width is unaffected', () => {
    expect(paletteSteps(speciesFrequencySource, '.species-frequency-live')).toEqual(
      new Map<number, string>([
        [2, '#ccebf6'],
        [3, '#99d7ed'],
        [7, '#0077be'],
        [8, '#005595'],
        [9, '#003366'],
      ])
    );
    expect(
      paletteSteps(speciesFrequencySource, ":global([data-theme='dark']) .species-frequency-live")
    ).toEqual(
      new Map<number, string>([
        [2, '#0e7490'],
        [3, '#0891b2'],
        [7, '#60a5fa'],
        [8, '#93c5fd'],
        [9, '#bfdbfe'],
      ])
    );
  });
});
