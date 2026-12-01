/**
 * @module ol/source/Mapsforge
 */
import Feature from '../Feature.js';
import TileState from '../TileState.js';
import {getCenter, getHeight, getWidth} from '../extent.js';
import LineString from '../geom/LineString.js';
import Point from '../geom/Point.js';
import Polygon from '../geom/Polygon.js';
import {fromLonLat, toUserCoordinate, transformExtent} from '../proj.js';
import RenderFeature from '../render/Feature.js';
import VectorTileSource from './VectorTile.js';
import MapReader from './mapsforge/MapReader.js';
import {fromBlob, fromUrl} from './mapsforge/byteSource.js';
import {TILE_EXTENT} from './mapsforge/tile.js';

// resolution of zoom level 0 of the EPSG:3857 XYZ tile grid (256 pixel tiles)
const MAX_RESOLUTION = 156543.03392804097;

/**
 * @typedef {Object} Options
 * @property {string} [url] URL of a Mapsforge binary map file (`.map`). The
 * server must support HTTP Range requests; only the header, the tile index and
 * the visible tiles are downloaded.
 * @property {Blob} [blob] The map file as a `Blob`, e.g. a `File` picked by
 * the user or stored in the Origin Private File System. Use this for maps that
 * are already on the device; no network is needed.
 * @property {import("./mapsforge/header.js").ByteSource} [byteSource] Custom
 * reader for the map file, for storage that is neither a URL nor a `Blob`.
 * @property {RequestInit} [fetchOptions] Options for the `fetch()` calls of
 * the `url` option, e.g. `credentials` or `headers`.
 * @property {import("./Source.js").AttributionLike} [attributions] Attributions.
 * @property {boolean} [attributionsCollapsible=true] Attributions are collapsible.
 * @property {string} [language] Preferred language of multilingual names
 * (ISO 639-1 code). Defaults to the default name in the map.
 * @property {typeof import("../Feature.js").default|typeof RenderFeature} [featureClass=RenderFeature]
 * Class of the created features. `RenderFeature` is faster and uses less
 * memory, `Feature` allows editing.
 * @property {number} [maxZoom=22] Maximum zoom level. Zoom levels deeper than
 * the map's deepest zoom interval are cut from its tiles.
 * @property {number} [cacheSize] Initial tile cache size.
 * @property {number} [transition] Duration of the tile opacity transition.
 * @property {number|import("../array.js").NearestDirectionFunction} [zDirection=1]
 * Choose whether to use tiles with a higher or lower zoom level when between
 * integer zoom levels.
 */

/**
 * Properties of the features created from a Mapsforge map:
 * - the map's tags as properties (`highway: 'primary'`, ...),
 * - `layer`: the OSM layer (-5 to 10), useful for draw order,
 * - `name`, `addr:housenumber` and `ref` when the map has them.
 *
 * Mapsforge has no area flag. Ways with a closed outer ring or with inner
 * rings become polygons, other ways become lines. Tiles the map marks as
 * water get an extra polygon with the property `natural: 'sea'`, because
 * Mapsforge maps do not contain the sea itself.
 */

/**
 * @classdesc
 * Source for [Mapsforge](https://github.com/mapsforge/mapsforge) binary map
 * files (format versions 3 to 5), the vector maps used by many offline map
 * apps. A map file can be read from a server that supports HTTP Range
 * requests or from a `Blob`, so existing offline maps can be used in the
 * browser, also without a network.
 *
 * Mapsforge maps contain no styles; give the layer a style that reads the
 * feature properties (OSM tags).
 *
 * ```js
 * import VectorTileLayer from 'ol/layer/VectorTile.js';
 * import Mapsforge from 'ol/source/Mapsforge.js';
 *
 * const layer = new VectorTileLayer({
 *   source: new Mapsforge({url: 'https://example.com/region.map'}),
 *   style: {'stroke-color': '#888', 'stroke-width': 1},
 * });
 * ```
 *
 * @fires import("./Tile.js").TileSourceEvent
 * @api
 */
