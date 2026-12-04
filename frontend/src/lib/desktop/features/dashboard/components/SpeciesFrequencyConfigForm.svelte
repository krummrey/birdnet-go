<!--
  Configuration form for the Species Frequency dashboard element.
  @component
-->
<script lang="ts">
  import SelectField from '$lib/desktop/components/forms/SelectField.svelte';
  import { t } from '$lib/i18n';
  import { generateId } from '$lib/utils/uuid';
  import {
    DEFAULT_SPECIES_FREQUENCY_VISIBLE_COUNT,
    SPECIES_FREQUENCY_VISIBLE_COUNTS,
    type SpeciesFrequencyConfig,
    type SpeciesFrequencyVisibleCount,
  } from '$lib/stores/settings';

  // Stored configs can omit visibleCount, and the backend accepts 0 as
  // "use the default"; both must display as the default count.
  type StoredSpeciesFrequencyConfig = { visibleCount?: number };

  interface Props {
    config: SpeciesFrequencyConfig | StoredSpeciesFrequencyConfig;
    onUpdate: (_config: SpeciesFrequencyConfig) => void;
  }

  let { config, onUpdate }: Props = $props();

  const fieldId = generateId('species-frequency-visible-count');
  const options = SPECIES_FREQUENCY_VISIBLE_COUNTS.map(value => ({
    value: String(value),
    label: String(value),
  }));

  function resolveVisibleCount(value: number | undefined): SpeciesFrequencyVisibleCount {
    return (
      SPECIES_FREQUENCY_VISIBLE_COUNTS.find(count => count === value) ??
      DEFAULT_SPECIES_FREQUENCY_VISIBLE_COUNT
    );
  }

  const displayedVisibleCount = $derived(resolveVisibleCount(config.visibleCount));

  function handleChange(value: string): void {
    onUpdate({ ...config, visibleCount: resolveVisibleCount(Number(value)) });
  }
</script>

<div class="space-y-4">
  <SelectField
    id={fieldId}
    label={t('dashboard.speciesFrequency.visibleCount.label')}
    value={String(displayedVisibleCount)}
    {options}
    helpText={t('dashboard.speciesFrequency.visibleCount.helpText')}
    onchange={handleChange}
  />
</div>
