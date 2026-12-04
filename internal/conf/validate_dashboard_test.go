package conf

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func dashboardWithElementType(elementType string) *Dashboard {
	return &Dashboard{
		Layout: DashboardLayout{
			Elements: []DashboardElement{
				{
					ID:      "element-0",
					Type:    elementType,
					Enabled: true,
				},
			},
		},
	}
}

func TestValidateDashboardSettingsAllowsSpeciesFrequency(t *testing.T) {
	t.Parallel()

	require.NoError(t, validateDashboardSettings(dashboardWithElementType("species-frequency")))
}

func TestValidateDashboardSettingsAcceptsSpeciesFrequencyVisibleCounts(t *testing.T) {
	t.Parallel()

	for _, count := range []int{0, 6, 8, 12} {
		dashboard := dashboardWithElementType("species-frequency")
		dashboard.Layout.Elements[0].SpeciesFrequency = &SpeciesFrequencyConfig{VisibleCount: count}

		require.NoError(t, validateDashboardSettings(dashboard), "count %d", count)
		require.Equal(t, count, dashboard.Layout.Elements[0].SpeciesFrequency.VisibleCount,
			"valid count %d must not be changed", count)
	}
}

func TestValidateDashboardSettingsResetsInvalidSpeciesFrequencyVisibleCount(t *testing.T) {
	t.Parallel()

	dashboard := dashboardWithElementType("species-frequency")
	dashboard.Layout.Elements[0].SpeciesFrequency = &SpeciesFrequencyConfig{VisibleCount: 7}

	require.NoError(t, validateDashboardSettings(dashboard))
	require.Equal(t, speciesFrequencyVisibleCountDefault,
		dashboard.Layout.Elements[0].SpeciesFrequency.VisibleCount)
}

func TestValidateDashboardSettingsRejectsUnknownElementType(t *testing.T) {
	t.Parallel()

	require.Error(t, validateDashboardSettings(dashboardWithElementType("not-a-dashboard-element")))
}
