package imageprovider

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// webpBytes is the smallest byte sequence http.DetectContentType recognises as
// WebP, so fixtures match the extension they are stored under.
var webpBytes = []byte("RIFF\x00\x00\x00\x00WEBPVP8 ")

// writeFuglerammeFixture creates a thumbnail directory with index.json and the
// image files named in it.
func writeFuglerammeFixture(t *testing.T, entries []fuglerammeIndexEntry) string {
	t.Helper()

	dir := t.TempDir()
	index, err := json.Marshal(entries)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(dir, fuglerammeIndexFile), index, 0o600))

	for _, entry := range entries {
		require.NoError(t, os.WriteFile(filepath.Join(dir, entry.Filename), webpBytes, 0o600))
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

	provider, err := NewFuglerammeProvider(dir)
	require.NoError(t, err)

	img, err := provider.Fetch("  TURDUS merula ")
	require.NoError(t, err)
	assert.Equal(t, fuglerammeFileURL(filepath.Join(dir, "turdus-merula.webp")), img.URL)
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
	provider, err := NewFuglerammeProvider(dir)
	require.NoError(t, err)

	for _, name := range []string{"Nonexistus fictus", "", "../../etc/passwd"} {
		_, err := provider.Fetch(name)
		require.ErrorIs(t, err, ErrImageNotFound, "Fetch(%q) should report ErrImageNotFound", name)
	}
}

// A stock install has no generated thumbnails at all: an absent directory or
// index must yield an empty provider, not a startup error.
func TestFuglerammeProviderMissingIndex(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	provider, err := NewFuglerammeProvider(dir)
	require.NoError(t, err)
	assert.Empty(t, provider.entries)

	_, err = provider.Fetch("Turdus merula")
	require.ErrorIs(t, err, ErrImageNotFound)
}

// A present but malformed index is a real failure and must still be reported.
func TestFuglerammeProviderCorruptIndex(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, fuglerammeIndexFile), []byte("{not json"), 0o600))

	_, err := NewFuglerammeProvider(dir)
	require.Error(t, err)
}

// A thumbnail copied in without an index entry is served with the artwork's
// shared license rather than an empty one.
func TestFuglerammeProviderUnindexedFileFallsBackToLicense(t *testing.T) {
	t.Parallel()

	dir := writeFuglerammeFixture(t, nil)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "turdus-merula.webp"), webpBytes, 0o600))

	provider, err := NewFuglerammeProvider(dir)
	require.NoError(t, err)

	img, err := provider.Fetch("Turdus merula")
	require.NoError(t, err)
	assert.Equal(t, fuglerammeLicenseName, img.LicenseName)
	assert.Empty(t, img.AuthorName)
}

// An index entry with its own license is honoured instead of the constant.
func TestFuglerammeProviderUsesEntryLicense(t *testing.T) {
	t.Parallel()

	dir := writeFuglerammeFixture(t, []fuglerammeIndexEntry{
		{Filename: "turdus-merula.webp", Source: "gould", License: "CC0 1.0"},
	})

	provider, err := NewFuglerammeProvider(dir)
	require.NoError(t, err)

	img, err := provider.Fetch("Turdus merula")
	require.NoError(t, err)
	assert.Equal(t, "CC0 1.0", img.LicenseName)
}

func TestDownloadAndStore_LocalFile(t *testing.T) {
	t.Parallel()

	sourceDir := t.TempDir()
	sourcePath := filepath.Join(sourceDir, "turdus-merula.webp")
	require.NoError(t, os.WriteFile(sourcePath, webpBytes, 0o600))

	cache := NewImageFileCache(filepath.Join(t.TempDir(), "cache"))

	storedPath, contentType, err := cache.DownloadAndStore(t.Context(), fuglerammeProviderName, "Turdus merula", fuglerammeFileURL(sourcePath))
	require.NoError(t, err)
	assert.Equal(t, "image/webp", contentType)

	stored, err := os.ReadFile(storedPath)
	require.NoError(t, err)
	assert.Equal(t, webpBytes, stored)
}

func TestLocalImagePathRejectsNonImageExtensions(t *testing.T) {
	t.Parallel()

	_, ok := localImagePath(fuglerammeFileURL(filepath.Join(t.TempDir(), "secret.txt")))
	assert.False(t, ok)
}

func TestPublicImageURL(t *testing.T) {
	t.Parallel()

	fileURL := fuglerammeFileURL(filepath.Join(t.TempDir(), "a.webp"))

	tests := []struct {
		name string
		url  string
		want string
	}{
		{name: "https", url: "https://upload.wikimedia.org/a.webp", want: "https://upload.wikimedia.org/a.webp"},
		{name: "http", url: "http://example.com/a.jpg", want: "http://example.com/a.jpg"},
		{name: "file", url: fileURL, want: ""},
		{name: "empty", url: "", want: ""},
		{name: "relative", url: "/api/v2/media/species-image?x=1", want: ""},
		{name: "garbage", url: "::::", want: ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			assert.Equal(t, tt.want, PublicImageURL(tt.url))
		})
	}
}
