/**
 * @module ol/source/mapsforge/Cursor
 */

const TWO_POW_32 = 4294967296;
const textDecoder = new TextDecoder('utf-8');

/**
 * Sequential big-endian reader for the Mapsforge binary map format.
 */
class Cursor {
  /**
   * @param {Uint8Array} buf Bytes.
   * @param {number} [pos] Start position (default 0).
   */
  constructor(buf, pos) {
    /**
     * @type {Uint8Array}
     */
    this.buf = buf;

    /**
     * @type {number}
     */
    this.pos = pos || 0;
  }

  /**
   * @param {number} n Number of bytes needed.
   * @private
   */
  need_(n) {
    if (this.pos + n > this.buf.length) {
      throw new RangeError('Unexpected end of data');
    }
  }

  /**
   * @return {number} Unsigned byte.
   */
  byte() {
    this.need_(1);
    return this.buf[this.pos++];
  }

  /**
   * @return {number} Unsigned 16-bit integer.
   */
  u16() {
    this.need_(2);
    const v = (this.buf[this.pos] << 8) | this.buf[this.pos + 1];
    this.pos += 2;
    return v;
  }

  /**
   * @return {number} Signed 16-bit integer.
   */
  i16() {
    const v = this.u16();
    return v > 0x7fff ? v - 0x10000 : v;
  }

  /**
   * @return {number} Signed 32-bit integer.
   */
  i32() {
    this.need_(4);
    const b = this.buf;
    const p = this.pos;
    this.pos += 4;
    return (b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
  }

  /**
   * @return {number} Unsigned 32-bit integer.
   */
  u32() {
    return this.i32() >>> 0;
  }

  /**
   * @return {number} Signed 64-bit integer (exact up to 2^53).
   */
  i64() {
    const hi = this.i32();
    const lo = this.u32();
    return hi * TWO_POW_32 + lo;
  }

  /**
   * @return {number} 32-bit float.
   */
  f32() {
    this.need_(4);
    const v = new DataView(
      this.buf.buffer,
      this.buf.byteOffset + this.pos,
      4,
    ).getFloat32(0, false);
    this.pos += 4;
    return v;
  }

  /**
   * @return {number} Variable byte encoded unsigned integer.
   */
  vbeU() {
    let result = 0;
    let scale = 1;
    for (;;) {
      const b = this.byte();
      result += (b & 0x7f) * scale;
      if ((b & 0x80) === 0) {
        return result;
      }
      scale *= 128;
    }
  }

  /**
   * @return {number} Variable byte encoded signed integer.
   */
  vbeS() {
    let result = 0;
    let scale = 1;
    for (;;) {
      const b = this.byte();
      if ((b & 0x80) === 0) {
        result += (b & 0x3f) * scale;
        return (b & 0x40) !== 0 ? -result : result;
      }
      result += (b & 0x7f) * scale;
      scale *= 128;
    }
  }

  /**
   * @return {string} UTF-8 string prefixed with its byte length.
   */
  string() {
    const len = this.vbeU();
    this.need_(len);
    const s = textDecoder.decode(this.buf.subarray(this.pos, this.pos + len));
    this.pos += len;
    return s;
  }

  /**
   * @param {number} n Number of bytes to skip.
   */
  skip(n) {
    this.need_(n);
    this.pos += n;
  }
}

export default Cursor;
