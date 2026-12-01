/**
 * @module ol/source/mapsforge/MapReader
 */
import {readHeader} from './header.js';
import {
  TILE_EXTENT,
  decodeTile,
  latToTileY,
  lonToTileX,
  placeFromBase,
} from './tile.js';

const MICRO = 1e6;
const TWO_POW_32 = 4294967296;
const MAX_INDEX_BYTES = 64 * 1024 * 1024;
const DECODED_CACHE_MAX = 64;

/**
 * @typedef {Object} TileRange
 * @property {number} minX Minimum x.
 * @property {number} maxX Maximum x.
 * @property {number} minY Minimum y.
 * @property {number} maxY Maximum y.
 */

/**
 * @typedef {Object} TilePlacements
 * @property {Array<import("./tile.js").Placement>} placements Features placed into the requested tile.
 * @property {boolean} water The map marks (part of) the tile as water.
 */

/**
 * @param {number} v Fractional tile coordinate.
 * @param {number} z Zoom.
 * @return {number} Tile coordinate clamped to the zoom level.
 */
function clampTile(v, z) {
  return Math.max(0, Math.min(2 ** z - 1, Math.floor(v)));
}

/**
 * @param {import("./header.js").MapBounds} bbox Bounding box.
 * @param {number} z Zoom.
 * @return {TileRange} Tile range covering the box.
 */
export function tileRangeFor(bbox, z) {
  return {
    minX: clampTile(lonToTileX(bbox.minLon / MICRO, z), z),
    maxX: clampTile(lonToTileX(bbox.maxLon / MICRO, z), z),
    minY: clampTile(latToTileY(bbox.maxLat / MICRO, z), z),
    maxY: clampTile(latToTileY(bbox.minLat / MICRO, z), z),
  };
}

/**
 * Tile index of one zoom interval: 5 bytes per base tile, the highest bit
 * marks a water tile, the rest is the offset of the tile in the sub-file.
 */
class TileIndex {
  /**
   * @param {import("./header.js").SubFileInfo} info Zoom interval.
   * @param {TileRange} range Tile range.
   * @param {Uint8Array} index Index bytes.
   */
  constructor(info, range, index) {
    this.info = info;
    this.range = range;
    this.index_ = index;
  }

  /**
   * @param {number} i Entry.
   * @return {{offset: number, water: boolean}} Entry.
   * @private
   */
  entry_(i) {
    const p = i * 5;
    const b = this.index_;
    const low =
      ((b[p + 1] << 24) | (b[p + 2] << 16) | (b[p + 3] << 8) | b[p + 4]) >>> 0;
    return {
      offset: (b[p] & 0x7f) * TWO_POW_32 + low,
      water: (b[p] & 0x80) !== 0,
    };
  }

  /**
   * @param {number} x Base tile x.
   * @param {number} y Base tile y.
   * @return {{offset: number, length: number, water: boolean}|null} Location, or `null` outside the map.
   */
  locate(x, y) {
    const r = this.range;
    if (x < r.minX || x > r.maxX || y < r.minY || y > r.maxY) {
      return null;
    }
    const cols = r.maxX - r.minX + 1;
    const rows = r.maxY - r.minY + 1;
    const i = (y - r.minY) * cols + (x - r.minX);
    const {offset, water} = this.entry_(i);
    const end =
      i + 1 < cols * rows ? this.entry_(i + 1).offset : this.info.size;
    return {offset, length: Math.max(0, end - offset), water};
  }
}

/**
 * Reads tiles of a Mapsforge binary map file for any zoom level: the tiles of
 * an interval's base zoom are read directly, deeper zoom levels are cut from
 * their base tile, and shallower zoom levels merge the base tiles they cover.
 */
class MapReader {
  /**
   * @param {import("./header.js").ByteSource} source Map file.
   * @param {import("./header.js").MapHeader} header Header.
   * @param {string} [language] Preferred language of names.
   */
  constructor(source, header, language) {
    /**
     * @type {import("./header.js").MapHeader}
     */
    this.header = header;

    /**
     * @type {string|undefined}
     */
    this.language = language;

    /**
     * @private
     */
    this.source_ = source;

    /**
     * @type {Map<number, Promise<TileIndex>>}
     * @private
     */
    this.indexes_ = new Map();

    /**
     * @type {Map<string, Array<import("./tile.js").DecodedFeature>|null>}
     * @private
     */
    this.cache_ = new Map();

    /**
     * Several deeper tiles share one base tile; it must be read only once.
     * @type {Map<string, Promise<Array<import("./tile.js").DecodedFeature>|null>>}
     * @private
     */
    this.inflight_ = new Map();
  }

  /**
   * @param {import("./header.js").ByteSource} source Map file.
   * @param {string} [language] Preferred language of names.
   * @return {Promise<MapReader>} Reader.
   */
  static async open(source, language) {
    return new MapReader(source, await readHeader(source), language);
  }

  /**
   * @param {number} z Zoom.
   * @return {number} Index of the zoom interval for `z`, or -1.
   * @private
   */
  intervalFor_(z) {
    const sf = this.header.subFiles;
    const exact = sf.findIndex((s) => z >= s.minZoom && z <= s.maxZoom);
    if (exact >= 0) {
      return exact;
    }
    // beyond the deepest interval, keep cutting its base tiles
    let deepest = 0;
    for (let i = 1; i < sf.length; i++) {
      if (sf[i].maxZoom > sf[deepest].maxZoom) {
        deepest = i;
      }
    }
    return z > sf[deepest].maxZoom ? deepest : -1;
  }

