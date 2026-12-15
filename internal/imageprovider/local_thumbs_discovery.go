package imageprovider

import (
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/tphakala/birdnet-go/internal/datastore"
	"github.com/tphakala/birdnet-go/internal/logger"
	"github.com/tphakala/birdnet-go/internal/observability"
)

const maxLocalProviderNameLen = 50

var localProviderSlugRE = regexp.MustCompile(`[^a-z0-9]+`)

var reservedProviderNames = map[string]struct{}{
	"auto":       {},
	"wikimedia":  {},
	"avicommons": {},
}

// NormalizeLocalProviderName turns a directory name into a provider ID.
// It lowercases, replaces non-alphanumerics with hyphens, and trims hyphens.
func NormalizeLocalProviderName(name string) string {
	name = strings.ToLower(strings.TrimSpace(name))
	name = localProviderSlugRE.ReplaceAllString(name, "-")
	name = strings.Trim(name, "-")
	if len(name) > maxLocalProviderNameLen {
		name = strings.Trim(name[:maxLocalProviderNameLen], "-")
	}
	return name
}

// DiscoverLocalThumbsProviders scans root for immediate subdirectories that
// contain an index.json and returns a stable, de-duplicated list of provider
// names with their absolute directory paths.
func DiscoverLocalThumbsProviders(root string) map[string]string {
	log := GetLogger()
	providers := make(map[string]string)

	entries, err := os.ReadDir(root)
	if err != nil {
		if os.IsNotExist(err) {
			log.Debug("Local thumbnail root does not exist", logger.String("directory", root))
			return providers
		}
		log.Warn("Failed to read local thumbnail root", logger.String("directory", root), logger.Error(err))
		return providers
	}

	// Stable order so duplicate-name warnings are deterministic.
	slices.SortFunc(entries, func(a, b os.DirEntry) int {
		return strings.Compare(a.Name(), b.Name())
	})

	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dirName := entry.Name()
		if strings.HasPrefix(dirName, ".") {
			continue
		}
		id := NormalizeLocalProviderName(dirName)
		if id == "" {
			log.Warn("Skipping local thumbnail directory with unusable name", logger.String("directory_name", dirName))
			continue
		}
		if _, reserved := reservedProviderNames[id]; reserved {
			log.Warn("Skipping local thumbnail directory with reserved provider name",
				logger.String("directory_name", dirName), logger.String("provider", id))
			continue
		}
		dir := filepath.Join(root, dirName)
		indexPath := filepath.Join(dir, localThumbsIndexFile)
		info, statErr := os.Stat(indexPath)
		if statErr != nil {
			if os.IsNotExist(statErr) {
				log.Debug("Skipping local thumbnail directory without index.json",
					logger.String("directory", dir), logger.String("provider", id))
			} else {
				log.Warn("Failed to inspect local thumbnail index.json",
					logger.String("directory", dir), logger.String("provider", id), logger.Error(statErr))
			}
			continue
		}
		if info.IsDir() {
			log.Debug("Skipping local thumbnail directory with non-file index.json",
				logger.String("directory", dir), logger.String("provider", id))
			continue
		}
		if existing, exists := providers[id]; exists {
			log.Warn("Skipping local thumbnail directory with duplicate provider name",
				logger.String("provider", id), logger.String("directory", dir), logger.String("existing_directory", existing))
			continue
		}
		providers[id] = dir
	}

	return providers
}

// CreateLocalThumbsCache creates a BirdImageCache for a local thumbnail provider.
func CreateLocalThumbsCache(name, dir string, metrics *observability.Metrics, store datastore.Interface) (*BirdImageCache, error) {
	provider, err := NewLocalThumbsProvider(name, dir)
	if err != nil {
		return nil, err
	}
	return InitCache(name, provider, metrics, store), nil
}

// RegisterLocalThumbsProviders discovers and registers local thumbnail providers
// found under root. It returns the number of providers successfully registered.
func RegisterLocalThumbsProviders(registry *ImageProviderRegistry, root string, metrics *observability.Metrics, store datastore.Interface) int {
	log := GetLogger()
	providers := DiscoverLocalThumbsProviders(root)
	if len(providers) == 0 {
		log.Info("No local thumbnail providers discovered", logger.String("directory", root))
		return 0
	}

	// Register in stable order.
	names := slices.Collect(maps.Keys(providers))
	slices.Sort(names)

	registered := 0
	for _, name := range names {
		dir := providers[name]
		if _, err := registry.GetOrRegister(name, func() (*BirdImageCache, error) {
			return CreateLocalThumbsCache(name, dir, metrics, store)
		}); err != nil {
			log.Error("Failed to register local thumbnail provider",
				logger.String("provider", name), logger.String("directory", dir), logger.Error(err))
			continue
		}
		log.Info("Registered local thumbnail provider",
			logger.String("provider", name), logger.String("directory", dir))
		registered++
	}
	return registered
}
