// Writes small Mapsforge binary map files for tests.

const MICRO = 1e6;

function micro(deg) {
  return Math.trunc(deg * MICRO);
}

function lonToTileX(lon, z) {
  return ((lon + 180) / 360) * 2 ** z;
}

function latToTileY(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * 2 ** z;
}

function tileXToLon(x, z) {
  return (x / 2 ** z) * 360 - 180;
}

function tileYToLat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI;
}

function clampTile(v, z) {
  return Math.max(0, Math.min(2 ** z - 1, Math.floor(v)));
}

class ByteWriter {
  constructor() {
    this.bytes = [];
  }
  u8(v) {
    this.bytes.push(v & 0xff);
  }
  u16(v) {
    this.u8(v >> 8);
    this.u8(v);
  }
  i32(v) {
    this.u8(v >>> 24);
    this.u8(v >>> 16);
    this.u8(v >>> 8);
    this.u8(v);
  }
  i64(v) {
    this.i32(Math.floor(v / 4294967296));
    this.i32(v >>> 0);
  }
  vbeU(v) {
    while (v >= 128) {
      this.u8((v % 128) | 0x80);
      v = Math.floor(v / 128);
    }
    this.u8(v);
  }
  vbeS(v) {
    const sign = v < 0 ? 0x40 : 0;
    let m = Math.abs(v);
    while (m >= 0x40) {
      this.u8((m % 128) | 0x80);
      m = Math.floor(m / 128);
    }
    this.u8(m | sign);
  }
  string(s) {
    const enc = new TextEncoder().encode(s);
    this.vbeU(enc.length);
    this.raw(enc);
  }
  raw(b) {
    for (let i = 0; i < b.length; i++) {
      this.bytes.push(b[i]);
    }
  }
  toBytes() {
    return Uint8Array.from(this.bytes);
  }
}

export function tileOf(lat, lon, z) {
  return {x: Math.floor(lonToTileX(lon, z)), y: Math.floor(latToTileY(lat, z))};
}

function tileRange(bbox, z) {
  return {
    minX: clampTile(lonToTileX(bbox.minLon, z), z),
    maxX: clampTile(lonToTileX(bbox.maxLon, z), z),
    minY: clampTile(latToTileY(bbox.maxLat, z), z),
    maxY: clampTile(latToTileY(bbox.minLat, z), z),
  };
}

function encodeTile(tile, x, y, interval) {
  const originLat = micro(tileYToLat(y, interval.base));
  const originLon = micro(tileXToLon(x, interval.base));
  const rows = interval.max - interval.min + 1;
  const clampZoom = (z) => Math.max(interval.min, Math.min(interval.max, z));
  const byZoom = (a, b) => clampZoom(a.zoom) - clampZoom(b.zoom);
  const pois = [...(tile.pois || [])].sort(byZoom);
  const ways = [...(tile.ways || [])].sort(byZoom);

  const out = new ByteWriter();
  for (let r = 0; r < rows; r++) {
    const z = interval.min + r;
    out.vbeU(pois.filter((p) => clampZoom(p.zoom) === z).length);
    out.vbeU(ways.filter((w) => clampZoom(w.zoom) === z).length);
  }

  const poiBytes = new ByteWriter();
  for (const p of pois) {
    poiBytes.vbeS(micro(p.lat) - originLat);
    poiBytes.vbeS(micro(p.lon) - originLon);
    poiBytes.u8((((p.layer || 0) + 5) << 4) | p.tagIds.length);
    p.tagIds.forEach((t) => poiBytes.vbeU(t));
    (p.tagValues || []).forEach((write) => write(poiBytes));
    poiBytes.u8(
      (p.name !== undefined ? 0x80 : 0) |
        (p.houseNumber !== undefined ? 0x40 : 0) |
        (p.elevation !== undefined ? 0x20 : 0),
    );
    if (p.name !== undefined) {
      poiBytes.string(p.name);
    }
    if (p.houseNumber !== undefined) {
      poiBytes.string(p.houseNumber);
    }
    if (p.elevation !== undefined) {
      poiBytes.vbeS(p.elevation);
    }
  }

  const wayBytes = new ByteWriter();
  for (const w of ways) {
    const body = new ByteWriter();
    body.u16(w.subTileMask !== undefined ? w.subTileMask : 0xffff);
    body.u8((((w.layer || 0) + 5) << 4) | w.tagIds.length);
    w.tagIds.forEach((t) => body.vbeU(t));
    body.u8(
      (w.name !== undefined ? 0x80 : 0) |
        (w.houseNumber !== undefined ? 0x40 : 0) |
        (w.ref !== undefined ? 0x20 : 0) |
        (w.blocks.length > 1 ? 0x08 : 0) |
        (w.doubleDelta ? 0x04 : 0),
    );
    if (w.name !== undefined) {
      body.string(w.name);
    }
    if (w.houseNumber !== undefined) {
      body.string(w.houseNumber);
    }
    if (w.ref !== undefined) {
      body.string(w.ref);
    }
    if (w.blocks.length > 1) {
      body.vbeU(w.blocks.length);
    }
    for (const block of w.blocks) {
      body.vbeU(block.length);
      for (const ring of block) {
        body.vbeU(ring.length);
        let prevLat = originLat;
        let prevLon = originLon;
        let offLat = 0;
        let offLon = 0;
        ring.forEach((pt, i) => {
          const lat = micro(pt.lat);
          const lon = micro(pt.lon);
          if (w.doubleDelta) {
            body.vbeS(lat - prevLat - offLat);
            body.vbeS(lon - prevLon - offLon);
            if (i > 0) {
              offLat = lat - prevLat;
              offLon = lon - prevLon;
            }
          } else {
            body.vbeS(lat - prevLat);
            body.vbeS(lon - prevLon);
          }
          prevLat = lat;
          prevLon = lon;
        });
      }
    }
    const bodyBytes = body.toBytes();
    wayBytes.vbeU(bodyBytes.length);
    wayBytes.raw(bodyBytes);
  }

  const poiRaw = poiBytes.toBytes();
  out.vbeU(poiRaw.length);
  out.raw(poiRaw);
  out.raw(wayBytes.toBytes());
  return out.toBytes();
}