  /**
   * @param {number} i Interval.
   * @return {Promise<TileIndex>} Index.
   * @private
   */
  index_(i) {
    let p = this.indexes_.get(i);
    if (!p) {
      p = this.loadIndex_(this.header.subFiles[i]);
      p.catch(() => this.indexes_.delete(i));
      this.indexes_.set(i, p);
    }
    return p;
  }

  /**
   * @param {import("./header.js").SubFileInfo} info Interval.
   * @return {Promise<TileIndex>} Index.
   * @private
   */
  async loadIndex_(info) {
    const range = tileRangeFor(this.header.bbox, info.baseZoom);
    const count = (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1);
    const bytes = count * 5;
    if (bytes > MAX_INDEX_BYTES || bytes > info.size) {
      throw new Error('The tile index does not fit the zoom interval');
    }
    const index = await this.source_.read(info.start, bytes);
    if (index.length < bytes) {
      throw new Error('Truncated tile index');
    }
    return new TileIndex(info, range, index);
  }

  /**
   * @param {number} i Interval.
   * @param {number} x Base tile x.
   * @param {number} y Base tile y.
   * @return {Promise<{features: Array<import("./tile.js").DecodedFeature>|null, water: boolean}>} Decoded base tile.
   * @private
   */
  async decoded_(i, x, y) {
    const index = await this.index_(i);
    const loc = index.locate(x, y);
    if (!loc) {
      return {features: null, water: false};
    }
    const key = `${i}/${x}/${y}`;
    if (this.cache_.has(key)) {
      // move to the end: least recently used first
      const hit = this.cache_.get(key) || null;
      this.cache_.delete(key);
      this.cache_.set(key, hit);
      return {features: hit, water: loc.water};
    }
    let pending = this.inflight_.get(key);
    if (!pending) {
      pending = this.readTile_(index.info, x, y, loc.offset, loc.length);
      pending.finally(() => this.inflight_.delete(key)).catch(() => {});
      this.inflight_.set(key, pending);
    }
    const features = await pending;
    this.cache_.set(key, features);
    if (this.cache_.size > DECODED_CACHE_MAX) {
      const oldest = this.cache_.keys().next().value;
      if (oldest !== undefined) {
        this.cache_.delete(oldest);
      }
    }
    return {features, water: loc.water};
  }

  /**
   * @param {import("./header.js").SubFileInfo} sf Interval.
   * @param {number} x Base tile x.
   * @param {number} y Base tile y.
   * @param {number} offset Offset in the sub-file.
   * @param {number} length Length.
   * @return {Promise<Array<import("./tile.js").DecodedFeature>|null>} Features.
   * @private
   */
  async readTile_(sf, x, y, offset, length) {
    if (length <= 0) {
      return null;
    }
    const bytes = await this.source_.read(sf.start + offset, length);
    if (bytes.length !== length) {
      throw new Error('Short read from the map file');
    }
    return decodeTile(bytes, {
      x,
      y,
      baseZoom: sf.baseZoom,
      minZoom: sf.minZoom,
      maxZoom: sf.maxZoom,
      poiTags: this.header.poiTags,
      wayTags: this.header.wayTags,
      fileVersion: this.header.fileVersion,
      language: this.language,
    });
  }

  /**
   * Features of tile `z/x/y` in the XYZ tile scheme, in that tile's
   * `[0, TILE_EXTENT]` coordinate space.
   * @param {number} z Zoom.
   * @param {number} x X.
   * @param {number} y Y.
   * @return {Promise<TilePlacements>} Placements.
   */
  async getTile(z, x, y) {
    const i = this.intervalFor_(z);
    if (i < 0) {
      return {placements: [], water: false};
    }
    const sf = this.header.subFiles[i];
    const maxRow = Math.min(z, sf.maxZoom) - sf.minZoom;

    if (z >= sf.baseZoom) {
      const shift = 2 ** (z - sf.baseZoom);
      const baseX = Math.floor(x / shift);
      const baseY = Math.floor(y / shift);
      const {features, water} = await this.decoded_(i, baseX, baseY);
      if (!features) {
        return {placements: [], water};
      }
      return {
        placements: placeFromBase(
          features,
          z,
          x,
          y,
          sf.baseZoom,
          baseX,
          baseY,
          maxRow,
        ),
        water,
      };
    }

    const n = 2 ** (sf.baseZoom - z);
    const r = (await this.index_(i)).range;
    const x0 = Math.max(x * n, r.minX);
    const x1 = Math.min(x * n + n - 1, r.maxX);
    const y0 = Math.max(y * n, r.minY);
    const y1 = Math.min(y * n + n - 1, r.maxY);
    /** @type {Array<Array<number>>} */
    const children = [];
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        children.push([cx, cy]);
      }
    }
    const decoded = await Promise.all(
      children.map(([cx, cy]) => this.decoded_(i, cx, cy)),
    );
    const scale = 1 / n;
    /** @type {Array<import("./tile.js").Placement>} */
    const placements = [];
    let water = false;
    decoded.forEach((res, k) => {
      water = water || res.water;
      if (!res.features) {
        return;
      }
      const [cx, cy] = children[k];
      const ox = (cx * scale - x) * TILE_EXTENT;
      const oy = (cy * scale - y) * TILE_EXTENT;
      for (const f of res.features) {
        if (f.zoomRow <= Math.max(0, maxRow)) {
          placements.push({feature: f, scale, ox, oy});
        }
      }
    });
    return {placements, water};
  }
}

export default MapReader;
