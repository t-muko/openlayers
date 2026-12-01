import {assert} from 'chai';
import Feature from '../../../../../src/ol/Feature.js';
import Map from '../../../../../src/ol/Map.js';
import View from '../../../../../src/ol/View.js';
import VectorTileLayer from '../../../../../src/ol/layer/VectorTile.js';
import {fromLonLat, toLonLat} from '../../../../../src/ol/proj.js';
import Mapsforge from '../../../../../src/ol/source/Mapsforge.js';
import MapReader from '../../../../../src/ol/source/mapsforge/MapReader.js';
import {
  fromBlob,
  fromUrl,
} from '../../../../../src/ol/source/mapsforge/byteSource.js';
import {TILE_EXTENT} from '../../../../../src/ol/source/mapsforge/tile.js';
import {buildTestMap, tileOf} from './mapsforge/writer.js';

const BASE = 14;
const CENTER = {lat: 48.209, lon: 16.37};
const BASE_TILE = tileOf(CENTER.lat, CENTER.lon, BASE);

function tileLon(x, z) {
  return (x / 2 ** z) * 360 - 180;
}
function tileLat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI;
}
// a point at fractions (fx, fy) of the base tile, fy measured from the top
function at(fx, fy) {
  return {
    lon: tileLon(BASE_TILE.x + fx, BASE),
    lat: tileLat(BASE_TILE.y + fy, BASE),
  };
}

const POI_TAGS = ['amenity=cafe', 'ele=%i'];
const WAY_TAGS = ['highway=primary', 'building=yes', 'natural=water'];

const SQUARE = [at(0.1, 0.1), at(0.2, 0.1), at(0.2, 0.2), at(0.1, 0.2)];
SQUARE.push(SQUARE[0]);

function sampleMap(extra) {
  return buildTestMap(
    Object.assign(
      {
        bbox: {minLat: 48.2, minLon: 16.355, maxLat: 48.218, maxLon: 16.385},
        poiTags: POI_TAGS,
        wayTags: WAY_TAGS,
        languages: 'de,en',
        comment: 'test map',
        intervals: [
          {
            base: BASE,
            min: 12,
            max: 21,
            tiles: {
              [`${BASE_TILE.x},${BASE_TILE.y}`]: {
                pois: [
                  Object.assign(at(0.5, 0.5), {
                    zoom: 12,
                    tagIds: [0],
                    name: 'Café\rde\bKaffeehaus\ren\bCoffee house',
                  }),
                  Object.assign(at(0.6, 0.6), {
                    zoom: 17,
                    tagIds: [1],
                    tagValues: [(w) => w.i32(171)],
                  }),
                ],
                ways: [
                  {
                    zoom: 12,
                    tagIds: [0],
                    name: 'Ring',
                    ref: 'B1',
                    layer: 1,
                    blocks: [[[at(0, 0.9), at(0.5, 0.9), at(1, 0.95)]]],
                  },
                  {
                    zoom: 12,
                    tagIds: [0],
                    name: 'Double',
                    doubleDelta: true,
                    blocks: [[[at(0, 0.8), at(0.5, 0.8), at(1, 0.85)]]],
                  },
                  {
                    zoom: 14,
                    tagIds: [1],
                    houseNumber: '7',
                    // only in the top left sub-tile of the base tile
                    subTileMask: 0x8000,
                    blocks: [[SQUARE]],
                  },
                ],
              },
            },
          },
        ],
      },
      extra,
    ),
  );
}

function blobOf(bytes) {
  return new Blob([bytes]);
}

function byName(placements, name) {
  return placements.find((p) => p.feature.name === name);
}

