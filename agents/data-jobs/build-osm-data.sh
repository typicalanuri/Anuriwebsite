#!/usr/bin/env bash
# Builds agents/data/osm-places/{area}.json for every launch area (plan §3.6).
#
# Needs: osmium-tool (macOS: brew install osmium-tool; Ubuntu: apt-get install osmium-tool),
#        curl, node + npm dependencies installed.
# Run from the anuri-app folder:  bash agents/data-jobs/build-osm-data.sh
set -euo pipefail

WORK_DIR="${OSM_WORK_DIR:-$(mktemp -d)}"
echo "Working in ${WORK_DIR}"

FILTERS=$(npx tsx -e "import { osmiumFilterExpressions } from './agents/data/osm-tags.ts'; console.log(osmiumFilterExpressions().join(' '))")
AREAS=$(node -e "for (const a of require('./agents/data/launch-areas.json')) console.log(a.id + ' ' + a.geofabrikRegion)")

while read -r AREA_ID REGION; do
  [ -z "${AREA_ID}" ] && continue
  REGION_FILE="${WORK_DIR}/$(echo "${REGION}" | tr '/' '_').osm.pbf"

  # Several areas can share one state extract: download it once.
  if [ ! -f "${REGION_FILE}" ]; then
    echo "Downloading ${REGION} from Geofabrik..."
    curl -fsSL --retry 3 -o "${REGION_FILE}" "https://download.geofabrik.de/${REGION}-latest.osm.pbf"
  fi

  echo "Filtering ${AREA_ID}..."
  # shellcheck disable=SC2086  # FILTERS is intentionally split into separate arguments
  osmium tags-filter --overwrite -o "${WORK_DIR}/${AREA_ID}.filtered.osm.pbf" "${REGION_FILE}" $FILTERS
  osmium export --overwrite --format geojsonseq --attributes type,id \
    -o "${WORK_DIR}/${AREA_ID}.geojsonseq" "${WORK_DIR}/${AREA_ID}.filtered.osm.pbf"

  npx tsx agents/data-jobs/build-osm-places.ts "${AREA_ID}" "${WORK_DIR}/${AREA_ID}.geojsonseq"
done <<< "$AREAS"
