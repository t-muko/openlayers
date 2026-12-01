/**
 * @module ol/source/mapsforge/header
 */
import Cursor from './Cursor.js';

/**
 * @typedef {Object} SubFileInfo
 * @property {number} baseZoom Base zoom level of the zoom interval.
 * @property {number} minZoom Minimum zoom level of the zoom interval.
 * @property {number} maxZoom Maximum zoom level of the zoom interval.
 * @property {number} start Offset of the sub-file in the map file.
 * @property {number} size Size of the sub-file in bytes.
 */

/**
 * Bounding box in microdegrees.
 * @typedef {Object} MapBounds
 * @property {number} minLat Minimum latitude.
 * @property {number} minLon Minimum longitude.
 * @property {number} maxLat Maximum latitude.
 * @property {number} maxLon Maximum longitude.
 */

/**
 * @typedef {Object} MapHeader
 * @property {number} fileVersion File format version (3 to 5).
 * @property {number} fileSize File size in bytes.
 * @property {number} createdAt Creation time (milliseconds since the epoch).
 * @property {MapBounds} bbox Bounding box.
 * @property {number} tileSize Tile size in pixels.
 * @property {string} projection Projection name.
 * @property {number} flags Header flags.
 * @property {Array<number>|undefined} startPosition Start position as `[lat, lon]` in microdegrees.
 * @property {number|undefined} startZoom Start zoom level.
 * @property {string|undefined} languages Preferred languages, comma separated.
 * @property {string|undefined} comment Comment.
 * @property {string|undefined} createdBy Name of the program that created the file.
 * @property {Array<string>} poiTags POI tag table (`key=value`).
 * @property {Array<string>} wayTags Way tag table (`key=value`).
 * @property {Array<SubFileInfo>} subFiles Zoom intervals.
 */

/**
 * @typedef {Object} ByteSource
 * @property {number} size Size of the map file in bytes.
 * @property {function(number, number): Promise<Uint8Array>} read Reads `length` bytes from `offset`.
 */

const MAGIC = 'mapsforge binary OSM';
const FIXED_PREFIX = 24;
const MAX_HEADER_BYTES = 4 * 1024 * 1024;

/**
 * Reads and validates the header of a Mapsforge binary map file.
 * @param {ByteSource} source Map file.
 * @return {Promise<MapHeader>} Header.
 */
export async function readHeader(source) {
  if (source.size < FIXED_PREFIX + 16) {
    throw new Error('The file is too small to be a Mapsforge map');
  }
  const prefix = await source.read(0, FIXED_PREFIX);
  if (new TextDecoder().decode(prefix.subarray(0, MAGIC.length)) !== MAGIC) {
    throw new Error('Not a Mapsforge binary map file');
  }
  const headerSize = new Cursor(prefix, MAGIC.length).u32();
  if (headerSize < 32 || headerSize > MAX_HEADER_BYTES) {
    throw new Error('Invalid Mapsforge header size');
  }
  const buf = await source.read(0, FIXED_PREFIX + headerSize);
  if (buf.length < FIXED_PREFIX + headerSize) {
    throw new Error('Truncated Mapsforge header');
  }
  const header = parseHeader(new Cursor(buf, FIXED_PREFIX));

  if (header.fileVersion < 3 || header.fileVersion > 5) {
    throw new Error(`Unsupported Mapsforge file version ${header.fileVersion}`);
  }
  if (header.flags & 0x80) {
    throw new Error('Map files with debug information are not supported');
  }
  if (header.tileSize !== 256) {
    throw new Error(`Unsupported Mapsforge tile size ${header.tileSize}`);
  }
  if (header.projection !== 'Mercator') {
    throw new Error(`Unsupported Mapsforge projection ${header.projection}`);
  }
  if (header.fileSize !== source.size) {
    throw new Error(
      `File size ${source.size} does not match the size ${header.fileSize} declared in the header`,
    );
  }
  const headerEnd = FIXED_PREFIX + headerSize;
  if (header.subFiles.length === 0) {
    throw new Error('The map has no zoom intervals');
  }
  for (const s of header.subFiles) {
    if (
      s.minZoom > s.baseZoom ||
      s.baseZoom > s.maxZoom ||
      s.start < headerEnd ||
      s.size <= 0 ||
      s.start + s.size > header.fileSize
    ) {
      throw new Error('A zoom interval lies outside the file');
    }
  }
  return header;
}

/**
 * @param {Cursor} c Cursor positioned after the magic and the header size.
 * @return {MapHeader} Header.
 */
function parseHeader(c) {
  const fileVersion = c.i32();
  const fileSize = c.i64();
  const createdAt = c.i64();
  const bbox = {
    minLat: c.i32(),
    minLon: c.i32(),
    maxLat: c.i32(),
    maxLon: c.i32(),
  };
  const tileSize = c.u16();
  const projection = c.string();
  const flags = c.byte();
  const startPosition = flags & 0x40 ? [c.i32(), c.i32()] : undefined;
  const startZoom = flags & 0x20 ? c.byte() : undefined;
  const languages = flags & 0x10 ? c.string() : undefined;
  const comment = flags & 0x08 ? c.string() : undefined;
  const createdBy = flags & 0x04 ? c.string() : undefined;
  const poiTags = readTagTable(c);
  const wayTags = readTagTable(c);
  const intervals = c.byte();
  /** @type {Array<SubFileInfo>} */
  const subFiles = [];
  for (let i = 0; i < intervals; i++) {
    subFiles.push({
      baseZoom: c.byte(),
      minZoom: c.byte(),
      maxZoom: c.byte(),
      start: c.i64(),
      size: c.i64(),
    });
  }
  return {
    fileVersion,
    fileSize,
    createdAt,
    bbox,
    tileSize,
    projection,
    flags,
    startPosition,
    startZoom,
    languages,
    comment,
    createdBy,
    poiTags,
    wayTags,
    subFiles,
  };
}

/**
 * @param {Cursor} c Cursor.
 * @return {Array<string>} Tags.
 */
function readTagTable(c) {
  const n = c.u16();
  /** @type {Array<string>} */
  const tags = [];
  for (let i = 0; i < n; i++) {
    tags.push(c.string());
  }
  return tags;
}
