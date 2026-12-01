/**
 * @module ol/source/mapsforge/tile
 */
import Cursor from './Cursor.js';

/**
 * Tile coordinate space used for decoded geometries: a base tile spans
 * `[0, TILE_EXTENT]` in both directions, y pointing down.
 * @type {number}
 */
export const TILE_EXTENT = 4096;

const MICRO = 1e6;

/**
 * @typedef {'Point'|'LineString'|'Polygon'} GeometryKind
 */

/**
 * @typedef {Object} DecodedFeature
 * @property {GeometryKind} kind Geometry type.
 * @property {number} zoomRow Row of the zoom table (0 = the interval's minimum zoom).
 * @property {number} layer OSM layer (-5 to 10).
 * @property {Array<string>} tags Tags as `key=value`.
 * @property {string|undefined} name Name.
 * @property {string|undefined} houseNumber House number.
 * @property {string|undefined} ref Reference.
 * @property {number} subTileMask 4x4 sub-tile bitmask of the base tile.
 * @property {Array<number>} coords Flat coordinates in base tile space.
 * @property {Array<number>} ends Ends of the rings or line in `coords`.
 * @property {number} minX Minimum x.
 * @property {number} minY Minimum y.
 * @property {number} maxX Maximum x.
 * @property {number} maxY Maximum y.
 */

/**
 * @typedef {Object} TileContext
 * @property {number} x Base tile x.
 * @property {number} y Base tile y.
 * @property {number} baseZoom Base zoom of the interval.
 * @property {number} minZoom Minimum zoom of the interval.
 * @property {number} maxZoom Maximum zoom of the interval.
 * @property {Array<string>} poiTags POI tag table.
 * @property {Array<string>} wayTags Way tag table.
 * @property {number} fileVersion File format version.
 * @property {string|undefined} language Preferred language of names.
 */

/**
 * @param {number} x Tile x.
 * @param {number} z Zoom.
 * @return {number} Longitude.
 */
export function tileXToLon(x, z) {
  return (x / 2 ** z) * 360 - 180;
}

/**
 * @param {number} y Tile y.
 * @param {number} z Zoom.
 * @return {number} Latitude.
 */
export function tileYToLat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI;
}

/**
 * @param {number} lon Longitude.
 * @param {number} z Zoom.
 * @return {number} Fractional tile x.
 */
export function lonToTileX(lon, z) {
  return ((lon + 180) / 360) * 2 ** z;
}

/**
 * @param {number} lat Latitude.
 * @param {number} z Zoom.
 * @return {number} Fractional tile y.
 */
export function latToTileY(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * 2 ** z;
}

/**
 * Picks the name for `language` from a multilingual name (file version 4+):
 * `default\rlang\bname\r...`.
 * @param {string} raw Raw name.
 * @param {number} fileVersion File version.
 * @param {string|undefined} language Language.
 * @return {string} Name.
 */
export function localizeName(raw, fileVersion, language) {
  if (fileVersion < 4 || !raw.includes('\r')) {
    return raw;
  }
  const parts = raw.split('\r');
  if (!language) {
    return parts[0];
  }
  const wanted = language.toLowerCase();
  for (let i = 1; i < parts.length; i++) {
    const sep = parts[i].indexOf('\b');
    if (sep >= 0 && parts[i].slice(0, sep).toLowerCase() === wanted) {
      return parts[i].slice(sep + 1);
    }
  }
  return parts[0];
}

/**
 * @param {Cursor} c Cursor.
 * @param {number} count Number of tags.
 * @param {Array<string>} table Tag table.
 * @return {Array<string>} Tags, with variable values (`%b`, `%i`, ...) resolved.
 */
function readTags(c, count, table) {
  /** @type {Array<string>} */
  const tags = [];
  for (let i = 0; i < count; i++) {
    const id = c.vbeU();
    const tag = table[id];
    if (tag === undefined) {
      throw new RangeError(`Tag id ${id} outside the tag table`);
    }
    const eq = tag.indexOf('=');
    const value = eq >= 0 ? tag.slice(eq + 1) : '';
    if (value.length < 2 || value[0] !== '%') {
      tags.push(tag);
      continue;
    }
    const key = tag.slice(0, eq);
    const colour = key.includes(':colour');
    switch (value[1]) {
      case 'b':
        tags.push(`${key}=${(c.byte() << 24) >> 24}`);
        break;
      case 'i': {
        const v = c.i32();
        tags.push(colour ? `${key}=#${(v >>> 0).toString(16)}` : `${key}=${v}`);
        break;
      }
      case 'f':
        tags.push(`${key}=${c.f32()}`);
        break;
      case 'h': {
        const v = c.i16();
        tags.push(
          colour ? `${key}=#${(v & 0xffff).toString(16)}` : `${key}=${v}`,
        );
        break;
      }
      case 's':
        tags.push(`${key}=${c.string()}`);
        break;
      default:
        tags.push(tag);
    }
  }
  return tags;
}

