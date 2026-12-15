# BirdNET-Go

> [!IMPORTANT]
> This is [a fork](https://github.com/krummrey/birdnet-go) of
> [BirdNET-Go](https://github.com/tphakala/birdnet-go). It adds optional local
> thumbnail providers and one standalone dashboard element, **Species
> Frequency**, none of which is part of upstream.
> Everything else is upstream BirdNET-Go.

## Branch layout

Each addition lives on its own branch on top of `upstream/main`, and one
integration branch combines them:

| Branch                     | Contents                                                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `feat/species-frequency`   | The Species Frequency dashboard element and its bird thumbnail popup.                                                                               |
| `feat/fugleramme-provider` | Local thumbnail providers discovered from directories under the configured thumbnail root.                                                          |
| `species-frequency-design` | Integration branch: `upstream/main`, both features and the fork's CI workflows. GitHub Actions tests it and builds the image the Raspberry Pi runs. |

The feature branches contain only their own change, so each can be proposed to
upstream separately. The integration branch is the only one that is built:

- `.github/workflows/sync-upstream-and-build.yml` merges `upstream/main` into it,
  runs the frontend and Go tests, and starts the image build.
- `.github/workflows/docker-build.yml` publishes
  `ghcr.io/krummrey/birdnet-go:dev` plus a tag with the full commit hash.
- A systemd timer on the Raspberry Pi pulls `:dev` every 15 minutes and restarts
  BirdNET-Go only when the image changed.

## Local species image providers

BirdNET-Go can serve species thumbnails from local directories (no network
requests at runtime). Each immediate subdirectory of the configured thumbnail
root that contains an `index.json` is discovered at startup and registered as an
image provider named after the folder (lowercased, non-alphanumerics replaced by
hyphens, trimmed, max 50 chars; hidden, reserved and duplicate names are
skipped).

```yaml
realtime:
  dashboard:
    thumbnails:
      imageprovider: janky # provider name = normalized folder name
      fallbackpolicy: none
      local_thumbs_dir: "" # empty = <data dir>/thumbnails
```

Default layout:

```text
data/thumbnails/
  janky/        <- provider "janky"
  fugleramme/   <- provider "fugleramme"
```

Provider switching takes effect immediately when changed in settings. Changing
`local_thumbs_dir` requires a restart because provider discovery runs at
startup.

Generate thumbnails with the bundled scripts (requires Pillow):

```bash
python3 scripts/fugleramme-thumbs.py --dst data/thumbnails/fugleramme
python3 scripts/janky-thumbs.py --src /path/to/pngs --dst data/thumbnails/janky
```

Each directory holds one 480x480 `<scientific-name>.webp` per species and an
`index.json` describing attribution (`license_url` is optional and derived from
known license names when omitted). A missing file is treated as "image not
found" and normal fallback policy applies. Because local artwork is served as a
local file, notifications/webhooks/MQTT do not publish its file path.

Local thumbnails are served straight from their directory with
`Cache-Control: public, no-cache` plus `ETag`/`Last-Modified`, so regenerated
artwork and a provider switch show up after browser revalidation instead of
waiting out a 30-day cache.

### Upgrading from the fixed Fugleramme/Janky providers

The deprecated `fugleramme_thumbs_dir` and `janky_thumbs_dir` settings are still
read for compatibility: when those directories exist they are registered as the
`fugleramme` and `janky` providers (a directory under `local_thumbs_dir` with the
same provider name takes precedence). Move or symlink the old directories under
`data/thumbnails/<provider>/` and set `local_thumbs_dir` to drop the legacy
settings. A provider named `fugleramme` keeps its shared CC BY-SA 4.0 fallback
license for files without an index entry.

For setup, workflow, and quality gates, see [CONTRIBUTING.md](CONTRIBUTING.md):

- [TL;DR quick start](CONTRIBUTING.md#tldr---quick-start): 5-minute setup
- [Development workflow](CONTRIBUTING.md#development-workflow): hot reload, git hooks, testing
- [License and privacy](CONTRIBUTING.md#license-and-legal): CC BY-NC-SA 4.0, privacy by design

All contributions must follow privacy-by-design principles, the automated code-quality gates, and the CC BY-NC-SA 4.0 license terms.

## Data sources

### Taxonomy data

BirdNET-Go embeds taxonomy data derived from the eBird/Clements Checklist:

- **Source**: [eBird API v2](https://api.ebird.org/v2/ref/taxonomy/ebird)
- **Copyright**: (c) Cornell Lab of Ornithology
- **License**: used under eBird API Terms of Use for non-commercial purposes
- **Attribution**: taxonomy data powered by [eBird.org](https://ebird.org)
- **Coverage**: 2,374 genera, 254 families, 11,145 species

For more information, see the [eBird Taxonomy](https://ebird.org/science/use-ebird-data/the-ebird-taxonomy).

## License

Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International.

## Authors and acknowledgements

Created and maintained by Tomi P. Hakala.

A growing list of community contributors keeps the project moving forward. The current list lives on the [GitHub contributors page](https://github.com/tphakala/birdnet-go/graphs/contributors).

The BirdNET AI model is by the K. Lisa Yang Center for Conservation Bioacoustics at the Cornell Lab of Ornithology in collaboration with Chemnitz University of Technology (Stefan Kahl, Connor Wood, Maximilian Eibl, Holger Klinck).

The [BattyBirdNET](https://github.com/rdz-oss/BattyBirdNET-Analyzer) bat classifier models are by Richard D. Zinck (R.D. Zinck).

The [BSG-BAT](https://doi.org/10.5281/zenodo.15495676) European bat classifier is by Katarina Meramo, Panu Somervuo, Meeri Rannisto, Patrik Lauha, Adrià López-Baucells, Fabrizio Gili, Tomas Roslin, Thomas M. Lilley, and Otso Ovaskainen ([Methods in Ecology and Evolution, 2026](https://doi.org/10.1111/2041-210x.70220)).

Google Perch v2 ONNX conversion by [Justin Chuby](https://huggingface.co/justinchuby/BirdNET-onnx). BirdNET label translations by Patrick Levin for the BirdNET-Pi project by Patrick McGuire.