class Mapsforge extends VectorTileSource {
  /**
   * @param {Options} options Mapsforge options.
   */
  constructor(options) {
    super({
      attributions: options.attributions,
      attributionsCollapsible: options.attributionsCollapsible,
      cacheSize: options.cacheSize,
      maxZoom: options.maxZoom !== undefined ? options.maxZoom : 22,
      overlaps: true,
      projection: 'EPSG:3857',
      state: 'loading',
      tileSize: 256,
      transition: options.transition,
      wrapX: false,
      zDirection: options.zDirection,
    });

    /**
     * @type {typeof import("../Feature.js").default|typeof RenderFeature}
     * @private
     */
    this.featureClass_ = options.featureClass || RenderFeature;

    /**
     * @type {MapReader|null}
     * @private
     */
    this.reader_ = null;

    /**
     * @type {Error|null}
     * @private
     */
    this.error_ = null;

    this.setTileUrlFunction((tileCoord) =>
      this.reader_ ? `mapsforge/${tileCoord.join('/')}` : undefined,
    );
    this.setTileLoadFunction((tile) =>
      this.loadTile_(
        /** @type {import("../VectorTile.js").default<import("../Feature.js").FeatureLike>} */ (
          tile
        ),
      ),
    );

    /** @type {Promise<import("./mapsforge/header.js").ByteSource>} */
    let byteSource;
    if (options.byteSource) {
      byteSource = Promise.resolve(options.byteSource);
    } else if (options.blob) {
      byteSource = Promise.resolve(fromBlob(options.blob));
    } else if (options.url) {
      byteSource = fromUrl(options.url, options.fetchOptions);
    } else {
      byteSource = Promise.reject(
        new Error('Mapsforge needs a url, blob or byteSource option'),
      );
    }

    byteSource
      .then((source) => MapReader.open(source, options.language))
      .then((reader) => {
        this.reader_ = reader;
        this.resolveView_(reader.header);
        this.setState('ready');
      })
      .catch((error) => {
        this.error_ = error;
        // nobody may be waiting for the view: do not report an unhandled rejection
        this.getView().catch(() => {});
        this.viewRejector?.(error);
        this.setState('error');
      });
  }

  /**
   * Resolves `getView()` with the map's start position and zoom, or with the
   * center of the map and a zoom that shows about 1000 pixels of it.
   * @param {import("./mapsforge/header.js").MapHeader} header Header.
   * @private
   */
  resolveView_(header) {
    const extent = /** @type {import("../extent.js").Extent} */ (
      this.getMapExtent()
    );
    const center = header.startPosition
      ? fromLonLat([
          header.startPosition[1] / 1e6,
          header.startPosition[0] / 1e6,
        ])
      : getCenter(extent);
    const width = Math.max(getWidth(extent), getHeight(extent), 1);
    const zoom =
      header.startZoom !== undefined
        ? header.startZoom
        : Math.max(0, Math.floor(Math.log2((MAX_RESOLUTION * 1000) / width)));
    this.viewResolver?.({
      projection: 'EPSG:3857',
      center: toUserCoordinate(center, 'EPSG:3857'),
      zoom: zoom,
    });
  }

  /**
   * The header of the map file, available once the source is `ready`. It
   * holds e.g. the bounding box, the zoom intervals and the tag tables.
   * @return {import("./mapsforge/header.js").MapHeader|null} Header.
   * @api
   */
  getHeader() {
    return this.reader_ ? this.reader_.header : null;
  }

  /**
   * The extent covered by the map, available once the source is `ready`.
   * @param {import("../proj.js").ProjectionLike} [projection] Projection of the extent (default `EPSG:3857`).
   * @return {import("../extent.js").Extent|null} Extent.
   * @api
   */
  getMapExtent(projection) {
    const header = this.getHeader();
    if (!header) {
      return null;
    }
    const b = header.bbox;
    return transformExtent(
      [b.minLon / 1e6, b.minLat / 1e6, b.maxLon / 1e6, b.maxLat / 1e6],
      'EPSG:4326',
      projection || 'EPSG:3857',
    );
  }

