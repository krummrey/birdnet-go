// local_thumbs.go: Implements image providers that serve pre-generated
// thumbnails from a local directory.
package imageprovider

import (
	"encoding/json"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/tphakala/birdnet-go/internal/errors"
	"github.com/tphakala/birdnet-go/internal/logger"
)

const (
	localThumbsIndexFile       = "index.json"
	localThumbsLookupOperation = "local_thumbs_lookup"

	// localThumbsMaxIndexSize bounds index.json, which is user-editable and
	// therefore untrusted, so a huge or corrupt file cannot exhaust memory.
	localThumbsMaxIndexSize = 16 << 20

	// legacyFuglerammeLicenseName and legacyFuglerammeLicenseURL are the
	// artwork license the former dedicated Fugleramme provider reported for
	// files without an index entry. Keep it as the fallback for a provider
	// named "fugleramme" while existing directories still rely on it.
	legacyFuglerammeProviderName = "fugleramme"
	legacyFuglerammeLicenseName  = "CC BY-SA 4.0"
	legacyFuglerammeLicenseURL   = "https://creativecommons.org/licenses/by-sa/4.0/"
)

// localThumbsIndexEntry mirrors one entry of the index.json written by the
// thumbnail generator scripts.
type localThumbsIndexEntry struct {
	Filename   string `json:"filename"`
	Source     string `json:"source"`
	URL        string `json:"url"`
	License    string `json:"license"`
	LicenseURL string `json:"license_url,omitempty"`
}

// LocalThumbsProvider serves thumbnails from a local directory populated by a
// thumbnail generator. The directory is fixed when the provider is created, and
// the index is read once into memory.
type LocalThumbsProvider struct {
	name string
	dir  string
	// entries is keyed by lowercased filename.
	entries map[string]localThumbsIndexEntry
	// defaultLicenseName and defaultLicenseURL apply to files without an
	// index entry or with an empty license field. Only legacy providers whose
	// artwork has a shared license set them.
	defaultLicenseName string
	defaultLicenseURL  string
}

// NewLocalThumbsProvider loads index.json from dir and returns a provider named
// name for the thumbnails beside it.
//
// A directory without an index is not an error: the artwork is generated
// locally and optional, so a stock install that never ran a generator gets an
// empty provider instead of a startup failure.
func NewLocalThumbsProvider(name, dir string) (*LocalThumbsProvider, error) {
	defaultLicenseName, defaultLicenseURL := legacyLocalProviderLicense(name)
	return newLocalThumbsProvider(name, dir, defaultLicenseName, defaultLicenseURL)
}

// legacyLocalProviderLicense returns the shared artwork license for a legacy
// provider name, or empty strings for a generic provider.
func legacyLocalProviderLicense(name string) (licenseName, licenseURL string) {
	if name == legacyFuglerammeProviderName {
		return legacyFuglerammeLicenseName, legacyFuglerammeLicenseURL
	}
	return "", ""
}

// newLocalThumbsProvider is NewLocalThumbsProvider with an explicit fallback
// license for files that have no license in index.json.
func newLocalThumbsProvider(name, dir, defaultLicenseName, defaultLicenseURL string) (*LocalThumbsProvider, error) {
	log := GetLogger().With(logger.String("provider", name))

	absDir, err := filepath.Abs(dir)
	if err != nil {
		enhancedErr := errors.Newf("failed to resolve local thumbnails directory: %v", err).
			Component("imageprovider").
			Category(errors.CategoryFileIO).
			Context("provider", name).
			Context("directory", dir).
			Context("operation", "resolve_local_thumbs_dir").
			Build()
		log.Error("Failed to resolve local thumbnails directory", logger.Error(enhancedErr))
		return nil, enhancedErr
	}

	entries, err := loadLocalThumbsIndex(name, absDir)
	if err != nil {
		return nil, err
	}

	log.Info("Initialized local thumbnail provider",
		logger.String("directory", absDir),
		logger.Int("index_entries", len(entries)))
	return &LocalThumbsProvider{
		name:               name,
		dir:                absDir,
		entries:            entries,
		defaultLicenseName: defaultLicenseName,
		defaultLicenseURL:  defaultLicenseURL,
	}, nil
}

