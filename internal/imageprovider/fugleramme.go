// fugleramme.go: Implements an ImageProvider for locally generated Fugleramme thumbnails.
package imageprovider

import (
	"encoding/json"
	"io"
	"io/fs"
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
	// fuglerammeMaxIndexSize bounds index.json, which is user-editable and
	// therefore untrusted, so a huge or corrupt file cannot exhaust memory.
	fuglerammeMaxIndexSize = 16 << 20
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
}

// NewFuglerammeProvider loads index.json from dir and returns a provider for the
// thumbnails beside it. An empty dir selects conf.DefaultFuglerammeThumbsDir.
//
// A directory without an index is not an error: the artwork is generated
// locally and optional, so a stock install that never ran the generator gets an
// empty provider instead of a startup failure.
func NewFuglerammeProvider(dir string) (*FuglerammeProvider, error) {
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

	entries, err := loadFuglerammeIndex(absDir)
	if err != nil {
		return nil, err
	}

	log.Info("Initialized Fugleramme provider",
		logger.String("directory", absDir),
		logger.Int("index_entries", len(entries)))
	return &FuglerammeProvider{
		dir:     absDir,
		entries: entries,
	}, nil
}

// loadFuglerammeIndex reads and indexes index.json by filename. A missing file
// yields an empty index and no error; only a present but unreadable or malformed
// index is reported as a failure.
func loadFuglerammeIndex(dir string) (map[string]fuglerammeIndexEntry, error) {
	log := GetLogger().With(logger.String("provider", fuglerammeProviderName))
	indexPath := filepath.Join(dir, fuglerammeIndexFile)

	file, err := os.Open(indexPath)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			log.Info("Fugleramme thumbnails not configured, provider will report no images",
				logger.String("directory", dir))
			return map[string]fuglerammeIndexEntry{}, nil
		}
		enhancedErr := errors.Newf("failed to open Fugleramme index file: %v", err).
			Component("imageprovider").
			Category(errors.CategoryFileIO).
			Context("provider", fuglerammeProviderName).
			Context("path", indexPath).
			Context("operation", "read_fugleramme_index").
			Context("error_detail", err.Error()).
			Build()
		log.Error("Failed to open Fugleramme index file",
			logger.String("path", indexPath),
			logger.Error(enhancedErr))
		return nil, enhancedErr
	}
	defer func() { _ = file.Close() }()

	data, err := io.ReadAll(io.LimitReader(file, fuglerammeMaxIndexSize+1))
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
	if len(data) > fuglerammeMaxIndexSize {
		enhancedErr := errors.Newf("Fugleramme index file exceeds maximum size of %d bytes", fuglerammeMaxIndexSize).
			Component("imageprovider").
			Category(errors.CategoryFileIO).
			Context("provider", fuglerammeProviderName).
			Context("path", indexPath).
			Context("operation", "read_fugleramme_index").
			Build()
		log.Error("Fugleramme index file is too large",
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

	// A renamed species may only have artwork under its configured synonym, as
	// in the other providers, so try that name before reporting a miss.
	names := []string{scientificName}
	if synonym, ok := GetTaxonomySynonym(scientificName); ok &&
		!strings.EqualFold(synonym, strings.TrimSpace(scientificName)) {
		names = append(names, synonym)
	}

	for _, name := range names {
		img, found, err := p.lookup(name)
		if err != nil {
			return BirdImage{}, err
		}
		if !found {
			continue
		}
		// Keep the caller's name: the synonym is only a lookup fallback.
		img.ScientificName = scientificName
		return img, nil
	}

	log.Debug("Image not found in Fugleramme thumbnails",
		logger.String("filename", normalizeFuglerammeName(scientificName)+webpExtension))
	return BirdImage{}, imageNotFoundFor(scientificName, fuglerammeProviderName, fuglerammeLookupOperation)
}

// lookup returns the image for one scientific name and whether the thumbnail
// exists. A genuine filesystem failure is returned as an error so it is not
// cached as a negative result.
func (p *FuglerammeProvider) lookup(scientificName string) (BirdImage, bool, error) {
	normalized := normalizeFuglerammeName(scientificName)
	if normalized == "" {
		return BirdImage{}, false, nil
	}
	// Scientific names come from detection data, so reject anything that could
	// escape the configured directory instead of trusting the normalized string.
	if err := validatePathComponent(normalized); err != nil {
		GetLogger().With(logger.String("provider", fuglerammeProviderName)).
			Debug("Rejecting invalid Fugleramme species name", logger.Error(err))
		return BirdImage{}, false, nil
	}

	filename := normalized + webpExtension
	path := filepath.Join(p.dir, filename)
	info, err := os.Stat(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return BirdImage{}, false, nil
		}
		enhancedErr := errors.Newf("failed to stat Fugleramme thumbnail: %v", err).
			Component("imageprovider").
			Category(errors.CategoryFileIO).
			Context("provider", fuglerammeProviderName).
			Context("path", path).
			Context("operation", fuglerammeLookupOperation).
			Build()
		GetLogger().With(logger.String("provider", fuglerammeProviderName)).
			Warn("Failed to stat Fugleramme thumbnail",
				logger.String("path", path),
				logger.Error(enhancedErr))
		return BirdImage{}, false, enhancedErr
	}
	if !info.Mode().IsRegular() {
		return BirdImage{}, false, nil
	}

	// Attribution comes from the index; a file copied in by hand has none, so
	// fall back to the artwork's shared license rather than an empty string.
	entry := p.entries[filename]
	licenseName := entry.License
	if licenseName == "" {
		licenseName = fuglerammeLicenseName
	}

	return BirdImage{
		URL:            fuglerammeFileURL(path),
		ScientificName: scientificName,
		LicenseName:    licenseName,
		LicenseURL:     fuglerammeLicenseURL,
		AuthorName:     entry.Source,
		AuthorURL:      entry.URL,
		SourceProvider: fuglerammeProviderName,
	}, true, nil
}

// CreateFuglerammeCache creates a new BirdImageCache backed by the configured
// Fugleramme thumbnail directory.
func CreateFuglerammeCache(metrics *observability.Metrics, store datastore.Interface) (*BirdImageCache, error) {
	log := GetLogger().With(logger.String("provider", fuglerammeProviderName))
	settings := thumbnailSettings()

	log.Info("Creating Fugleramme cache", logger.String("directory", settings.FuglerammeThumbsDir))
	provider, err := NewFuglerammeProvider(settings.FuglerammeThumbsDir)
	if err != nil {
		log.Error("Failed to create Fugleramme provider", logger.Error(err))
		return nil, err
	}

	return InitCache(fuglerammeProviderName, provider, metrics, store), nil
}
