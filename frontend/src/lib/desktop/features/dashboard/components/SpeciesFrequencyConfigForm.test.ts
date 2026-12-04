import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import SpeciesFrequencyConfigForm from './SpeciesFrequencyConfigForm.svelte';
import type { SpeciesFrequencyConfig } from '$lib/stores/settings';

type StoredSpeciesFrequencyConfig = { visibleCount?: number };

describe('SpeciesFrequencyConfigForm', () => {
  afterEach(cleanup);

  function renderForm(
    config: SpeciesFrequencyConfig | StoredSpeciesFrequencyConfig = { visibleCount: 12 }
  ) {
    const onUpdate = vi.fn();
    render(SpeciesFrequencyConfigForm, { props: { config, onUpdate } });
    return { onUpdate };
  }

  function visibleCountSelect(): HTMLSelectElement {
    return screen.getByRole<HTMLSelectElement>('combobox', {
      name: 'dashboard.speciesFrequency.visibleCount.label',
    });
  }

  it('offers the three selectable species counts and shows the current one', () => {
    renderForm({ visibleCount: 8 });

    const select = visibleCountSelect();

    expect(select.value).toBe('8');
    expect(screen.getAllByRole('option').map(option => option.textContent.trim())).toEqual([
      '6',
      '8',
      '12',
    ]);
  });

  it('shows the default when visibleCount is zero', () => {
    renderForm({ visibleCount: 0 });

    expect(visibleCountSelect().value).toBe('12');
  });

  it('shows the default when visibleCount is undefined', () => {
    renderForm({ visibleCount: undefined });

    expect(visibleCountSelect().value).toBe('12');
  });

  it('shows the default when visibleCount is missing', () => {
    renderForm({});

    expect(visibleCountSelect().value).toBe('12');
  });

  it('reports the selected count without dropping the other config fields', async () => {
    const { onUpdate } = renderForm({ visibleCount: 12 });

    await fireEvent.change(visibleCountSelect(), { target: { value: '6' } });

    expect(onUpdate).toHaveBeenCalledWith({ visibleCount: 6 });
  });
});