  /**
   * The error that made the source state `error`, e.g. an unreadable file.
   * @return {Error|null} Error.
   * @api
   */
  getError() {
    return this.error_;
  }

  /**
   * @param {import("../VectorTile.js").default<import("../Feature.js").FeatureLike>} tile Tile.
   * @private
   */
  loadTile_(tile) {
    tile.setLoader((extent) => {
      const reader = this.reader_;
      if (!reader) {
        tile.onError();
        return;
      }
      const [z, x, y] = tile.getTileCoord();
      reader
        .getTile(z, x, y)
        .then(({placements, water}) => {
          if (tile.getState() !== TileState.LOADING) {
            return;
          }
          const features = placements.map((p) =>
            this.createFeature_(p, extent),
          );
          if (water) {
            features.unshift(this.createSeaFeature_(extent));
          }
          tile.setFeatures(features);
        })
        .catch(() => {
          if (tile.getState() === TileState.LOADING) {
            tile.onError();
          }
        });
    });
  }

  /**
   * @param {import("./mapsforge/tile.js").Placement} placement Placement.
   * @param {import("../extent.js").Extent} extent Tile extent.
   * @return {import("../Feature.js").FeatureLike} Feature.
   * @private
   */
  createFeature_(placement, extent) {
    const {feature, scale, ox, oy} = placement;
    const sx = ((extent[2] - extent[0]) / TILE_EXTENT) * scale;
    const sy = ((extent[3] - extent[1]) / TILE_EXTENT) * scale;
    const tx = extent[0] + ((extent[2] - extent[0]) * ox) / TILE_EXTENT;
    const ty = extent[3] - ((extent[3] - extent[1]) * oy) / TILE_EXTENT;
    const src = feature.coords;
    const flat = new Array(src.length);
    for (let i = 0; i < src.length; i += 2) {
      flat[i] = tx + src[i] * sx;
      flat[i + 1] = ty - src[i + 1] * sy;
    }
    /** @type {Object<string, string|number>} */
    const properties = {layer: feature.layer};
    for (const tag of feature.tags) {
      const eq = tag.indexOf('=');
      if (eq > 0) {
        properties[tag.slice(0, eq)] = tag.slice(eq + 1);
      }
    }
    if (feature.name !== undefined) {
      properties['name'] = feature.name;
    }
    if (feature.houseNumber !== undefined) {
      properties['addr:housenumber'] = feature.houseNumber;
    }
    if (feature.ref !== undefined) {
      properties['ref'] = feature.ref;
    }
    return this.build_(feature.kind, flat, feature.ends, properties);
  }

  /**
   * @param {import("../extent.js").Extent} extent Tile extent.
   * @return {import("../Feature.js").FeatureLike} Feature.
   * @private
   */
  createSeaFeature_(extent) {
    const [minX, minY, maxX, maxY] = extent;
    return this.build_(
      'Polygon',
      [minX, minY, maxX, minY, maxX, maxY, minX, maxY, minX, minY],
      [10],
      {natural: 'sea', layer: -5},
    );
  }

  /**
   * @param {import("./mapsforge/tile.js").GeometryKind} kind Geometry type.
   * @param {Array<number>} flat Flat coordinates.
   * @param {Array<number>} ends Ends.
   * @param {Object<string, string|number>} properties Properties.
   * @return {import("../Feature.js").FeatureLike} Feature.
   * @private
   */
  build_(kind, flat, ends, properties) {
    if (this.featureClass_ === RenderFeature) {
      return new RenderFeature(kind, flat, ends, 2, properties, undefined);
    }
    let geometry;
    if (kind === 'Point') {
      geometry = new Point(flat, 'XY');
    } else if (kind === 'LineString') {
      geometry = new LineString(flat, 'XY');
    } else {
      geometry = new Polygon(flat, 'XY', ends);
    }
    const feature = new Feature(geometry);
    feature.setProperties(properties, true);
    return feature;
  }
}

export default Mapsforge;
