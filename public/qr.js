/* Minimal zero-dependency QR Code (Byte mode, EC Level L, Versions 1-6) SVG generator */
(function (root) {
  'use strict';

  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    EXP[i] = x;
    EXP[i + 255] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 256) x ^= 0x11d;
  }

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGenPoly(ecLen) {
    let g = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(g.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < g.length; j++) {
        next[j] ^= g[j];
        next[j + 1] ^= gfMul(g[j], factor);
      }
      g = next;
    }
    return g;
  }

  function rsEncode(data, ecLen) {
    const gen = rsGenPoly(ecLen);
    const res = new Uint8Array(data.length + ecLen);
    res.set(data);
    for (let i = 0; i < data.length; i++) {
      const c = res[i];
      if (c !== 0) {
        for (let j = 0; j < gen.length; j++) res[i + j] ^= gfMul(gen[j], c);
      }
    }
    return res.slice(data.length);
  }

  // [version, totalDataBytes, ecBytesPerBlock, alignPos]
  const SPECS = [
    [1, 19, 7, []],
    [2, 34, 10, [6, 18]],
    [3, 55, 15, [6, 22]],
    [4, 80, 20, [6, 26]],
    [5, 108, 26, [6, 30]],
    [6, 136, 18, [6, 34]], // 2 blocks for v6 handled below if needed; keep v1-v5 single block (up to 106 bytes)
  ];

  function encodeQrMatrix(text) {
    const bytes = new TextEncoder().encode(text);
    const spec = SPECS.slice(0, 5).find(s => bytes.length + 2 <= s[1]);
    if (!spec) return null;
    const [ver, dataCap, ecLen, align] = spec;
    const size = ver * 4 + 17;

    // Bit buffer: 0100 (byte mode), 8-bit length, payload, terminator, pad
    const bits = [];
    const pushBits = (v, len) => { for (let i = len - 1; i >= 0; i--) bits.push((v >> i) & 1); };
    pushBits(0b0100, 4);
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);
    pushBits(0, Math.min(4, dataCap * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let val = 0;
      for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
      codewords.push(val);
    }
    for (let i = 0; codewords.length < dataCap; i++) codewords.push(i % 2 === 0 ? 0xec : 0x11);

    const ec = rsEncode(codewords, ecLen);
    const all = [...codewords, ...ec];

    const m = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
    const fixed = Array.from({ length: size }, () => new Uint8Array(size));

    const setF = (r, c, v) => {
      if (r >= 0 && r < size && c >= 0 && c < size) {
        m[r][c] = v ? 1 : 0;
        fixed[r][c] = 1;
      }
    };

    const finder = (r0, c0) => {
      for (let r = -1; r <= 7; r++) {
        for (let c = -1; c <= 7; c++) {
          const on = (r >= 0 && r <= 6 && (c === 0 || c === 6)) ||
                     (c >= 0 && c <= 6 && (r === 0 || r === 6)) ||
                     (r >= 2 && r <= 4 && c >= 2 && c <= 4);
          setF(r0 + r, c0 + c, on);
        }
      }
    };
    finder(0, 0);
    finder(0, size - 7);
    finder(size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
      setF(6, i, i % 2 === 0);
      setF(i, 6, i % 2 === 0);
    }
    if (align.length === 2) {
      const p = align[1];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setF(p + dr, p + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
    setF(size - 8, 8, 1);

    // Reserve format info cells
    for (let i = 0; i < 9; i++) {
      if (i !== 6) { fixed[8][i] = 1; fixed[i][8] = 1; }
    }
    for (let i = 0; i < 8; i++) {
      fixed[8][size - 1 - i] = 1;
      fixed[size - 1 - i][8] = 1;
    }

    // Place data bits (mask 0: (r + c) % 2 === 0)
    let bitIdx = 0;
    const totalBits = all.length * 8;
    let up = true;
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < size; i++) {
        const r = up ? size - 1 - i : i;
        for (const c of [col, col - 1]) {
          if (!fixed[r][c]) {
            const bit = bitIdx < totalBits ? (all[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1 : 0;
            bitIdx++;
            m[r][c] = bit ^ ((r + c) % 2 === 0 ? 1 : 0);
          }
        }
      }
      up = !up;
    }

    // Format string for EC=L (01), Mask=0 (000) -> 01000 -> BCH = 111011111000100
    const fmt = 0b111011111000100;
    const fBits = i => (fmt >> (14 - i)) & 1;
    for (let i = 0; i < 6; i++) setF(8, i, fBits(i));
    setF(8, 7, fBits(6));
    setF(8, 8, fBits(7));
    setF(7, 8, fBits(8));
    for (let i = 9; i < 15; i++) setF(14 - i, 8, fBits(i));
    for (let i = 0; i < 8; i++) setF(8, size - 1 - i, fBits(14 - i));
    for (let i = 0; i < 7; i++) setF(size - 1 - i, 8, fBits(i));

    return m;
  }

  root.PocketQR = {
    toSvg(text, px = 168) {
      const m = encodeQrMatrix(text);
      if (!m) return '';
      const n = m.length;
      const pad = 2;
      let path = '';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (m[r][c] === 1) path += `M${c + pad},${r + pad}h1v1h-1z`;
        }
      }
      const vb = n + pad * 2;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${px}" height="${px}" style="background:#fff;border-radius:14px;display:block;margin:8px auto"><path d="${path}" fill="#111"/></svg>`;
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
