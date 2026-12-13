package imageprovider

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestFuglerammeProviderFetch(t *testing.T) {
	t.Parallel()

	dir := writeLocalThumbsFixture(t, []localThumbsIndexEntry{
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
	assert.Equal(t, localThumbsFileURL(filepath.Join(dir, "turdus-merula.webp")), img.URL)
	assert.Equal(t, "  TURDUS merula ", img.ScientificName)
	assert.Equal(t, "gould", img.AuthorName)
	assert.Equal(t, "https://example.com/gould/turdus-merula", img.AuthorURL)
	assert.Equal(t, fuglerammeLicenseName, img.LicenseName)
	assert.Equal(t, fuglerammeLicenseURL, img.LicenseURL)
	assert.Equal(t, fuglerammeProviderName, img.SourceProvider)
}

func TestFuglerammeProviderFetchMissing(t *testing.T) {
	t.Parallel()

	dir := writeLocalThumbsFixture(t, nil)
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
	require.NoError(t, os.WriteFile(filepath.Join(dir, localThumbsIndexFile), []byte("{not json"), 0o600))

	_, err := NewFuglerammeProvider(dir)
	require.Error(t, err)
}

// A thumbnail copied in without an index entry is served with the artwork's
// shared license rather than an empty one.
func TestFuglerammeProviderUnindexedFileFallsBackToLicense(t *testing.T) {
	t.Parallel()

	dir := writeLocalThumbsFixture(t, nil)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "turdus-merula.webp"), webpBytes, 0o600))

	provider, err := NewFuglerammeProvider(dir)
	require.NoError(t, err)

	img, err := provider.Fetch("Turdus merula")
	require.NoError(t, err)
	assert.Equal(t, fuglerammeLicenseName, img.LicenseName)
	assert.Equal(t, fuglerammeLicenseURL, img.LicenseURL)
	assert.Empty(t, img.AuthorName)
}

// An index entry with its own license is honoured instead of the constant.
func TestFuglerammeProviderUsesEntryLicense(t *testing.T) {
	t.Parallel()

	dir := writeLocalThumbsFixture(t, []localThumbsIndexEntry{
		{Filename: "turdus-merula.webp", Source: "gould", License: "CC0 1.0"},
	})

	provider, err := NewFuglerammeProvider(dir)
	require.NoError(t, err)

	img, err := provider.Fetch("Turdus merula")
	require.NoError(t, err)
	assert.Equal(t, "CC0 1.0", img.LicenseName)
	assert.Empty(t, img.LicenseURL, "a different license must not link the fallback license")
}
