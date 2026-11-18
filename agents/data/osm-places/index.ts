/**
 * Registry of pre-downloaded OSM datasets, one per launch city.
 * The JSON files are written by agents/data-jobs (see build-osm-data.sh).
 * Adding a launch city: add it to launch-cities.json, run the job, import its file here.
 */
import { OsmDataset } from '../../schemas.ts'
import atlantaGa from './atlanta-ga.json'

export const OSM_DATASETS: Record<string, OsmDataset> = {
  'atlanta-ga': OsmDataset.parse(atlantaGa),
}
