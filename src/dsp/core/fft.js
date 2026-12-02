/**
 * In-place Radix-2 Cooley-Tukey FFT & IFFT operating strictly on Float32Array.
 * Zero heap allocations during forward() / inverse().
 * Pure ES module ready for JS runtime or future compiled backends.
 */

import { TWO_PI } from './math.js';

export class Radix2FFT {
  constructor(size) {
    if ((size & (size - 1)) !== 0 || size < 2) {
      throw new Error('FFT size must be a power of 2 >= 2');
    }
    this.size = size;
    this.half = size >> 1;
    this.invSize = 1 / size;
    this.bits = Math.round(Math.log2(size));

    this.bitRev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let rev = 0;
      let x = i;
      for (let b = 0; b < this.bits; b++) {
        rev = (rev << 1) | (x & 1);
        x >>= 1;
      }
      this.bitRev[i] = rev;
    }

    this.cosTable = new Float32Array(this.half);
    this.sinTable = new Float32Array(this.half);
    for (let k = 0; k < this.half; k++) {
      const angle = (TWO_PI * k) / size;
      this.cosTable[k] = Math.cos(angle);
      this.sinTable[k] = Math.sin(angle);
    }
  }

  forward(re, im) {
    const n = this.size;
    const bitRev = this.bitRev;
    const cosTable = this.cosTable;
    const sinTable = this.sinTable;

    for (let i = 0; i < n; i++) {
      const j = bitRev[i];
      if (j > i) {
        let tmp = re[i];
        re[i] = re[j];
        re[j] = tmp;
        tmp = im[i];
        im[i] = im[j];
        im[j] = tmp;
      }
    }

    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        let tableIdx = 0;
        for (let j = 0; j < halfLen; j++) {
          const c = cosTable[tableIdx];
          const s = -sinTable[tableIdx];
          tableIdx += step;

          const idx1 = i + j;
          const idx2 = idx1 + halfLen;
          const r2 = re[idx2];
          const i2 = im[idx2];
          const tRe = r2 * c - i2 * s;
          const tIm = r2 * s + i2 * c;

          re[idx2] = re[idx1] - tRe;
          im[idx2] = im[idx1] - tIm;
          re[idx1] += tRe;
          im[idx1] += tIm;
        }
      }
    }
  }

  inverse(re, im) {
    const n = this.size;
    const bitRev = this.bitRev;
    const cosTable = this.cosTable;
    const sinTable = this.sinTable;
    const invN = this.invSize;

    for (let i = 0; i < n; i++) {
      const j = bitRev[i];
      if (j > i) {
        let tmp = re[i];
        re[i] = re[j];
        re[j] = tmp;
        tmp = im[i];
        im[i] = im[j];
        im[j] = tmp;
      }
    }

    for (let len = 2; len <= n; len <<= 1) {
      const halfLen = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        let tableIdx = 0;
        for (let j = 0; j < halfLen; j++) {
          const c = cosTable[tableIdx];
          const s = sinTable[tableIdx];
          tableIdx += step;

          const idx1 = i + j;
          const idx2 = idx1 + halfLen;
          const r2 = re[idx2];
          const i2 = im[idx2];
          const tRe = r2 * c - i2 * s;
          const tIm = r2 * s + i2 * c;

          re[idx2] = re[idx1] - tRe;
          im[idx2] = im[idx1] - tIm;
          re[idx1] += tRe;
          im[idx1] += tIm;
        }
      }
    }

    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}
