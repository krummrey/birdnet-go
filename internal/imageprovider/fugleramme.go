// fugleramme.go: Implements an ImageProvider for locally generated Fugleramme
// thumbnails.
package imageprovider

import (
	"github.com/tphakala/birdnet-go/internal/conf"
	"github.com/tphakala/birdnet-go/internal/datastore"
	"github.com/tphakala/birdnet-go/internal/observability"
)

const (
	fuglerammeProviderName = "fugleramme"
	fuglerammeLicenseName  = "CC BY-SA 4.0"
	fuglerammeLicenseURL   = "https://creativecommons.org/licenses/by-sa/4.0/"
)

// NewFuglerammeProvider loads index.json from dir and returns a provider for the
// Fugleramme thumbnails beside it. An empty dir selects
// conf.DefaultFuglerammeThumbsDir.
func NewFuglerammeProvider(dir string) (*LocalThumbsProvider, error) {
	if dir == "" {
		dir = conf.DefaultFuglerammeThumbsDir
	}
	return newLocalThumbsProvider(fuglerammeProviderName, dir, fuglerammeLicenseName, fuglerammeLicenseURL)
}

// CreateFuglerammeCache creates a new BirdImageCache backed by the configured
// Fugleramme thumbnail directory.
func CreateFuglerammeCache(metrics *observability.Metrics, store datastore.Interface) (*BirdImageCache, error) {
	provider, err := NewFuglerammeProvider(thumbnailSettings().FuglerammeThumbsDir)
	if err != nil {
		return nil, err
	}
	return InitCache(fuglerammeProviderName, provider, metrics, store), nil
}
