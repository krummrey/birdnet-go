package analysis

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/tphakala/birdnet-go/internal/conf"
	"github.com/tphakala/birdnet-go/internal/imageprovider"
)

func writeThumbFixture(t *testing.T, dir string, withImage bool) {
	t.Helper()
	require.NoError(t, os.MkdirAll(dir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "index.json"), []byte("[]"), 0o600))
	if withImage {
		require.NoError(t, os.WriteFile(filepath.Join(dir, "turdus-merula.webp"), []byte("RIFF\x00\x00\x00\x00WEBPVP8 "), 0o600))
	}
}

func TestRegisterLegacyLocalThumbsProviders(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	legacyFuglerammeDir := filepath.Join(t.TempDir(), "legacy-fugleramme")
	writeThumbFixture(t, legacyFuglerammeDir, true)
	legacyJankyDir := filepath.Join(t.TempDir(), "legacy-janky")
	writeThumbFixture(t, legacyJankyDir, true)
	// A discovered janky directory must win over the deprecated setting.
	writeThumbFixture(t, filepath.Join(root, "janky"), false)

	settings := &conf.Settings{}
	thumbnails := &settings.Realtime.Dashboard.Thumbnails
	thumbnails.FuglerammeThumbsDir = legacyFuglerammeDir //nolint:staticcheck // exercises deprecated config compatibility
	thumbnails.JankyThumbsDir = legacyJankyDir           //nolint:staticcheck // exercises deprecated config compatibility

	registry := imageprovider.NewImageProviderRegistry()
	t.Cleanup(func() { _ = registry.CloseAll() })
	imageprovider.RegisterLocalThumbsProviders(registry, root, nil, nil)
	registerLegacyLocalThumbsProviders(GetLogger(), registry, settings, nil, nil)

	fugleramme, ok := registry.GetCache("fugleramme")
	require.True(t, ok, "legacy Fugleramme directory must still register")
	_, path, found, local, err := fugleramme.GetLocalImage("Turdus merula")
	require.NoError(t, err)
	assert.True(t, local)
	assert.True(t, found)
	assert.Equal(t, filepath.Join(legacyFuglerammeDir, "turdus-merula.webp"), path)

	janky, ok := registry.GetCache("janky")
	require.True(t, ok)
	_, path, found, local, err = janky.GetLocalImageForProvider("janky", "Turdus merula")
	require.NoError(t, err)
	assert.True(t, local)
	assert.False(t, found, "the discovered directory must take precedence over the legacy one")
	assert.Empty(t, path)
}