function buildSubFile(interval, bbox) {
  const {minX, maxX, minY, maxY} = tileRange(bbox, interval.base);
  const count = (maxX - minX + 1) * (maxY - minY + 1);
  const tiles = [];
  const offsets = [];
  const water = [];
  let cursor = count * 5;
  for (let ty = minY; ty <= maxY; ty++) {
    for (let tx = minX; tx <= maxX; tx++) {
      const spec = interval.tiles[`${tx},${ty}`];
      offsets.push(cursor);
      water.push(!!(spec && spec.water));
      if (
        spec &&
        ((spec.pois && spec.pois.length) || (spec.ways && spec.ways.length))
      ) {
        const bytes = encodeTile(spec, tx, ty, interval);
        tiles.push(bytes);
        cursor += bytes.length;
      }
    }
  }
  const out = new ByteWriter();
  for (let i = 0; i < count; i++) {
    const off = offsets[i];
    out.u8(((water[i] ? 0x80 : 0) | Math.floor(off / 4294967296)) & 0xff);
    out.u8(off >>> 24);
    out.u8(off >>> 16);
    out.u8(off >>> 8);
    out.u8(off);
  }
  tiles.forEach((t) => out.raw(t));
  return out.toBytes();
}

function buildHeader(opts, starts, sizes, fileSize) {
  const body = new ByteWriter();
  body.i32(opts.version || 5);
  body.i64(opts.fileSizeOverride || fileSize);
  body.i64(1792460556198);
  body.i32(micro(opts.bbox.minLat));
  body.i32(micro(opts.bbox.minLon));
  body.i32(micro(opts.bbox.maxLat));
  body.i32(micro(opts.bbox.maxLon));
  body.u16(opts.tileSize || 256);
  body.string(opts.projection || 'Mercator');
  body.u8(
    (opts.startZoom !== undefined ? 0x20 : 0) |
      (opts.languages !== undefined ? 0x10 : 0) |
      (opts.comment !== undefined ? 0x08 : 0) |
      (opts.createdBy !== undefined ? 0x04 : 0),
  );
  if (opts.startZoom !== undefined) {
    body.u8(opts.startZoom);
  }
  if (opts.languages !== undefined) {
    body.string(opts.languages);
  }
  if (opts.comment !== undefined) {
    body.string(opts.comment);
  }
  if (opts.createdBy !== undefined) {
    body.string(opts.createdBy);
  }
  body.u16(opts.poiTags.length);
  opts.poiTags.forEach((t) => body.string(t));
  body.u16(opts.wayTags.length);
  opts.wayTags.forEach((t) => body.string(t));
  body.u8(opts.intervals.length);
  opts.intervals.forEach((iv, i) => {
    body.u8(iv.base);
    body.u8(iv.min);
    body.u8(iv.max);
    body.i64(starts[i]);
    body.i64(sizes[i]);
  });
  const bodyBytes = body.toBytes();
  const head = new ByteWriter();
  head.raw(new TextEncoder().encode('mapsforge binary OSM'));
  head.i32(bodyBytes.length);
  head.raw(bodyBytes);
  return head.toBytes();
}

/**
 * @param {Object} opts Map description: bbox (degrees), poiTags, wayTags and
 * intervals ({base, min, max, tiles: {'x,y': {pois, ways, water}}}).
 * @return {Uint8Array} Map file.
 */
export function buildTestMap(opts) {
  const subFiles = opts.intervals.map((iv) => buildSubFile(iv, opts.bbox));
  const zeros = opts.intervals.map(() => 0);
  const headerLen = buildHeader(opts, zeros, zeros, 0).length;
  const starts = [];
  let cursor = headerLen;
  for (const sf of subFiles) {
    starts.push(cursor);
    cursor += sf.length;
  }
  const header = buildHeader(
    opts,
    starts,
    subFiles.map((s) => s.length),
    cursor,
  );
  const file = new Uint8Array(cursor);
  file.set(header, 0);
  subFiles.forEach((sf, i) => file.set(sf, starts[i]));
  return file;
}
