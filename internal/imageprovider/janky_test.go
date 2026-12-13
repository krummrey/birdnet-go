package imageprovider

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/tphakala/birdnet-go/internal/conf"
)

// The Janky provider serves the same directory format as the Fugleramme one but
// reports itself as "janky" and claims no shared license.
func TestJankyProviderFetch(t *testing.T) {
	t.Parallel()

	dir := writeLocalThumbsFixture(t, []localThumbsIndexEntry{
		{
			Filename: "turdus-merula.webp",
			Source:   "Janky",
			URL:      "https://example.com/janky/turdus-merula",
		},
	})

	provider, err := NewJankyProvider(dir)
	require.NoError(t, err)

	img, err := provider.Fetch("Turdus merula")
	require.NoError(t, err)
	assert.Equal(t, localThumbsFileURL(filepath.Join(dir, "turdus-merula.webp")), img.URL)
	assert.Equal(t, "Janky", img.AuthorName)
	assert.Equal(t, "https://example.com/janky/turdus-merula", img.AuthorURL)
	assert.Empty(t, img.LicenseName, "Janky artwork has no shared license")
	assert.Empty(t, img.LicenseURL, "Janky must not link the Fugleramme license")
	assert.Equal(t, jankyProviderName, img.SourceProvider)
}

// An index entry that names its own license is honoured.
func TestJankyProviderUsesEntryLicense(t *testing.T) {
	t.Parallel()

	dir := writeLocalThumbsFixture(t, []localThumbsIndexEntry{
		{Filename: "turdus-merula.webp", Source: "Janky", License: "CC0 1.0"},
	})

	provider, err := NewJankyProvider(dir)
	require.NoError(t, err)

	img, err := provider.Fetch("Turdus merula")
	require.NoError(t, err)
	assert.Equal(t, "CC0 1.0", img.LicenseName)
	assert.Empty(t, img.LicenseURL)
}

// A missing index leaves an empty provider instead of failing provider creation.
func TestJankyProviderMissingIndex(t *testing.T) {
	t.Parallel()

	provider, err := NewJankyProvider(t.TempDir())
	require.NoError(t, err)

	_, err = provider.Fetch("Turdus merula")
	require.ErrorIs(t, err, ErrImageNotFound)
}

// An empty configured directory selects the shared default directory.
func TestNewJankyProviderDefaultsToConfiguredDir(t *testing.T) {
	t.Parallel()

	provider, err := NewJankyProvider("")
	require.NoError(t, err)

	want, err := filepath.Abs(conf.DefaultJankyThumbsDir)
	require.NoError(t, err)
	assert.Equal(t, want, provider.dir)
}