describe('ol/source/Mapsforge', function () {
  describe('MapReader', function () {
    it('reads the header', async function () {
      const reader = await MapReader.open(fromBlob(blobOf(sampleMap())));
      const h = reader.header;
      assert.strictEqual(h.fileVersion, 5);
      assert.strictEqual(h.comment, 'test map');
      assert.strictEqual(h.languages, 'de,en');
      assert.deepEqual(h.poiTags, POI_TAGS);
      assert.deepEqual(h.wayTags, WAY_TAGS);
      assert.strictEqual(h.subFiles.length, 1);
      assert.strictEqual(h.subFiles[0].baseZoom, BASE);
      assert.strictEqual(h.bbox.minLat, 48200000);
    });

    it('rejects a file that is not a Mapsforge map', async function () {
      const bytes = new TextEncoder().encode('x'.repeat(200));
      try {
        await MapReader.open(fromBlob(blobOf(bytes)));
        assert.fail('should have thrown');
      } catch (e) {
        assert.match(e.message, /Not a Mapsforge/);
      }
    });

    it('rejects a file whose size does not match its header', async function () {
      const bytes = sampleMap();
      const longer = new Uint8Array(bytes.length + 10);
      longer.set(bytes);
      try {
        await MapReader.open(fromBlob(blobOf(longer)));
        assert.fail('should have thrown');
      } catch (e) {
        assert.match(e.message, /does not match/);
      }
    });

    it('decodes POIs and ways of a base tile', async function () {
      const reader = await MapReader.open(fromBlob(blobOf(sampleMap())));
      const {placements} = await reader.getTile(BASE, BASE_TILE.x, BASE_TILE.y);
      // the POI of zoom 17 is not shown at the base zoom 14
      assert.strictEqual(placements.length, 4);

      const cafe = byName(placements, 'Café');
      assert.strictEqual(cafe.feature.kind, 'Point');
      assert.deepEqual(cafe.feature.tags, ['amenity=cafe']);
      assert.closeTo(cafe.feature.coords[0], TILE_EXTENT / 2, 0.5);
      assert.closeTo(cafe.feature.coords[1], TILE_EXTENT / 2, 0.5);

      const ring = byName(placements, 'Ring');
      assert.strictEqual(ring.feature.kind, 'LineString');
      assert.strictEqual(ring.feature.layer, 1);
      assert.strictEqual(ring.feature.ref, 'B1');
      assert.strictEqual(ring.feature.coords.length, 6);

      const building = placements.find((p) => p.feature.houseNumber === '7');
      assert.strictEqual(building.feature.kind, 'Polygon');
      assert.deepEqual(building.feature.tags, ['building=yes']);
      assert.deepEqual(building.feature.ends, [10]);
    });

    it('decodes double delta coordinates like single delta ones', async function () {
      const reader = await MapReader.open(fromBlob(blobOf(sampleMap())));
      const {placements} = await reader.getTile(BASE, BASE_TILE.x, BASE_TILE.y);
      const coords = byName(placements, 'Double').feature.coords;
      const expected = [0, 0.8, 0.5, 0.8, 1, 0.85];
      for (let i = 0; i < 6; i += 2) {
        assert.closeTo(coords[i], expected[i] * TILE_EXTENT, 0.5);
      }
    });

    it('resolves variable tag values and localized names', async function () {
      const reader = await MapReader.open(fromBlob(blobOf(sampleMap())), 'de');
      const {placements} = await reader.getTile(
        17,
        BASE_TILE.x * 8 + 4,
        BASE_TILE.y * 8 + 4,
      );
      assert.isOk(byName(placements, 'Kaffeehaus'));
      const peak = placements.find((p) => p.feature.tags.includes('ele=171'));
      assert.isOk(peak, 'POI with a %i tag value');
    });

    it('cuts deeper zoom levels from the base tile', async function () {
      const reader = await MapReader.open(fromBlob(blobOf(sampleMap())));
      // zoom 16, top left child: the building is in its sub-tile
      const topLeft = await reader.getTile(
        16,
        BASE_TILE.x * 4,
        BASE_TILE.y * 4,
      );
      const building = topLeft.placements.find(
        (p) => p.feature.houseNumber === '7',
      );
      assert.isOk(building);
      assert.strictEqual(building.scale, 4);
      // bottom right child: neither the building nor the POI at 0.5/0.5
      const bottomRight = await reader.getTile(
        16,
        BASE_TILE.x * 4 + 3,
        BASE_TILE.y * 4 + 3,
      );
      assert.isUndefined(
        bottomRight.placements.find((p) => p.feature.houseNumber === '7'),
      );
    });

    it('merges base tiles for shallower zoom levels', async function () {
      const reader = await MapReader.open(fromBlob(blobOf(sampleMap())));
      const {placements} = await reader.getTile(
        12,
        Math.floor(BASE_TILE.x / 4),
        Math.floor(BASE_TILE.y / 4),
      );
      const cafe = byName(placements, 'Café');
      assert.isOk(cafe);
      assert.strictEqual(cafe.scale, 0.25);
      // zoom 14 features are not shown at zoom 12
      assert.isUndefined(placements.find((p) => p.feature.houseNumber === '7'));
    });
  });

  describe('source', function () {
    let target, map;

    afterEach(function () {
      if (map) {
        disposeMap(map);
        map = undefined;
      }
    });

    function whenReady(source) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const state = source.getState();
          if (state === 'ready') {
            resolve();
          } else if (state === 'error') {
            reject(source.getError());
          } else {
            source.once('change', check);
          }
        };
        check();
      });
    }

    async function renderedFeatures(source) {
      await whenReady(source);
      target = document.createElement('div');
      Object.assign(target.style, {
        position: 'absolute',
        left: '0px',
        top: '0px',
        width: '256px',
        height: '256px',
      });
      document.body.appendChild(target);
      const layer = new VectorTileLayer({source});
      map = new Map({
        target,
        layers: [layer],
        view: new View({
          center: fromLonLat([at(0.5, 0.5).lon, at(0.5, 0.5).lat]),
          zoom: 14,
        }),
      });
      await new Promise((resolve) => map.once('rendercomplete', resolve));
      return layer.getFeaturesInExtent(map.getView().calculateExtent());
    }

    it('reads a map from a Blob', async function () {
      const source = new Mapsforge({
        blob: blobOf(sampleMap()),
        featureClass: Feature,
      });
      const features = await renderedFeatures(source);
      assert.isAbove(features.length, 0);
      assert.strictEqual(source.getHeader().comment, 'test map');

      const cafe = features.find((f) => f.get('name') === 'Café');
      assert.isOk(cafe);
      assert.strictEqual(cafe.get('amenity'), 'cafe');
      assert.strictEqual(cafe.getGeometry().getType(), 'Point');
      const [lon, lat] = toLonLat(cafe.getGeometry().getCoordinates());
      assert.closeTo(lon, at(0.5, 0.5).lon, 1e-5);
      assert.closeTo(lat, at(0.5, 0.5).lat, 1e-5);

      const ring = features.find((f) => f.get('name') === 'Ring');
      assert.strictEqual(ring.get('highway'), 'primary');
      assert.strictEqual(ring.get('layer'), 1);
      assert.strictEqual(ring.get('ref'), 'B1');
    });

    it('reports the map extent', async function () {
      const source = new Mapsforge({blob: blobOf(sampleMap())});
      await whenReady(source);
      const extent = source.getMapExtent('EPSG:4326');
      assert.closeTo(extent[0], 16.355, 1e-6);
      assert.closeTo(extent[1], 48.2, 1e-6);
      assert.closeTo(extent[2], 16.385, 1e-6);
      assert.closeTo(extent[3], 48.218, 1e-6);
    });

    it('provides a view centered on the map', async function () {
      const source = new Mapsforge({blob: blobOf(sampleMap())});
      const view = await source.getView();
      const [lon, lat] = toLonLat(view.center);
      assert.closeTo(lon, 16.37, 1e-6);
      assert.closeTo(lat, 48.209, 1e-3);
      assert.isAbove(view.zoom, 12);
      assert.isBelow(view.zoom, 18);
    });

    it('creates RenderFeatures by default', async function () {
      const source = new Mapsforge({blob: blobOf(sampleMap())});
      const features = await renderedFeatures(source);
      const cafe = features.find((f) => f.get('name') === 'Café');
      assert.isOk(cafe);
      assert.strictEqual(cafe.constructor.name, 'RenderFeature');
    });

    it('adds a sea polygon to water tiles', async function () {
      const bytes = sampleMap();
      // rebuild the map with the base tile marked as water
      const water = buildTestMap({
        bbox: {minLat: 48.2, minLon: 16.355, maxLat: 48.218, maxLon: 16.385},
        poiTags: POI_TAGS,
        wayTags: WAY_TAGS,
        intervals: [
          {
            base: BASE,
            min: 12,
            max: 21,
            tiles: {[`${BASE_TILE.x},${BASE_TILE.y}`]: {water: true}},
          },
        ],
      });
      assert.isAbove(bytes.length, water.length);
      const source = new Mapsforge({blob: blobOf(water)});
      const features = await renderedFeatures(source);
      assert.isOk(features.find((f) => f.get('natural') === 'sea'));
    });

    it('goes to the error state for an unreadable file', async function () {
      const source = new Mapsforge({
        blob: blobOf(new TextEncoder().encode('x'.repeat(200))),
      });
      try {
        await whenReady(source);
        assert.fail('should have failed');
      } catch {
        assert.strictEqual(source.getState(), 'error');
        assert.match(source.getError().message, /Not a Mapsforge/);
      }
    });
  });

  describe('fromUrl', function () {
    let originalFetch;
    beforeEach(function () {
      originalFetch = window.fetch;
    });
    afterEach(function () {
      window.fetch = originalFetch;
    });

    function serve(bytes, {ignoreRange = false} = {}) {
      const requests = [];
      window.fetch = async (url, init) => {
        const headers = new Headers(init && init.headers);
        const range = headers.get('Range');
        requests.push({method: init && init.method, range});
        if (init && init.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: {'Content-Length': String(bytes.length)},
          });
        }
        if (!range || ignoreRange) {
          return new Response(bytes, {status: 200});
        }
        const [, start, end] = /bytes=(\d+)-(\d+)/.exec(range).map(Number);
        return new Response(bytes.slice(start, end + 1), {
          status: 206,
          headers: {
            'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
          },
        });
      };
      return requests;
    }

    it('reads only the requested ranges', async function () {
      const bytes = sampleMap();
      const requests = serve(bytes);
      const reader = await MapReader.open(
        await fromUrl('https://example.com/test.map'),
      );
      const {placements} = await reader.getTile(BASE, BASE_TILE.x, BASE_TILE.y);
      assert.isOk(byName(placements, 'Café'));
      assert.strictEqual(requests[0].method, 'HEAD');
      assert.isTrue(requests.slice(1).every((r) => r.range));
    });

    it('fails when the server ignores Range requests', async function () {
      serve(sampleMap(), {ignoreRange: true});
      try {
        await MapReader.open(await fromUrl('https://example.com/test.map'));
        assert.fail('should have thrown');
      } catch (e) {
        assert.match(e.message, /Range/);
      }
    });
  });
});
