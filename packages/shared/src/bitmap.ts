/** One bit per completed chunk. */
export class Bitmap {
  readonly bytes: Uint8Array;
  count = 0;

  constructor(
    readonly length: number,
    base64?: string,
  ) {
    this.bytes = new Uint8Array(Math.ceil(length / 8));
    if (base64 !== undefined) {
      const raw = atob(base64);
      if (raw.length !== this.bytes.length) throw new Error('Bitmap size mismatch');
      for (let i = 0; i < raw.length; i++) this.bytes[i] = raw.charCodeAt(i);
      for (let i = 0; i < length; i++) if (this.has(i)) this.count++;
    }
  }

  has(i: number): boolean {
    return (this.bytes[i >> 3] & (1 << (i & 7))) !== 0;
  }

  set(i: number): boolean {
    if (!Number.isInteger(i) || i < 0 || i >= this.length) throw new RangeError('Bad bit index');
    if (this.has(i)) return false;
    this.bytes[i >> 3] |= 1 << (i & 7);
    this.count++;
    return true;
  }

  toBase64(): string {
    let s = '';
    for (let i = 0; i < this.bytes.length; i += 0x8000) {
      s += String.fromCharCode(...this.bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
}
