/**
 * Registry of pre-downloaded OSM datasets, one per launch area.
 * The JSON files are written by agents/data-jobs (see build-osm-data.sh).
 * Adding a launch area: add it to launch-areas.json, run the job, import its file here.
 * (Adding a suburb to an existing area only needs launch-areas.json and a re-run.)
 */
import { OsmDataset } from '../../schemas.ts'
import atlantaGa from './atlanta-ga.json'

export const OSM_DATASETS: Record<string, OsmDataset> = {
  'atlanta-ga': OsmDataset.parse(atlantaGa),
}
