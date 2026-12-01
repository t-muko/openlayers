import Map from '../src/ol/Map.js';
import VectorTileLayer from '../src/ol/layer/VectorTile.js';
import Mapsforge from '../src/ol/source/Mapsforge.js';
import Fill from '../src/ol/style/Fill.js';
import Stroke from '../src/ol/style/Stroke.js';
import Style from '../src/ol/style/Style.js';
import Text from '../src/ol/style/Text.js';

const areaColors = {
  'natural=sea': '#aad3df',
  'natural=water': '#aad3df',
  'waterway=riverbank': '#aad3df',
  'leisure=park': '#c8facc',
  'leisure=garden': '#c8facc',
  'landuse=grass': '#cdebb0',
  'landuse=forest': '#add19e',
  'landuse=residential': '#e8e4df',
  'amenity=parking': '#eeeeee',
};

const roads = {
  motorway: ['#e892a2', 8],
  trunk: ['#f9b29c', 7],
  primary: ['#fcd6a4', 6],
  secondary: ['#f7fabf', 5],
  tertiary: ['#ffffff', 5],
  residential: ['#ffffff', 4],
  unclassified: ['#ffffff', 4],
  living_street: ['#ededed', 4],
  service: ['#ffffff', 2],
  pedestrian: ['#dddde8', 3],
  footway: ['#fa8072', 1],
  cycleway: ['#0000ff', 1],
  path: ['#fa8072', 1],
  steps: ['#fa8072', 2],
};

const cache = {};

function cached(key, create) {
  if (!(key in cache)) {
    cache[key] = create();
  }
  return cache[key];
}

const label = new Style({
  text: new Text({
    font: '12px sans-serif',
    fill: new Fill({color: '#333'}),
    stroke: new Stroke({color: '#fff', width: 3}),
  }),
});

const roadLabel = new Style({
  text: new Text({
    font: '11px sans-serif',
    placement: 'line',
    fill: new Fill({color: '#333'}),
    stroke: new Stroke({color: '#fff', width: 3}),
  }),
});

function style(feature, resolution) {
  const props = feature.getProperties();
  const type = feature.getGeometry().getType();
  const styles = [];
  // draw order: areas, buildings, then roads by their OSM layer
  const layerZ = (props.layer || 0) * 10;

  if (type === 'Polygon') {
    const key = Object.keys(areaColors).find((tag) => {
      const [k, v] = tag.split('=');
      return props[k] === v;
    });
    if (key) {
      styles.push(
        cached(
          key,
          () => new Style({fill: new Fill({color: areaColors[key]})}),
        ),
      );
    } else if (props.building) {
      styles.push(
        cached(
          'building',
          () =>
            new Style({
              fill: new Fill({color: '#d9d0c9'}),
              stroke: new Stroke({color: '#bfb3a9', width: 0.5}),
              zIndex: 5,
            }),
        ),
      );
    }
  } else if (type === 'LineString' && props.highway in roads) {
    const [color, width] = roads[props.highway];
    const scale = Math.min(2, Math.max(0.5, 2.4 / resolution));
    styles.push(
      cached(
        `${props.highway}-${layerZ}-${scale}`,
        () =>
          new Style({
            stroke: new Stroke({color, width: width * scale}),
            zIndex: 10 + layerZ + width,
          }),
      ),
    );
    if (props.name && resolution < 2.5) {
      roadLabel.getText().setText(props.name);
      styles.push(roadLabel);
    }
  } else if (type === 'LineString' && props.railway && props.tunnel !== 'yes') {
    styles.push(
      cached(
        'railway',
        () =>
          new Style({
            stroke: new Stroke({color: '#999', width: 1.5}),
            zIndex: 30,
          }),
      ),
    );
  } else if (type === 'Point' && props.name && resolution < 1.2) {
    label.getText().setText(props.name);
    styles.push(label);
  }
  return styles;
}

const source = new Mapsforge({
  url: 'data/mapsforge/vienna.map',
  attributions:
    '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
});

const map = new Map({
  target: 'map',
  layers: [
    new VectorTileLayer({
      source: source,
      style: style,
      declutter: true,
      background: '#f2efe9',
    }),
  ],
  view: source.getView(),
});