/**
 * Projects microdegrees to the coordinate space of one base tile.
 */
class Projector {
  /**
   * @param {number} tileX Tile x.
   * @param {number} tileY Tile y.
   * @param {number} zoom Zoom.
   */
  constructor(tileX, tileY, zoom) {
    this.tileX = tileX;
    this.tileY = tileY;
    this.n = 2 ** zoom;
  }

  /**
   * @param {number} lonMicro Longitude in microdegrees.
   * @return {number} X.
   */
  x(lonMicro) {
    return (
      (((lonMicro / MICRO + 180) / 360) * this.n - this.tileX) * TILE_EXTENT
    );
  }

  /**
   * @param {number} latMicro Latitude in microdegrees.
   * @return {number} Y.
   */
  y(latMicro) {
    const rad = (latMicro / MICRO) * (Math.PI / 180);
    return (
      (((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * this.n - this.tileY) *
      TILE_EXTENT
    );
  }
}

/**
 * Decodes one tile of a zoom interval.
 * @param {Uint8Array} bytes Tile bytes.
 * @param {TileContext} ctx Context.
 * @return {Array<DecodedFeature>} Features. Unreadable features are skipped.
 */
export function decodeTile(bytes, ctx) {
  const c = new Cursor(bytes);
  const rows = ctx.maxZoom - ctx.minZoom + 1;
  /** @type {Array<number>} */
  const poiCounts = [];
  /** @type {Array<number>} */
  const wayCounts = [];
  for (let r = 0; r < rows; r++) {
    poiCounts.push(c.vbeU());
    wayCounts.push(c.vbeU());
  }
  const firstWayOffset = c.vbeU();
  const wayStart = c.pos + firstWayOffset;

  const originLat = Math.trunc(tileYToLat(ctx.y, ctx.baseZoom) * MICRO);
  const originLon = Math.trunc(tileXToLon(ctx.x, ctx.baseZoom) * MICRO);
  const proj = new Projector(ctx.x, ctx.y, ctx.baseZoom);
  /** @type {Array<DecodedFeature>} */
  const features = [];

  try {
    for (let r = 0; r < rows; r++) {
      for (let i = 0; i < poiCounts[r]; i++) {
        features.push(readPoi(c, ctx, r, originLat, originLon, proj));
      }
    }
  } catch {
    // a corrupt POI block: keep the POIs read so far and continue with the ways
  }

  c.pos = wayStart;
  for (let r = 0; r < rows; r++) {
    for (let i = 0; i < wayCounts[r]; i++) {
      let size;
      try {
        size = c.vbeU();
      } catch {
        return features;
      }
      const end = c.pos + size;
      try {
        readWay(c, ctx, r, originLat, originLon, proj, features);
      } catch {
        // skip a corrupt way, its size tells where the next one starts
      }
      c.pos = end;
    }
  }
  return features;
}

/**
 * @param {Cursor} c Cursor.
 * @param {TileContext} ctx Context.
 * @param {number} zoomRow Zoom row.
 * @param {number} originLat Tile origin latitude (microdegrees).
 * @param {number} originLon Tile origin longitude (microdegrees).
 * @param {Projector} proj Projector.
 * @return {DecodedFeature} POI.
 */
function readPoi(c, ctx, zoomRow, originLat, originLon, proj) {
  const lat = originLat + c.vbeS();
  const lon = originLon + c.vbeS();
  const special = c.byte();
  const layer = (special >> 4) - 5;
  const tags = readTags(c, special & 0x0f, ctx.poiTags);
  const flags = c.byte();
  const name =
    flags & 0x80
      ? localizeName(c.string(), ctx.fileVersion, ctx.language)
      : undefined;
  const houseNumber = flags & 0x40 ? c.string() : undefined;
  if (flags & 0x20) {
    tags.push(`ele=${c.vbeS()}`);
  }
  const x = proj.x(lon);
  const y = proj.y(lat);
  return {
    kind: 'Point',
    zoomRow,
    layer,
    tags,
    name,
    houseNumber,
    ref: undefined,
    subTileMask: 0xffff,
    coords: [x, y],
    ends: [2],
    minX: x,
    minY: y,
    maxX: x,
    maxY: y,
  };
}

/**
 * @param {Cursor} c Cursor.
 * @param {TileContext} ctx Context.
 * @param {number} zoomRow Zoom row.
 * @param {number} originLat Tile origin latitude (microdegrees).
 * @param {number} originLon Tile origin longitude (microdegrees).
 * @param {Projector} proj Projector.
 * @param {Array<DecodedFeature>} out Output.
 */
function readWay(c, ctx, zoomRow, originLat, originLon, proj, out) {
  const subTileMask = c.u16();
  const special = c.byte();
  const layer = (special >> 4) - 5;
  const tags = readTags(c, special & 0x0f, ctx.wayTags);
  const flags = c.byte();
  const name =
    flags & 0x80
      ? localizeName(c.string(), ctx.fileVersion, ctx.language)
      : undefined;
  const houseNumber = flags & 0x40 ? c.string() : undefined;
  const ref = flags & 0x20 ? c.string() : undefined;
  if (flags & 0x10) {
    // label position, not used
    c.vbeS();
    c.vbeS();
  }
  const dataBlocks = flags & 0x08 ? c.vbeU() : 1;
  const doubleDelta = (flags & 0x04) !== 0;

  for (let b = 0; b < dataBlocks; b++) {
    const ringCount = c.vbeU();
    /** @type {Array<Array<number>>} */
    const rings = [];
    for (let r = 0; r < ringCount; r++) {
      const n = c.vbeU();
      // [lat0, lon0, lat1, lon1, ...] in microdegrees
      const ring = new Array(n * 2);
      let prevLat = originLat;
      let prevLon = originLon;
      let offLat = 0;
      let offLon = 0;
      for (let i = 0; i < n; i++) {
        const dLat = c.vbeS();
        const dLon = c.vbeS();
        let lat, lon;
        if (doubleDelta) {
          lat = prevLat + offLat + dLat;
          lon = prevLon + offLon + dLon;
          if (i > 0) {
            offLat = lat - prevLat;
            offLon = lon - prevLon;
          }
        } else {
          lat = prevLat + dLat;
          lon = prevLon + dLon;
        }
        ring[i * 2] = lat;
        ring[i * 2 + 1] = lon;
        prevLat = lat;
        prevLon = lon;
      }
      rings.push(ring);
    }
    const feature = buildWay(rings, proj, {
      zoomRow,
      layer,
      tags,
      name,
      houseNumber,
      ref,
      subTileMask,
    });
    if (feature) {
      out.push(feature);
    }
  }
}

/**
 * @param {Array<number>} c Flat coordinates.
 * @param {number} start Start.
 * @param {number} end End.
 * @return {number} Signed area (positive is clockwise with y down).
 */
function signedArea(c, start, end) {
  let a = 0;
  for (let i = start; i + 3 < end; i += 2) {
    a += c[i] * c[i + 3] - c[i + 2] * c[i + 1];
  }
  return a / 2;
}

/**
 * @param {Array<number>} c Flat coordinates.
 * @param {number} start Start.
 * @param {number} end End.
 */
function reverseRing(c, start, end) {
  for (let i = start, j = end - 2; i < j; i += 2, j -= 2) {
    const x = c[i];
    const y = c[i + 1];
    c[i] = c[j];
    c[i + 1] = c[j + 1];
    c[j] = x;
    c[j + 1] = y;
  }
}

/**
 * @param {Array<number>} ring Ring as `[lat, lon, ...]`.
 * @return {boolean} The first and last point are the same.
 */
function isClosed(ring) {
  const n = ring.length;
  return ring[0] === ring[n - 2] && ring[1] === ring[n - 1];
}

/**
 * A way is a polygon when it has inner rings or its outer ring is closed.
 * Mapsforge has no explicit area flag; a style can still draw a closed way
 * (e.g. a roundabout) as a line.
 * @param {Array<Array<number>>} rings Rings as `[lat, lon, ...]`.
 * @param {Projector} proj Projector.
 * @param {Object} meta Feature metadata.
 * @param {number} meta.zoomRow Zoom row.
 * @param {number} meta.layer Layer.
 * @param {Array<string>} meta.tags Tags.
 * @param {string|undefined} meta.name Name.
 * @param {string|undefined} meta.houseNumber House number.
 * @param {string|undefined} meta.ref Reference.
 * @param {number} meta.subTileMask Sub-tile mask.
 * @return {DecodedFeature|null} Feature.
 */
function buildWay(rings, proj, meta) {
  const usable = rings.filter((r) => r.length >= 4);
  if (usable.length === 0) {
    return null;
  }
  const first = usable[0];
  const polygon = usable.length > 1 || (first.length >= 8 && isClosed(first));
  const lines = polygon ? usable.filter((r) => r.length >= 6) : [first];
  if (lines.length === 0) {
    return null;
  }
  /** @type {Array<number>} */
  const coords = [];
  /** @type {Array<number>} */
  const ends = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  /**
   * @param {number} lat Latitude.
   * @param {number} lon Longitude.
   */
  const push = (lat, lon) => {
    const x = proj.x(lon);
    const y = proj.y(lat);
    coords.push(x, y);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  };
  lines.forEach((ring, ringIndex) => {
    const ringStart = coords.length;
    for (let i = 0; i < ring.length; i += 2) {
      push(ring[i], ring[i + 1]);
    }
    if (polygon && !isClosed(ring)) {
      push(ring[0], ring[1]);
    }
    ends.push(coords.length);
    if (polygon) {
      // outer rings clockwise, holes counter-clockwise in y-down tile space,
      // which is the orientation OpenLayers expects after flipping y
      const area = signedArea(coords, ringStart, coords.length);
      const outer = ringIndex === 0;
      if ((outer && area < 0) || (!outer && area > 0)) {
        reverseRing(coords, ringStart, coords.length);
      }
    }
  });
  return {
    kind: polygon ? 'Polygon' : 'LineString',
    zoomRow: meta.zoomRow,
    layer: meta.layer,
    tags: meta.tags,
    name: meta.name,
    houseNumber: meta.houseNumber,
    ref: meta.ref,
    subTileMask: meta.subTileMask,
    coords,
    ends,
    minX,
    minY,
    maxX,
    maxY,
  };
}

/**
 * Bitmask of the 4x4 sub-tiles of a base tile that a tile `diff` zoom levels
 * deeper covers.
 * @param {number} x Tile x.
 * @param {number} y Tile y.
 * @param {number} diff Zoom difference to the base zoom.
 * @return {number} Mask.
 */
export function subTileMask(x, y, diff) {
  if (diff <= 0) {
    return 0xffff;
  }
  let sx0, sy0, span;
  if (diff === 1) {
    sx0 = (x & 1) * 2;
    sy0 = (y & 1) * 2;
    span = 2;
  } else {
    const shift = diff - 2;
    sx0 = Math.floor(x / 2 ** shift) & 3;
    sy0 = Math.floor(y / 2 ** shift) & 3;
    span = 1;
  }
  let mask = 0;
  for (let dy = 0; dy < span; dy++) {
    for (let dx = 0; dx < span; dx++) {
      mask |= 0x8000 >> ((sy0 + dy) * 4 + (sx0 + dx));
    }
  }
  return mask;
}

/**
 * A decoded feature placed into a requested tile: `x' = x * scale + ox`.
 * @typedef {Object} Placement
 * @property {DecodedFeature} feature Feature.
 * @property {number} scale Scale.
 * @property {number} ox X offset.
 * @property {number} oy Y offset.
 */

const CULL_PAD = 128;

/**
 * Places the features of a base tile into a tile at the same or a deeper zoom.
 * @param {Array<DecodedFeature>} features Features of the base tile.
 * @param {number} z Requested zoom.
 * @param {number} x Requested x.
 * @param {number} y Requested y.
 * @param {number} baseZoom Base zoom.
 * @param {number} baseX Base tile x.
 * @param {number} baseY Base tile y.
 * @param {number} maxRow Highest zoom row to include.
 * @return {Array<Placement>} Placements.
 */
export function placeFromBase(
  features,
  z,
  x,
  y,
  baseZoom,
  baseX,
  baseY,
  maxRow,
) {
  const diff = z - baseZoom;
  const scale = 2 ** diff;
  const ox = (baseX * scale - x) * TILE_EXTENT;
  const oy = (baseY * scale - y) * TILE_EXTENT;
  const mask = subTileMask(x, y, diff);
  /** @type {Array<Placement>} */
  const out = [];
  for (const f of features) {
    if (f.zoomRow > maxRow) {
      continue;
    }
    if (diff > 0) {
      if ((f.subTileMask & mask) === 0) {
        continue;
      }
      if (
        f.maxX * scale + ox < -CULL_PAD ||
        f.minX * scale + ox > TILE_EXTENT + CULL_PAD ||
        f.maxY * scale + oy < -CULL_PAD ||
        f.minY * scale + oy > TILE_EXTENT + CULL_PAD
      ) {
        continue;
      }
    }
    out.push({feature: f, scale, ox, oy});
  }
  return out;
}
