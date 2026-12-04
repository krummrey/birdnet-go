import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import DashboardEditMode from './DashboardEditMode.svelte';
import { unsavedChanges, type NavigationTarget } from '$lib/stores/unsavedChanges.svelte';
import type { DashboardLayout } from '$lib/stores/settings';
import { api } from '$lib/utils/api';

// Date changes on the dashboard are query-only, so the guard only sees path changes.
const FROM: NavigationTarget = { path: ['', 'ui', 'dashboard'].join('/'), search: '' };
const TO: NavigationTarget = { path: ['', 'ui', 'detections'].join('/'), search: '' };

const layout: DashboardLayout = {
  elements: [
    { id: 'daily-summary-0', type: 'daily-summary', enabled: true },
    { id: 'detections-grid-0', type: 'detections-grid', enabled: true },
  ],
};

const renderElement = createRawSnippet(() => ({ render: () => '<div>element</div>' }));

describe('DashboardEditMode unsaved-changes guard', () => {
  afterEach(() => {
    cleanup();
    unsavedChanges.resetForTesting();
    vi.restoreAllMocks();
  });

  function renderEditing() {
    const onEditModeChange = vi.fn();
    render(DashboardEditMode, {
      props: { layout, editMode: true, onLayoutChange: vi.fn(), onEditModeChange, renderElement },
    });
    return { onEditModeChange };
  }

  it('does not block an untouched edit session', () => {
    renderEditing();

    expect(unsavedChanges.blocks(TO, FROM)).toBe(false);
  });

  it('blocks once an element is hidden', async () => {
    renderEditing();

    const [hide] = screen.getAllByRole('button', { name: 'dashboard.editMode.hideElement' });
    await fireEvent.click(hide);

    expect(unsavedChanges.blocks(TO, FROM)).toBe(true);
  });

  it('adds the species-frequency element to the add menu', async () => {
    renderEditing();

    await fireEvent.click(screen.getByRole('button', { name: 'dashboard.editMode.addElement' }));
    expect(
      screen.getByRole('button', { name: 'dashboard.elements.speciesFrequency' })
    ).toBeInTheDocument();
  });

  it('shows the settings cogwheel for the species-frequency element', async () => {
    const speciesFrequencyLayout: DashboardLayout = {
      elements: [{ id: 'species-frequency-0', type: 'species-frequency', enabled: true }],
    };
    const renderSettings = createRawSnippet(() => ({
      render: () => '<div>species-frequency settings</div>',
    }));

    render(DashboardEditMode, {
      props: {
        layout: speciesFrequencyLayout,
        editMode: true,
        onLayoutChange: vi.fn(),
        onEditModeChange: vi.fn(),
        renderElement,
        renderSettings,
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'dashboard.editMode.settings' }));

    expect(screen.getByText('species-frequency settings')).toBeInTheDocument();
  });

  it('saves the species-frequency config with the dashboard layout', async () => {
    const speciesFrequencyLayout: DashboardLayout = {
      elements: [
        {
          id: 'species-frequency-0',
          type: 'species-frequency',
          enabled: true,
          speciesFrequency: { visibleCount: 6 },
        },
      ],
    };
    const patch = vi.spyOn(api, 'patch').mockResolvedValue(undefined);
    const onLayoutChange = vi.fn();

    render(DashboardEditMode, {
      props: {
        layout: speciesFrequencyLayout,
        editMode: true,
        onLayoutChange,
        onEditModeChange: vi.fn(),
        renderElement,
      },
    });

    await fireEvent.click(screen.getByRole('button', { name: 'dashboard.editMode.save' }));

    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith('/api/v2/settings/dashboard', {
      layout: {
        elements: [
          {
            id: 'species-frequency-0',
            type: 'species-frequency',
            enabled: true,
            width: 'full',
            speciesFrequency: { visibleCount: 6 },
          },
        ],
      },
    });
    expect(onLayoutChange).toHaveBeenCalledWith({
      elements: [
        {
          id: 'species-frequency-0',
          type: 'species-frequency',
          enabled: true,
          width: 'full',
          speciesFrequency: { visibleCount: 6 },
        },
      ],
    });
  });

  it('does not block outside edit mode', () => {
    render(DashboardEditMode, {
      props: {
        layout,
        editMode: false,
        onLayoutChange: vi.fn(),
        onEditModeChange: vi.fn(),
        renderElement,
      },
    });

    expect(unsavedChanges.blocks(TO, FROM)).toBe(false);
  });

  it('stops blocking after Cancel', async () => {
    renderEditing();
    const [hide] = screen.getAllByRole('button', { name: 'dashboard.editMode.hideElement' });
    await fireEvent.click(hide);

    await fireEvent.click(screen.getByRole('button', { name: 'dashboard.editMode.cancel' }));

    expect(unsavedChanges.blocks(TO, FROM)).toBe(false);
  });
});