// loadLocalThumbsIndex reads and indexes index.json by filename. A missing file
// yields an empty index and no error; only a present but unreadable or malformed
// index is reported as a failure.
func loadLocalThumbsIndex(providerName, dir string) (map[string]localThumbsIndexEntry, error) {
	log := GetLogger().With(logger.String("provider", providerName))
	indexPath := filepath.Join(dir, localThumbsIndexFile)

	file, err := os.Open(indexPath)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			log.Info("Local thumbnails not configured, provider will report no images",
				logger.String("directory", dir))
			return map[string]localThumbsIndexEntry{}, nil
		}
		enhancedErr := errors.Newf("failed to open local thumbnails index file: %v", err).
			Component("imageprovider").
			Category(errors.CategoryFileIO).
			Context("provider", providerName).
			Context("path", indexPath).
			Context("operation", "read_local_thumbs_index").
			Context("error_detail", err.Error()).
			Build()
		log.Error("Failed to open local thumbnails index file",
			logger.String("path", indexPath),
			logger.Error(enhancedErr))
		return nil, enhancedErr
	}
	defer func() { _ = file.Close() }()

	data, err := io.ReadAll(io.LimitReader(file, localThumbsMaxIndexSize+1))
	if err != nil {
		enhancedErr := errors.Newf("failed to read local thumbnails index file: %v", err).
			Component("imageprovider").
			Category(errors.CategoryFileIO).
			Context("provider", providerName).
			Context("path", indexPath).
			Context("operation", "read_local_thumbs_index").
			Context("error_detail", err.Error()).
			Build()
		log.Error("Failed to read local thumbnails index file",
			logger.String("path", indexPath),
			logger.Error(enhancedErr))
		return nil, enhancedErr
	}
	if len(data) > localThumbsMaxIndexSize {
		enhancedErr := errors.Newf("local thumbnails index file exceeds maximum size of %d bytes", localThumbsMaxIndexSize).
			Component("imageprovider").
			Category(errors.CategoryFileIO).
			Context("provider", providerName).
			Context("path", indexPath).
			Context("operation", "read_local_thumbs_index").
			Build()
		log.Error("Local thumbnails index file is too large",
			logger.String("path", indexPath),
			logger.Error(enhancedErr))
		return nil, enhancedErr
	}

	var entries []localThumbsIndexEntry
	if err := json.Unmarshal(data, &entries); err != nil {
		enhancedErr := errors.Newf("failed to parse local thumbnails index file: %v", err).
			Component("imageprovider").
			Category(errors.CategoryFileParsing).
			Context("provider", providerName).
			Context("path", indexPath).
			Context("operation", "parse_local_thumbs_index").
			Context("error_detail", err.Error()).
			Build()
		log.Error("Failed to parse local thumbnails index file",
			logger.String("path", indexPath),
			logger.Error(enhancedErr))
		return nil, enhancedErr
	}

	byFilename := make(map[string]localThumbsIndexEntry, len(entries))
	for i := range entries {
		entryName := strings.ToLower(entries[i].Filename)
		if entryName == "" {
			continue
		}
		byFilename[entryName] = entries[i]
	}
	return byFilename, nil
}

// normalizeLocalThumbsName turns a scientific name into the file stem used by
// the thumbnail generators: lowercase with spaces replaced by hyphens.
func normalizeLocalThumbsName(scientificName string) string {
	return strings.ReplaceAll(strings.ToLower(strings.TrimSpace(scientificName)), " ", "-")
}

// localThumbsFileURL builds a file:// URL for a thumbnail so the image file
// cache can copy it without an HTTP round trip.
func localThumbsFileURL(path string) string {
	slashPath := filepath.ToSlash(path)
	if !strings.HasPrefix(slashPath, "/") {
		slashPath = "/" + slashPath
	}
	return (&url.URL{Scheme: "file", Path: slashPath}).String()
}

// knownLicenseURL returns a canonical URL for licenses we recognize, so
// index.json files that only record a license name still provide a link.
func knownLicenseURL(name string) string {
	switch strings.TrimSpace(name) {
	case "CC BY-SA 4.0":
		return "https://creativecommons.org/licenses/by-sa/4.0/"
	case "CC BY 4.0":
		return "https://creativecommons.org/licenses/by/4.0/"
	case "CC0", "CC0 1.0", "Public Domain":
		return "https://creativecommons.org/publicdomain/zero/1.0/"
	default:
		return ""
	}
}

// Fetch returns the local thumbnail and attribution for a scientific name.
func (p *LocalThumbsProvider) Fetch(scientificName string) (BirdImage, error) {
	log := GetLogger().With(
		logger.String("provider", p.name),
		logger.String("scientific_name", scientificName))
	log.Debug("Fetching image from local thumbnails")

	img, _, found, err := p.lookupWithSynonyms(scientificName)
	if err != nil {
		return BirdImage{}, err
	}
	if !found {
		log.Debug("Image not found in local thumbnails",
			logger.String("filename", normalizeLocalThumbsName(scientificName)+webpExtension))
		return BirdImage{}, imageNotFoundFor(scientificName, p.name, localThumbsLookupOperation)
	}
	return img, nil
}

