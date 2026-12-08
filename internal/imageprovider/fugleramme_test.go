package imageprovider

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tphakala/birdnet-go/internal/errors"
)

// writeFuglerammeFixture creates a thumbnail directory with index.json and the
// image files named in it.
func writeFuglerammeFixture(t *testing.T, entries []fuglerammeIndexEntry) string {
	t.Helper()

	dir := t.TempDir()
	index, err := json.Marshal(entries)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(dir, fuglerammeIndexFile), index, 0o600))

	for _, entry := range entries {
		require.NoError(t, os.WriteFile(filepath.Join(dir, entry.Filename), pngBytes, 0o600))
	}
	return dir
}

func TestFuglerammeProviderFetch(t *testing.T) {
	t.Parallel()

	dir := writeFuglerammeFixture(t, []fuglerammeIndexEntry{
		{
			Filename: "turdus-merula.webp",
			Source:   "gould",
			URL:      "https://example.com/gould/turdus-merula",
			License:  fuglerammeLicenseName,
		},
	})

	provider, err := NewFuglerammeProvider(dir, false)
	require.NoError(t, err)

	img, err := provider.Fetch("  TURDUS merula ")
	require.NoError(t, err)
	assert.True(t, strings.HasPrefix(img.URL, "file://"), "URL should point at the local thumbnail")
	assert.True(t, strings.HasSuffix(img.URL, "/turdus-merula.webp"))
	assert.Equal(t, "  TURDUS merula ", img.ScientificName)
	assert.Equal(t, "gould", img.AuthorName)
	assert.Equal(t, "https://example.com/gould/turdus-merula", img.AuthorURL)
	assert.Equal(t, fuglerammeLicenseName, img.LicenseName)
	assert.Equal(t, fuglerammeLicenseURL, img.LicenseURL)
	assert.Equal(t, fuglerammeProviderName, img.SourceProvider)
}

func TestFuglerammeProviderFetchMissing(t *testing.T) {
	t.Parallel()

	dir := writeFuglerammeFixture(t, nil)
	provider, err := NewFuglerammeProvider(dir, false)
	require.NoError(t, err)

	for _, name := range []string{"Nonexistus fictus", "", "../../etc/passwd"} {
		_, err := provider.Fetch(name)
		assert.True(t, errors.Is(err, ErrImageNotFound), "Fetch(%q) should report ErrImageNotFound", name)
	}
}

func TestDownloadAndStore_LocalFile(t *testing.T) {
	t.Parallel()

	sourceDir := t.TempDir()
	sourcePath := filepath.Join(sourceDir, "turdus-merula.webp")
	require.NoError(t, os.WriteFile(sourcePath, pngBytes, 0o600))

	cache := NewImageFileCache(filepath.Join(t.TempDir(), "cache"))
	imageURL := (&url.URL{Scheme: "file", Path: sourcePath}).String()

	storedPath, contentType, err := cache.DownloadAndStore(t.Context(), fuglerammeProviderName, "Turdus merula", imageURL)
	require.NoError(t, err)
	assert.Equal(t, "image/png", contentType)

	stored, err := os.ReadFile(storedPath)
	require.NoError(t, err)
	assert.Equal(t, pngBytes, stored)
}

func TestLocalImagePathRejectsNonImageExtensions(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "secret.txt")
	imageURL := (&url.URL{Scheme: "file", Path: path}).String()

	_, ok := localImagePath(imageURL)
	assert.False(t, ok)
}
