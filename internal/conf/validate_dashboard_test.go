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

func TestValidateDashboardSettingsRejectsUnknownElementType(t *testing.T) {
	t.Parallel()

	require.Error(t, validateDashboardSettings(dashboardWithElementType("not-a-dashboard-element")))
}