// lookupWithSynonyms resolves a scientific name against the local index, trying
// the configured taxonomy synonym when the artwork is stored under a renamed
// species.
func (p *LocalThumbsProvider) lookupWithSynonyms(scientificName string) (img BirdImage, path string, found bool, err error) {
	// A renamed species may only have artwork under its configured synonym, as
	// in the other providers, so try that name before reporting a miss.
	names := []string{scientificName}
	if synonym, ok := GetTaxonomySynonym(scientificName); ok &&
		!strings.EqualFold(synonym, strings.TrimSpace(scientificName)) {
		names = append(names, synonym)
	}

	for _, name := range names {
		candidate, candidatePath, candidateFound, lookupErr := p.lookup(name)
		if lookupErr != nil {
			return BirdImage{}, "", false, lookupErr
		}
		if !candidateFound {
			continue
		}
		// Keep the caller's name: the synonym is only a lookup fallback.
		candidate.ScientificName = scientificName
		return candidate, candidatePath, true, nil
	}
	return BirdImage{}, "", false, nil
}

// LocalImagePath returns the thumbnail file for a scientific name together with
// its attribution. The image proxy serves local thumbnails straight from the
// provider directory through this method, so they are not copied into the image
// file cache. A filesystem error other than a missing file is returned so the
// caller can distinguish it from a plain miss.
func (p *LocalThumbsProvider) LocalImagePath(scientificName string) (img BirdImage, path string, found bool, err error) {
	foundImg, foundPath, ok, lookupErr := p.lookupWithSynonyms(scientificName)
	if lookupErr != nil || !ok {
		return BirdImage{}, "", false, lookupErr
	}
	return foundImg, foundPath, true, nil
}

// lookup returns the image for one scientific name and whether the thumbnail
// exists. A genuine filesystem failure is returned as an error so it is not
// cached as a negative result.
func (p *LocalThumbsProvider) lookup(scientificName string) (img BirdImage, path string, found bool, err error) {
	normalized := normalizeLocalThumbsName(scientificName)
	if normalized == "" {
		return BirdImage{}, "", false, nil
	}
	// Scientific names come from detection data, so reject anything that could
	// escape the configured directory instead of trusting the normalized string.
	if err := validatePathComponent(normalized); err != nil {
		GetLogger().With(logger.String("provider", p.name)).
			Debug("Rejecting invalid local thumbnail species name", logger.Error(err))
		return BirdImage{}, "", false, nil
	}

	filename := normalized + webpExtension
	thumbnailPath := filepath.Join(p.dir, filename)
	info, statErr := os.Stat(thumbnailPath)
	if statErr != nil {
		if errors.Is(statErr, fs.ErrNotExist) {
			return BirdImage{}, "", false, nil
		}
		enhancedErr := errors.Newf("failed to stat local thumbnail: %v", statErr).
			Component("imageprovider").
			Category(errors.CategoryFileIO).
			Context("provider", p.name).
			Context("path", thumbnailPath).
			Context("operation", localThumbsLookupOperation).
			Build()
		GetLogger().With(logger.String("provider", p.name)).
			Warn("Failed to stat local thumbnail",
				logger.String("path", thumbnailPath),
				logger.Error(enhancedErr))
		return BirdImage{}, "", false, enhancedErr
	}
	if !info.Mode().IsRegular() {
		return BirdImage{}, "", false, nil
	}

	// Attribution comes from the index; a file copied in by hand has none, so
	// fall back to the provider's shared license when it has one.
	entry := p.entries[filename]
	licenseName := entry.License
	licenseURL := entry.LicenseURL
	if licenseName == "" {
		licenseName = p.defaultLicenseName
		if licenseURL == "" {
			licenseURL = p.defaultLicenseURL
		}
	}
	if licenseURL == "" {
		licenseURL = knownLicenseURL(licenseName)
	}

	return BirdImage{
		URL:            localThumbsFileURL(thumbnailPath),
		ScientificName: scientificName,
		LicenseName:    licenseName,
		LicenseURL:     licenseURL,
		AuthorName:     entry.Source,
		AuthorURL:      entry.URL,
		SourceProvider: p.name,
	}, thumbnailPath, true, nil
}
