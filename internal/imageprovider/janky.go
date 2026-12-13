// janky.go: Implements an ImageProvider for locally generated Janky thumbnails.
package imageprovider

import (
	"github.com/tphakala/birdnet-go/internal/conf"
	"github.com/tphakala/birdnet-go/internal/datastore"
	"github.com/tphakala/birdnet-go/internal/observability"
)

const jankyProviderName = "janky"

// NewJankyProvider loads index.json from dir and returns a provider for the
// Janky thumbnails beside it. An empty dir selects conf.DefaultJankyThumbsDir.
//
// Janky artwork has no shared license, so attribution is taken from the index
// entry alone; a file without one is served without a license.
func NewJankyProvider(dir string) (*LocalThumbsProvider, error) {
	if dir == "" {
		dir = conf.DefaultJankyThumbsDir
	}
	return newLocalThumbsProvider(jankyProviderName, dir, "", "")
}

// CreateJankyCache creates a new BirdImageCache backed by the configured Janky
// thumbnail directory.
func CreateJankyCache(metrics *observability.Metrics, store datastore.Interface) (*BirdImageCache, error) {
	provider, err := NewJankyProvider(thumbnailSettings().JankyThumbsDir)
	if err != nil {
		return nil, err
	}
	return InitCache(jankyProviderName, provider, metrics, store), nil
}
