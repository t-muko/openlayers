import Map from '../src/ol/Map.js';
import View from '../src/ol/View.js';
import TileLayer from '../src/ol/layer/Tile.js';
import VectorTileLayer from '../src/ol/layer/VectorTile.js';
import Mapsforge from '../src/ol/source/Mapsforge.js';
import OSM from '../src/ol/source/OSM.js';

const map = new Map({
  target: 'map',
  layers: [new TileLayer({source: new OSM(), opacity: 0.4})],
  view: new View({center: [0, 0], zoom: 2}),
});

// A flat style: the map file only has OSM tags, so draw everything simply
const style = [
  {
    filter: ['==', ['geometry-type'], 'Polygon'],
    style: {'fill-color': 'rgba(120, 120, 160, 0.25)'},
  },
  {
    filter: ['==', ['geometry-type'], 'LineString'],
    style: {'stroke-color': '#555', 'stroke-width': 1},
  },
  {
    filter: ['all', ['==', ['geometry-type'], 'Point'], ['has', 'name']],
    style: {
      'text-value': ['get', 'name'],
      'text-font': '12px sans-serif',
      'text-fill-color': '#222',
      'text-stroke-color': '#fff',
      'text-stroke-width': 3,
    },
  },
];

let mapsforgeLayer;
const status = document.getElementById('status');

document.getElementById('file').addEventListener('change', (event) => {
  const file = event.target.files[0];
  if (!file) {
    return;
  }
  if (mapsforgeLayer) {
    map.removeLayer(mapsforgeLayer);
  }
  const source = new Mapsforge({blob: file});
  mapsforgeLayer = new VectorTileLayer({
    source: source,
    style: style,
    declutter: true,
  });
  map.addLayer(mapsforgeLayer);
  status.textContent = 'Reading…';
  source
    .getView()
    .then(() => {
      const header = source.getHeader();
      status.textContent = `${header.comment || file.name}, zoom intervals: ${header.subFiles
        .map((s) => `${s.minZoom}–${s.maxZoom}`)
        .join(', ')}`;
      map.getView().fit(source.getMapExtent(), {
        maxZoom: 16,
        duration: 500,
      });
    })
    .catch((error) => {
      status.textContent = error.message;
    });
});
