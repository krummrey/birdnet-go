// fugleramme.go: Implements an ImageProvider for locally generated Fugleramme thumbnails.
package imageprovider

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/tphakala/birdnet-go/internal/conf"
	"github.com/tphakala/birdnet-go/internal/datastore"
	"github.com/tphakala/birdnet-go/internal/errors"
	"github.com/tphakala/birdnet-go/internal/logger"
	"github.com/tphakala/birdnet-go/internal/observability"
)

const (
	fuglerammeProviderName    = "fugleramme"
	fuglerammeIndexFile       = "index.json"
	fuglerammeLicenseName     = "CC BY-SA 4.0"
	fuglerammeLicenseURL      = "https://creativecommons.org/licenses/by-sa/4.0/"
	fuglerammeLookupOperation = "fugleramme_lookup"
)

// fuglerammeIndexEntry mirrors one entry of the index.json written by
// scripts/fugleramme-thumbs.py.
type fuglerammeIndexEntry struct {
	Filename string `json:"filename"`
	Source   string `json:"source"`
	URL      string `json:"url"`
	License  string `json:"license"`
}

// FuglerammeProvider serves thumbnails from a local directory populated by the
// Fugleramme thumbnail generator. The directory is fixed when the provider is
// created, and the index is read once into memory.
type FuglerammeProvider struct {
	dir     string
	entries map[string]fuglerammeIndexEntry
	debug   bool
}

// NewFuglerammeProvider loads index.json from dir and returns a provider for the
// thumbnails beside it. An empty dir selects conf.DefaultFuglerammeThumbsDir.
func NewFuglerammeProvider(dir string, debug bool) (*FuglerammeProvider, error) {
	log := GetLogger().With(logger.String("provider", fuglerammeProviderName))
	if dir == "" {
		dir = conf.DefaultFuglerammeThumbsDir
	}

	absDir, err := filepath.Abs(dir)
	if err != nil {
		enhancedErr := errors.Newf("failed to resolve Fugleramme thumbnails directory: %v", err).
			Component("imageprovider").
			Category(errors.CategoryFileIO).
			Context("provider", fuglerammeProviderName).
			Context("directory", dir).
			Context("operation", "resolve_fugleramme_thumbs_dir").
			Build()
		log.Error("Failed to resolve Fugleramme thumbnails directory", logger.Error(enhancedErr))
		return nil, enhancedErr
	}

	log.Info("Initializing Fugleramme provider", logger.String("directory", absDir))
	entries, err := loadFuglerammeIndex(absDir)
	if err != nil {
		return nil, err
	}

	log.Info("Fugleramme provider initialized successfully",
		logger.Int("index_entries", len(entries)))
	return &FuglerammeProvider{
		dir:     absDir,
		entries: entries,
		debug:   debug,
	}, nil
}

// loadFuglerammeIndex reads and indexes index.json by filename.
func loadFuglerammeIndex(dir string) (map[string]fuglerammeIndexEntry, error) {
	log := GetLogger().With(logger.String("provider", fuglerammeProviderName))
	indexPath := filepath.Join(dir, fuglerammeIndexFile)

	data, err := os.ReadFile(indexPath)
	if err != nil {
		enhancedErr := errors.Newf("failed to read Fugleramme index file: %v", err).
			Component("imageprovider").
			Category(errors.CategoryFileIO).
			Context("provider", fuglerammeProviderName).
			Context("path", indexPath).
			Context("operation", "read_fugleramme_index").
			Context("error_detail", err.Error()).
			Build()
		log.Error("Failed to read Fugleramme index file",
			logger.String("path", indexPath),
			logger.Error(enhancedErr))
		return nil, enhancedErr
	}

	var entries []fuglerammeIndexEntry
	if err := json.Unmarshal(data, &entries); err != nil {
		enhancedErr := errors.Newf("failed to parse Fugleramme index file: %v", err).
			Component("imageprovider").
			Category(errors.CategoryFileParsing).
			Context("provider", fuglerammeProviderName).
			Context("path", indexPath).
			Context("operation", "parse_fugleramme_index").
			Context("error_detail", err.Error()).
			Build()
		log.Error("Failed to parse Fugleramme index file",
			logger.String("path", indexPath),
			logger.Error(enhancedErr))
		return nil, enhancedErr
	}

	byFilename := make(map[string]fuglerammeIndexEntry, len(entries))
	for i := range entries {
		name := strings.ToLower(entries[i].Filename)
		if name == "" {
			continue
		}
		byFilename[name] = entries[i]
	}
	return byFilename, nil
}

