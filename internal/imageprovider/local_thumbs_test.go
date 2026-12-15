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

// writeLocalThumbsFixture creates a thumbnail directory with index.json and the
// image files named in it.
func writeLocalThumbsFixture(t *testing.T, entries []localThumbsIndexEntry) string {
	t.Helper()

	dir := t.TempDir()
	index, err := json.Marshal(entries)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(dir, localThumbsIndexFile), index, 0o600))

	for _, entry := range entries {
		require.NoError(t, os.WriteFile(filepath.Join(dir, entry.Filename), webpBytes, 0o600))
	}
	return dir
}

func TestDownloadAndStore_LocalFile(t *testing.T) {
	t.Parallel()

	sourceDir := t.TempDir()
	sourcePath := filepath.Join(sourceDir, "turdus-merula.webp")
	require.NoError(t, os.WriteFile(sourcePath, webpBytes, 0o600))

	cache := NewImageFileCache(filepath.Join(t.TempDir(), "cache"))

	storedPath, contentType, err := cache.DownloadAndStore(t.Context(), "fugleramme", "Turdus merula", localThumbsFileURL(sourcePath))
	require.NoError(t, err)
	assert.Equal(t, "image/webp", contentType)

	stored, err := os.ReadFile(storedPath)
	require.NoError(t, err)
	assert.Equal(t, webpBytes, stored)
}

func TestLocalImagePathRejectsNonImageExtensions(t *testing.T) {
	t.Parallel()

	_, ok := localImagePath(localThumbsFileURL(filepath.Join(t.TempDir(), "secret.txt")))
	assert.False(t, ok)
}

// A name that would escape the thumbnail directory must never be served, even
// when a file of that name exists beside it.
func TestLocalThumbsProviderRejectsEscapingNames(t *testing.T) {
	t.Parallel()

	parent := t.TempDir()
	dir := filepath.Join(parent, "thumbs")
	require.NoError(t, os.Mkdir(dir, 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(parent, "secret.webp"), webpBytes, 0o600))

	provider, err := NewLocalThumbsProvider("janky", dir)
	require.NoError(t, err)

	for _, name := range []string{"../secret", "..", "a/b"} {
		_, err := provider.Fetch(name)
		require.ErrorIs(t, err, ErrImageNotFound, "Fetch(%q) must not escape the directory", name)
	}
}

func TestPublicImageURL(t *testing.T) {
	t.Parallel()

	fileURL := localThumbsFileURL(filepath.Join(t.TempDir(), "a.webp"))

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

// TestLocalThumbsProviderLocalImagePath pins the lookup the image proxy uses to
// serve thumbnails straight from the provider directory.
func TestLocalThumbsProviderLocalImagePath(t *testing.T) {
	t.Parallel()

	dir := writeLocalThumbsFixture(t, []localThumbsIndexEntry{
		{
			Filename: "turdus-merula.webp",
			Source:   "Janky",
			URL:      "https://example.com/janky/turdus-merula",
			License:  "CC BY 4.0",
		},
	})
	provider, err := NewLocalThumbsProvider("janky", dir)
	require.NoError(t, err)

	img, path, ok, err := provider.LocalImagePath("Turdus merula")
	require.NoError(t, err)
	require.True(t, ok)
	assert.Equal(t, filepath.Join(dir, "turdus-merula.webp"), path)
	assert.Equal(t, "Turdus merula", img.ScientificName)
	assert.Equal(t, "janky", img.SourceProvider)
	assert.Equal(t, "Janky", img.AuthorName)
	assert.Equal(t, "https://example.com/janky/turdus-merula", img.AuthorURL)
	assert.Equal(t, "CC BY 4.0", img.LicenseName)
	assert.Equal(t, "https://creativecommons.org/licenses/by/4.0/", img.LicenseURL)

	_, _, ok, err = provider.LocalImagePath("Nonexistus fictus")
	require.NoError(t, err)
	assert.False(t, ok, "a species without a file must report a miss")

	_, _, ok, err = provider.LocalImagePath("../secret")
	require.NoError(t, err)
	assert.False(t, ok, "an escaping name must not resolve")
}

// TestLocalThumbsProviderLegacyLicenseFallback pins that a provider named
// fugleramme keeps the shared artwork license for files without an index entry.
func TestLocalThumbsProviderLegacyLicenseFallback(t *testing.T) {
	t.Parallel()

	dir := writeLocalThumbsFixture(t, nil)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "turdus-merula.webp"), webpBytes, 0o600))
	provider, err := NewLocalThumbsProvider("fugleramme", dir)
	require.NoError(t, err)

	img, path, ok, err := provider.LocalImagePath("Turdus merula")
	require.NoError(t, err)
	require.True(t, ok)
	assert.Equal(t, filepath.Join(dir, "turdus-merula.webp"), path)
	assert.Equal(t, "CC BY-SA 4.0", img.LicenseName)
	assert.Equal(t, "https://creativecommons.org/licenses/by-sa/4.0/", img.LicenseURL)

	generic, err := NewLocalThumbsProvider("janky", dir)
	require.NoError(t, err)
	img, _, ok, err = generic.LocalImagePath("Turdus merula")
	require.NoError(t, err)
	require.True(t, ok)
	assert.Empty(t, img.LicenseName)
	assert.Empty(t, img.LicenseURL)
}

// TestBirdImageCacheLocalProvider pins that a local provider is recognised and
// resolves its file without going through the cache.
func TestBirdImageCacheLocalProvider(t *testing.T) {
	t.Parallel()

	dir := writeLocalThumbsFixture(t, []localThumbsIndexEntry{{Filename: "turdus-merula.webp"}})
	provider, err := NewLocalThumbsProvider("janky", dir)
	require.NoError(t, err)

	cache := &BirdImageCache{providerName: "janky"}
	cache.SetImageProvider(provider)

	img, path, found, local, err := cache.GetLocalImage("Turdus merula")
	require.NoError(t, err)
	require.True(t, local)
	require.True(t, found)
	assert.Equal(t, filepath.Join(dir, "turdus-merula.webp"), path)
	assert.Equal(t, "janky", img.SourceProvider)
}

func TestBirdImageCacheNonLocalProvider(t *testing.T) {
	t.Parallel()

	cache := &BirdImageCache{providerName: wikiProviderName}
	cache.SetImageProvider(stubRemoteProvider{})

	_, _, _, local, err := cache.GetLocalImage("Turdus merula")
	require.NoError(t, err)
	assert.False(t, local)
}

// TestBirdImageCacheDoesNotCopyLocalProviderImages pins that local thumbnails
// are not duplicated into the image file cache.
func TestBirdImageCacheDoesNotCopyLocalProviderImages(t *testing.T) {
	t.Parallel()

	dir := writeLocalThumbsFixture(t, []localThumbsIndexEntry{{Filename: "turdus-merula.webp"}})
	provider, err := NewLocalThumbsProvider("janky", dir)
	require.NoError(t, err)

	cache := InitCache("janky", provider, nil, nil)
	t.Cleanup(func() { _ = cache.Close() })

	img, err := cache.Get("Turdus merula")
	require.NoError(t, err)
	cache.downloadImageToFileCache("Turdus merula", &img)

	path, _, _, err := cache.GetFileCache().Get("janky", "Turdus merula")
	require.NoError(t, err)
	assert.Empty(t, path, "local provider thumbnails must not be copied into the file cache")
}

// stubRemoteProvider is a non-local ImageProvider for the provider-type tests.
type stubRemoteProvider struct{}

func (stubRemoteProvider) Fetch(string) (BirdImage, error) {
	return BirdImage{}, ErrImageNotFound
}
