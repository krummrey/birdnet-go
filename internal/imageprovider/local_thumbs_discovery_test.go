package imageprovider

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/tphakala/birdnet-go/internal/conf"
	"github.com/tphakala/birdnet-go/internal/conf/conftest"
)

func TestNormalizeLocalProviderName(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		in   string
		want string
	}{
		{name: "simple", in: "janky", want: "janky"},
		{name: "mixed case", in: "Janky", want: "janky"},
		{name: "spaces", in: "My Art", want: "my-art"},
		{name: "underscore", in: "bird_photos", want: "bird-photos"},
		{name: "symbols", in: "  ~Birds!!2026~  ", want: "birds-2026"},
		{name: "empty", in: "   ", want: ""},
		{name: "only symbols", in: "!!!", want: ""},
		{name: "max length", in: strings.Repeat("a", 60), want: strings.Repeat("a", 50)},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			assert.Equal(t, tt.want, NormalizeLocalProviderName(tt.in))
		})
	}
}

func TestDiscoverLocalThumbsProviders(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	makeProvider := func(dirName string, withIndex bool) {
		dir := filepath.Join(root, dirName)
		require.NoError(t, os.MkdirAll(dir, 0o755))
		if withIndex {
			require.NoError(t, os.WriteFile(filepath.Join(dir, localThumbsIndexFile), []byte("[]"), 0o600))
		}
	}

	makeProvider("Janky", true)
	makeProvider("My Art", true)
	makeProvider("no-index", false)
	makeProvider(".hidden", true)
	makeProvider("auto", true)
	makeProvider("Bird_Photos", true)
	makeProvider("bird-photos", true)
	require.NoError(t, os.WriteFile(filepath.Join(root, "stray.txt"), []byte("x"), 0o600))

	providers := DiscoverLocalThumbsProviders(root)

	assert.Equal(t, map[string]string{
		"janky":       filepath.Join(root, "Janky"),
		"my-art":      filepath.Join(root, "My Art"),
		"bird-photos": filepath.Join(root, "Bird_Photos"),
	}, providers)
}

func TestDiscoverLocalThumbsProvidersMissingRoot(t *testing.T) {
	t.Parallel()
	assert.Empty(t, DiscoverLocalThumbsProviders(filepath.Join(t.TempDir(), "does-not-exist")))
}

type staticImageProvider struct {
	url string
}

func (p staticImageProvider) Fetch(scientificName string) (BirdImage, error) {
	return BirdImage{
		URL:            p.url,
		ScientificName: scientificName,
		SourceProvider: "static",
	}, nil
}

func TestActiveProviderCacheHotSwitch(t *testing.T) {
	t.Parallel()

	defaultCache := InitCache("avicommons", staticImageProvider{url: "https://example.invalid/a.jpg"}, nil, nil)
	localCache := InitCache("janky", staticImageProvider{url: "file:///tmp/janky.webp"}, nil, nil)
	t.Cleanup(func() {
		require.NoError(t, defaultCache.Close())
		require.NoError(t, localCache.Close())
	})

	registry := NewImageProviderRegistry()
	require.NoError(t, registry.Register("avicommons", defaultCache))
	require.NoError(t, registry.Register("janky", localCache))
	defaultCache.SetRegistry(registry)
	localCache.SetRegistry(registry)

	assert.Same(t, defaultCache, defaultCache.activeProviderCache())

	defaultCache.SetPreferredProvider("janky")
	assert.Same(t, localCache, defaultCache.activeProviderCache())

	// Auto/empty/missing preferences fall back to the default cache.
	defaultCache.SetPreferredProvider("auto")
	assert.Same(t, defaultCache, defaultCache.activeProviderCache())
	defaultCache.SetPreferredProvider("")
	assert.Same(t, defaultCache, defaultCache.activeProviderCache())
	defaultCache.SetPreferredProvider("missing")
	assert.Same(t, defaultCache, defaultCache.activeProviderCache())

	// Preference is case-insensitive and can switch back.
	defaultCache.SetPreferredProvider("Janky")
	assert.Same(t, localCache, defaultCache.activeProviderCache())
	defaultCache.SetPreferredProvider("avicommons")
	assert.Same(t, defaultCache, defaultCache.activeProviderCache())

	// Auto resolves to the canonical default provider even when the hub cache
	// was selected for another provider at startup.
	localCache.SetPreferredProvider("auto")
	assert.Same(t, defaultCache, localCache.activeProviderCache())
	localCache.SetPreferredProvider("")
	assert.Same(t, defaultCache, localCache.activeProviderCache())
	localCache.SetPreferredProvider("janky")
	assert.Same(t, localCache, localCache.activeProviderCache())

	// Provider names are normalized like discovered folder names.
	defaultCache.SetPreferredProvider("My Art")
	assert.Equal(t, "my-art", defaultCache.preferredProviderName())
}

func TestGetFallbackCachedWithLocalActive(t *testing.T) {
	previousSettings := conf.GetSettings()
	t.Cleanup(func() { conftest.SetTestSettings(previousSettings) })
	settings := conftest.GetTestSettings()
	settings.Realtime.Dashboard.Thumbnails.FallbackPolicy = fallbackPolicyAll
	conftest.SetTestSettings(settings)

	localDir := writeLocalThumbsFixture(t, []localThumbsIndexEntry{{Filename: "turdus-merula.webp"}})
	localProvider, err := NewLocalThumbsProvider("janky", localDir)
	require.NoError(t, err)
	localCache := InitCache("janky", localProvider, nil, nil)
	fallbackCache := InitCache("avicommons", staticImageProvider{url: "file:///tmp/fallback.webp"}, nil, nil)
	t.Cleanup(func() {
		require.NoError(t, localCache.Close())
		require.NoError(t, fallbackCache.Close())
	})

	registry := NewImageProviderRegistry()
	require.NoError(t, registry.Register("janky", localCache))
	require.NoError(t, registry.Register("avicommons", fallbackCache))
	localCache.SetRegistry(registry)
	fallbackCache.SetRegistry(registry)
	localCache.SetPreferredProvider("janky")

	require.True(t, localCache.FallbackEnabled())
	_, found, exhausted := localCache.GetFallbackCached("Nonexistus fictus")
	assert.False(t, found)
	assert.False(t, exhausted)

	_, err = fallbackCache.Get("Nonexistus fictus")
	require.NoError(t, err)

	img, found, exhausted := localCache.GetFallbackCached("Nonexistus fictus")
	require.True(t, found)
	assert.False(t, exhausted)
	assert.Equal(t, "file:///tmp/fallback.webp", img.URL)

	// The local provider still resolves its own file by name when a fallback
	// chain lands on it while another provider is active.
	_, path, found, local, err := localCache.GetLocalImageForProvider("janky", "Turdus merula")
	require.NoError(t, err)
	require.True(t, local)
	require.True(t, found)
	assert.Equal(t, filepath.Join(localDir, "turdus-merula.webp"), path)
}
