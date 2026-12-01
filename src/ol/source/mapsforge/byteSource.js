/**
 * @module ol/source/mapsforge/byteSource
 */

/**
 * Reads a map file from a `Blob`, e.g. a `File` from an `<input type="file">`
 * or from the Origin Private File System. Nothing is read up front.
 * @param {Blob} blob Map file.
 * @return {import("./header.js").ByteSource} Byte source.
 */
export function fromBlob(blob) {
  return {
    size: blob.size,
    read: async (offset, length) => {
      if (offset >= blob.size) {
        return new Uint8Array(0);
      }
      const end = Math.min(blob.size, offset + length);
      return new Uint8Array(await blob.slice(offset, end).arrayBuffer());
    },
  };
}

/**
 * Reads a map file from a server that supports HTTP Range requests. Each read
 * is one exact range request, so only the header, the tile index of the zoom
 * levels in use and the visible tiles are transferred.
 * @param {string} url Map file URL.
 * @param {RequestInit} [init] Options for `fetch()`, e.g. `credentials` or `headers`.
 * @return {Promise<import("./header.js").ByteSource>} Byte source.
 */
export async function fromUrl(url, init) {
  const head = await fetch(url, Object.assign({}, init, {method: 'HEAD'}));
  if (!head.ok) {
    throw new Error(`Map file request failed: HTTP ${head.status}`);
  }
  const size = Number(head.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error('The server did not report the size of the map file');
  }
  /** @type {Headers} */
  const baseHeaders = new Headers(init && init.headers);
  return {
    size,
    read: async (offset, length) => {
      if (offset >= size || length <= 0) {
        return new Uint8Array(0);
      }
      const end = Math.min(size, offset + length) - 1;
      const headers = new Headers(baseHeaders);
      headers.set('Range', `bytes=${offset}-${end}`);
      const response = await fetch(
        url,
        Object.assign({}, init, {headers, method: 'GET'}),
      );
      if (response.status !== 206) {
        if (response.body) {
          response.body.cancel().catch(() => {});
        }
        throw new Error(
          response.status === 200
            ? 'The server does not support HTTP Range requests'
            : `Map file request failed: HTTP ${response.status}`,
        );
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