// normalizeFuglerammeName turns a scientific name into the file stem used by
// the Fugleramme thumbnail generator: lowercase with spaces replaced by hyphens.
func normalizeFuglerammeName(scientificName string) string {
	return strings.ReplaceAll(strings.ToLower(strings.TrimSpace(scientificName)), " ", "-")
}

// fuglerammeFileURL builds a file:// URL for a thumbnail so the image file cache
// can copy it without an HTTP round trip.
func fuglerammeFileURL(path string) string {
	slashPath := filepath.ToSlash(path)
	if !strings.HasPrefix(slashPath, "/") {
		slashPath = "/" + slashPath
	}
	return (&url.URL{Scheme: "file", Path: slashPath}).String()
}

// Fetch returns the local thumbnail and attribution for a scientific name.
func (p *FuglerammeProvider) Fetch(scientificName string) (BirdImage, error) {
	log := GetLogger().With(
		logger.String("provider", fuglerammeProviderName),
		logger.String("scientific_name", scientificName))
	log.Debug("Fetching image from Fugleramme thumbnails")

	normalized := normalizeFuglerammeName(scientificName)
	if normalized == "" {
		return BirdImage{}, imageNotFoundFor(scientificName, fuglerammeProviderName, fuglerammeLookupOperation)
	}
	// Scientific names come from detection data, so reject anything that could
	// escape the configured directory instead of trusting the normalized string.
	if err := validatePathComponent(normalized); err != nil {
		log.Debug("Rejecting invalid Fugleramme species name", logger.Error(err))
		return BirdImage{}, imageNotFoundFor(scientificName, fuglerammeProviderName, fuglerammeLookupOperation)
	}

	filename := normalized + webpExtension
	path := filepath.Join(p.dir, filename)
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		log.Debug("Image not found in Fugleramme thumbnails",
			logger.String("filename", filename))
		return BirdImage{}, imageNotFoundFor(scientificName, fuglerammeProviderName, fuglerammeLookupOperation)
	}

	entry := p.entries[filename]
	imageURL := fuglerammeFileURL(path)
	log.Debug("Image found in Fugleramme thumbnails",
		logger.String("url", imageURL),
		logger.String("author", entry.Source))

	return BirdImage{
		URL:            imageURL,
		ScientificName: scientificName,
		LicenseName:    fuglerammeLicenseName,
		LicenseURL:     fuglerammeLicenseURL,
		AuthorName:     entry.Source,
		AuthorURL:      entry.URL,
		SourceProvider: fuglerammeProviderName,
	}, nil
}

// CreateFuglerammeCache creates a new BirdImageCache backed by the configured
// Fugleramme thumbnail directory.
func CreateFuglerammeCache(metrics *observability.Metrics, store datastore.Interface) (*BirdImageCache, error) {
	log := GetLogger().With(logger.String("provider", fuglerammeProviderName))
	settings := thumbnailSettings()
	dir := settings.FuglerammeThumbsDir
	if dir == "" {
		dir = conf.DefaultFuglerammeThumbsDir
	}

	log.Info("Creating Fugleramme cache", logger.String("directory", dir))
	provider, err := NewFuglerammeProvider(dir, settings.Debug)
	if err != nil {
		log.Error("Failed to create Fugleramme provider", logger.Error(err))
		return nil, err
	}

	return InitCache(fuglerammeProviderName, provider, metrics, store), nil
}
