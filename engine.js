/* reFORM engine: hand and wrist scan fitting, and a flat-printed, thermoformed wrist splint.
   Units: mm, N, MPa, g.
   Arm frame: origin on the arm axis at the wrist crease, +z toward the fingers, +x out of the palm (volar),
   +y = z × x (toward the thumb on a right hand). Angles θ are measured from +x toward +y.
   Flat frame: u runs around the arm (0 on the splint's centre line), v runs along it (0 at the wrist crease). */
(function (root) {
  'use strict';
  const PI = Math.PI, TAU = PI * 2, DEG = PI / 180;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const lerp = (a, b, t) => a + (b - a) * t;
  const wrap = a => { a = (a + PI) % TAU; if (a < 0) a += TAU; return a - PI; };
  const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

  /* Typical published properties. knock = reduction for layer lines, reheating and fatigue. formC = water temperature to soften. */
  const MATERIALS = {
    pla: { name: 'PLA', E: 3200, strength: 55, knock: 0.55, rho: 1.24e-3, formC: [70, 80], onSkin: true },
    pcl: { name: 'PCL, low-temperature', E: 350, strength: 17, knock: 0.7, rho: 1.15e-3, formC: [60, 70], onSkin: true },
    petg: { name: 'PETG', E: 2100, strength: 48, knock: 0.55, rho: 1.27e-3, formC: [85, 95], onSkin: false, printFactor: 1.21, filament: 'Bambu PETG Basic' }
  };
  /* Wrist moment the splint must hold against, N·mm: the hand's weight plus what it grips, at the palm. */
  const LOADS = { light: 1500, daily: 3000, heavy: 5000 };
  /* Thinnest part allowed for a material: as stiff as a plate of the 3.2 mm low-temperature thermoplastic hand
     therapists use (E about 350 MPa), since stiffness goes with E t^3. Rounded up to whole 0.28 mm layers on a 0.2 mm first layer. */
  const tFloor = mat => { const t = 3.2 * Math.cbrt(350 / mat.E); return Math.max(1.6, 0.2 + 0.28 * Math.ceil((t - 0.2) / 0.28 - 1e-6)); };
  const DEFAULTS = {
    side: 'right', material: 'pla', activity: 'daily', fos: 2, gap: 1.5, swelling: 0,
    forearm: 140, palm: null, dorsal: null, cover: 0.7, coverEnd: 0.4, coverHand: 0.5, minWidth: 8, opening: 'dorsal', vent: 'solid', thumb: 'cutout', ridge: 2, ridgeGap: 18,
    tMin: 2, tMax: 4.5, bed: 256, maxBend: 2.5, printLimit: 45
  };
  /* vent patterns: spacing of the openings and the width of the ribs between them, mm */
  const VENTS = { holes: { cell: 24, rib: 11 }, channels: { cell: 0, rib: 0, ridges: true }, solid: { cell: 0, rib: 0 } };
  /* channels: ridges on the skin side, running along the arm, hold the shell off the skin so air and sweat can move
     along the channels between them and out at the ends. Height of a ridge where the splint sits, in mm. */
  const ridgeH = P => (VENTS[P.vent] && VENTS[P.vent].ridges ? (P.ridge || 2) : 0);
  /* cross-section of a ridge: half-width from its centre (mm) and height as a share of the full ridge height.
     Rounded on top so it presses less into the skin. */
  const RIDGE = [[-1.2, 0], [-1.2, 0.35], [-1, 0.7], [-0.6, 0.94], [-0.25, 1], [0.25, 1], [0.6, 0.94], [1, 0.7], [1.2, 0.35], [1.2, 0]];
  const VENT_ALIAS = { organic: 'holes', open: 'holes', large: 'holes', small: 'holes' };
  /* Print time on a Bambu Lab X1 Carbon with a 0.4 mm nozzle and Bambu PLA Basic, using the
     "0.28mm Extra Draft @BBL X1C" process with 6 top and 6 bottom shell layers, so the part prints solid.
     Fitted to 27 slices in Bambu Studio of splints from 1.6 to 2.5 mm thick and 23 to 92 g: solid ones to within about a minute, ones with holes to within 2.2.
     Channel ridges (kr) fitted to 6 more slices, to within half a minute. */
  const PRINT = { printer: 'Bambu Lab X1 Carbon, 0.4 mm nozzle', machine: 'Bambu Lab X1 Carbon', nozzle: '0.4 mm', process: '0.28mm Extra Draft @BBL X1C', shells: 6, filament: 'Bambu PLA Basic',
    layer0: 0.2, layer: 0.28, k: [2.049, 4.83, 6.481, 11.432, 0.819], kr: [4.347, 3.407] };
  /* minutes for PLA; PETG prints slower (Bambu PETG Basic flows 15 mm3/s against PLA's 21): 1.21 times the printing
     part of the time, from 5 splints sliced both ways in Bambu Studio (1.15 to 1.24) */
  function printMinutes(L, t, mat) {
    const k = PRINT.k, n = 1 + Math.round((t - PRINT.layer0) / PRINT.layer);
    let m = k[0] + k[1] * L.area / 1e4 + k[2] * L.area * t / 1e4 + k[3] * L.perim * n / 1e4 + k[4] * L.loops * n / 100;
    if (L.ridges && L.ridges.length) { /* each ridge: a loop of walls round it on every one of its layers */
      const nr = Math.max(1, Math.round(L.rh / PRINT.layer)), len = L.ridges.reduce((a, r) => a + r.v1 - r.v0, 0);
      m += PRINT.kr[0] * len * 2 * nr / 1e4 + PRINT.kr[1] * L.ridges.length * nr / 100;
    }
    return k[0] + (m - k[0]) * ((mat && mat.printFactor) || 1);
  }
  const NT = 120, DZ = 2;

  function parseOBJ(text) {
    const p = [], f = [];
    for (const raw of text.split('\n')) {
      const l = raw.trim();
      if (l.startsWith('v ')) { const a = l.split(/\s+/); p.push(+a[1], +a[2], +a[3]); }
      else if (l.startsWith('f ')) {
        const a = l.split(/\s+/).slice(1).map(s => { const n = parseInt(s, 10); return n < 0 ? p.length / 3 + n : n - 1; });
        for (let i = 1; i < a.length - 1; i++) f.push(a[0], a[i], a[i + 1]);
      }
    }
    return { pos: new Float32Array(p), idx: new Uint32Array(f) };
  }
  function parseSTL(buf) {
    const dv = new DataView(buf), n = buf.byteLength > 84 ? dv.getUint32(80, true) : 0;
    if (84 + n * 50 === buf.byteLength) {
      const pos = new Float32Array(n * 9);
      for (let i = 0, o = 84; i < n; i++, o += 50) for (let j = 0; j < 9; j++) pos[i * 9 + j] = dv.getFloat32(o + 12 + j * 4, true);
      return { pos, idx: null };
    }
    const m = new TextDecoder().decode(buf).match(/vertex\s+\S+\s+\S+\s+\S+/g) || [];
    const pos = new Float32Array(m.length * 3);
    m.forEach((s, i) => { const a = s.trim().split(/\s+/); pos[i * 3] = +a[1]; pos[i * 3 + 1] = +a[2]; pos[i * 3 + 2] = +a[3]; });
    return { pos, idx: null };
  }
  function parsePLY(buf) {
    const bytes = new Uint8Array(buf), head = new TextDecoder().decode(bytes.subarray(0, Math.min(8192, bytes.length)));
    const end = head.indexOf('end_header'); if (end < 0) throw new Error('This PLY file has no header.');
    const start = head.indexOf('\n', end) + 1, lines = head.slice(0, end).split(/\r?\n/);
    const fmt = (lines.find(l => l.startsWith('format')) || '').split(/\s+/)[1];
    const SZ = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
    let nv = 0, nf = 0, cur = null; const vp = [], fp = [];
    for (const l of lines) {
      const a = l.trim().split(/\s+/);
      if (a[0] === 'element') { cur = a[1]; if (cur === 'vertex') nv = +a[2]; if (cur === 'face') nf = +a[2]; }
      if (a[0] === 'property') (cur === 'vertex' ? vp : cur === 'face' ? fp : []).push(a);
    }
    const ix = ['x', 'y', 'z'].map(n => vp.findIndex(a => a[a.length - 1] === n));
    const pos = new Float32Array(nv * 3), f = [];
    if (fmt === 'ascii') {
      const t = new TextDecoder().decode(bytes.subarray(start)).split(/\r?\n/);
      for (let i = 0; i < nv; i++) { const a = t[i].trim().split(/\s+/); for (let c = 0; c < 3; c++) pos[i * 3 + c] = +a[ix[c]]; }
      for (let i = 0; i < nf; i++) { const a = t[nv + i].trim().split(/\s+/).map(Number); for (let j = 2; j < a[0]; j++) f.push(a[1], a[j], a[j + 1]); }
    } else {
      if (fmt !== 'binary_little_endian') throw new Error('Big-endian PLY files are not supported. Export OBJ or STL instead.');
      const dv = new DataView(buf); let o = start;
      const rd = (t, at) => { switch (t) { case 'float': case 'float32': return dv.getFloat32(at, true); case 'double': case 'float64': return dv.getFloat64(at, true); case 'uchar': case 'uint8': return dv.getUint8(at); case 'char': case 'int8': return dv.getInt8(at); case 'short': case 'int16': return dv.getInt16(at, true); case 'ushort': case 'uint16': return dv.getUint16(at, true); case 'uint': case 'uint32': return dv.getUint32(at, true); default: return dv.getInt32(at, true); } };
      const off = []; let sz = 0; for (const a of vp) { off.push(sz); sz += SZ[a[1]]; }
      for (let i = 0; i < nv; i++, o += sz) for (let c = 0; c < 3; c++) pos[i * 3 + c] = rd(vp[ix[c]][1], o + off[ix[c]]);
      for (let i = 0; i < nf; i++) for (const a of fp) {
        if (a[1] === 'list') { const n = rd(a[2], o); o += SZ[a[2]]; const v = []; for (let j = 0; j < n; j++, o += SZ[a[3]]) v.push(rd(a[3], o)); if (/vertex/.test(a[4])) for (let j = 2; j < n; j++) f.push(v[0], v[j - 1], v[j]); }
        else o += SZ[a[1]];
      }
    }
    return { pos, idx: f.length ? new Uint32Array(f) : null, pointCloud: !f.length };
  }
  function parseGLB(buf) {
    const dv = new DataView(buf); if (dv.getUint32(0, true) !== 0x46546C67) throw new Error('This is not a binary glTF file.');
    let o = 12, json = null, bin = 0;
    while (o < buf.byteLength) { const len = dv.getUint32(o, true), type = dv.getUint32(o + 4, true); if (type === 0x4E4F534A) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, o + 8, len))); else if (type === 0x004E4942) bin = o + 8; o += 8 + len; }
    const acc = i => { const a = json.accessors[i], v = json.bufferViews[a.bufferView], at = bin + (v.byteOffset || 0) + (a.byteOffset || 0); return { a, v, at }; };
    const P = [], F = [];
    const mul = (a, b) => { const r = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let w = 0; w < 4; w++) for (let k = 0; k < 4; k++) r[c * 4 + w] += a[k * 4 + w] * b[c * 4 + k]; return r; };
    const local = n => {
      if (n.matrix) return n.matrix; const t = n.translation || [0, 0, 0], q = n.rotation || [0, 0, 0, 1], s = n.scale || [1, 1, 1], [x, y, z, w] = q;
      return [(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0, 2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0, 2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0, t[0], t[1], t[2], 1];
    };
    const visit = (i, M) => {
      const n = json.nodes[i], W = mul(M, local(n));
      if (n.mesh != null) for (const pr of json.meshes[n.mesh].primitives) {
        if (pr.attributes.POSITION == null) continue;
        if (pr.extensions && pr.extensions.KHR_draco_mesh_compression) throw new Error('This GLB uses Draco compression. Export OBJ or STL instead.');
        const { a, v, at } = acc(pr.attributes.POSITION), st = v.byteStride || 12, base = P.length / 3;
        for (let k = 0; k < a.count; k++) { const x = dv.getFloat32(at + k * st, true), y = dv.getFloat32(at + k * st + 4, true), z = dv.getFloat32(at + k * st + 8, true); P.push(W[0] * x + W[4] * y + W[8] * z + W[12], W[1] * x + W[5] * y + W[9] * z + W[13], W[2] * x + W[6] * y + W[10] * z + W[14]); }
        if (pr.indices != null) { const q = acc(pr.indices), sz = q.a.componentType === 5125 ? 4 : q.a.componentType === 5123 ? 2 : 1; for (let k = 0; k < q.a.count; k++) F.push(base + (sz === 4 ? dv.getUint32(q.at + k * 4, true) : sz === 2 ? dv.getUint16(q.at + k * 2, true) : dv.getUint8(q.at + k))); }
        else for (let k = 0; k < a.count; k++) F.push(base + k);
      }
      (n.children || []).forEach(c => visit(c, W));
    };
    const scene = json.scenes[json.scene || 0], I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    scene.nodes.forEach(n => visit(n, I));
    return { pos: new Float32Array(P), idx: new Uint32Array(F) };
  }
  function parseScan(name, buf) {
    const ext = name.toLowerCase().split('.').pop();
    let m;
    if (ext === 'obj') m = parseOBJ(new TextDecoder().decode(buf));
    else if (ext === 'stl') m = parseSTL(buf);
    else if (ext === 'ply') m = parsePLY(buf);
    else if (ext === 'glb') m = parseGLB(buf);
    else throw new Error('Use an OBJ, STL, PLY or GLB file.');
    if (m.pos.length < 3000) throw new Error('This scan has too few points to fit a hand and wrist.');
    return m;
  }

  /* ---------- fitting ---------- */
  /* Squared-distance transform (Felzenszwalb), used for slicing masks and the flat pattern. */
  function edt1(f, n, d, v, z) {
    let k = 0; v[0] = 0; z[0] = -1e20; z[1] = 1e20;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = 1e20;
    }
    k = 0; for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
  }
  /* distance in mm from every cell to the nearest cell where m is true */
  function edt(m, W, H, h) {
    const INF = 1e20, g = new Float64Array(W * H), n = Math.max(W, H), f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
    for (let i = 0; i < W * H; i++) g[i] = m[i] ? 0 : INF;
    for (let x = 0; x < W; x++) { for (let y = 0; y < H; y++) f[y] = g[y * W + x]; edt1(f, H, d, v, z); for (let y = 0; y < H; y++) g[y * W + x] = d[y]; }
    const out = new Float32Array(W * H);
    for (let y = 0; y < H; y++) { for (let x = 0; x < W; x++) f[x] = g[y * W + x]; edt1(f, W, d, v, z); for (let x = 0; x < W; x++) out[y * W + x] = Math.sqrt(d[x]) * h; }
    return out;
  }
  const notM = m => { const o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = m[i] ? 0 : 1; return o; };
  const dilate = (m, r, W, H, h) => { const d = edt(m, W, H, h), o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = d[i] <= r ? 1 : 0; return o; };
  const erode = (m, r, W, H, h) => notM(dilate(notM(m), r, W, H, h));
  const openM = (m, r, W, H, h) => dilate(erode(m, r, W, H, h), r, W, H, h);
  const closeM = (m, r, W, H, h) => erode(dilate(m, r, W, H, h), r, W, H, h);

  function principal(pts, n, mean) {
    const C = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < n; i++) { const x = pts[i * 3] - mean[0], y = pts[i * 3 + 1] - mean[1], z = pts[i * 3 + 2] - mean[2]; C[0] += x * x; C[1] += x * y; C[2] += x * z; C[3] += y * y; C[4] += y * z; C[5] += z * z; }
    let v = [1, 0.3, 0.2]; for (let it = 0; it < 60; it++) v = norm([C[0] * v[0] + C[1] * v[1] + C[2] * v[2], C[1] * v[0] + C[3] * v[1] + C[4] * v[2], C[2] * v[0] + C[4] * v[1] + C[5] * v[2]]);
    return v;
  }
  const basisFor = a => { const e1 = norm(cross(a, Math.abs(a[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0])); return [e1, cross(a, e1)]; };
  const pct = (a, q) => { a.sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(q * a.length))]; };

  /* slices the points along the axis: per row, a centre and the radius of the outer surface in NT directions */
  function sliceRows(pts, n, O, a, e1, e2) {
    let amin = 1e9, amax = -1e9; const A = new Float64Array(n), P = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) { const p = [pts[i * 3] - O[0], pts[i * 3 + 1] - O[1], pts[i * 3 + 2] - O[2]]; A[i] = dot(p, a); P[i * 2] = dot(p, e1); P[i * 2 + 1] = dot(p, e2); if (A[i] < amin) amin = A[i]; if (A[i] > amax) amax = A[i]; }
    const nr = Math.max(2, Math.ceil((amax - amin) / DZ)), row = i => Math.min(nr - 1, Math.floor((A[i] - amin) / DZ));
    const c = new Float64Array(nr * 2), cnt = new Float64Array(nr);
    for (let i = 0; i < n; i++) { const k = row(i); c[k * 2] += P[i * 2]; c[k * 2 + 1] += P[i * 2 + 1]; cnt[k]++; }
    for (let k = 0; k < nr; k++) if (cnt[k]) { c[k * 2] /= cnt[k]; c[k * 2 + 1] /= cnt[k]; }
    const rad = new Float64Array(nr * NT), inner = new Float64Array(nr * NT), ok = new Uint8Array(nr);
    for (let pass = 0; pass < 2; pass++) {
      const bins = Array.from({ length: nr * NT }, () => []), wdt = clamp(Math.ceil(3 * NT * nr / n) - 1, 0, 3); /* sparse scans share points with neighbouring rows */
      for (let i = 0; i < n; i++) { const k0 = row(i); for (let k = Math.max(0, k0 - wdt); k <= Math.min(nr - 1, k0 + wdt); k++) { const x = P[i * 2] - c[k * 2], y = P[i * 2 + 1] - c[k * 2 + 1], j = ((Math.floor((Math.atan2(y, x) + PI) / TAU * NT) % NT) + NT) % NT; bins[k * NT + j].push(Math.hypot(x, y)); } }
      for (let k = 0; k < nr; k++) {
        let filled = 0; for (let j = 0; j < NT; j++) {
          const b = bins[k * NT + j]; rad[k * NT + j] = b.length ? pct(b, 0.75) : -1; if (b.length) filled++;
          let g = -1, gi = -1; for (let q = 1; q < b.length; q++) if (b[q] - b[q - 1] > g) { g = b[q] - b[q - 1]; gi = q; }
          inner[k * NT + j] = g > 6 ? b[gi - 1] : rad[k * NT + j];
        }
        ok[k] = filled >= NT * 0.6 ? 1 : 0; if (!ok[k]) continue;
        for (let j = 0; j < NT; j++) if (rad[k * NT + j] < 0) { /* fill gaps around the ring */
          let a = 1, b = 1; while (rad[k * NT + (j - a + NT) % NT] < 0) a++; while (rad[k * NT + (j + b) % NT] < 0) b++;
          rad[k * NT + j] = lerp(rad[k * NT + (j - a + NT) % NT], rad[k * NT + (j + b) % NT], a / (a + b)); inner[k * NT + j] = rad[k * NT + j];
        }
        if (pass === 0) { /* recentre on the outline itself, not on where the scan happened to put points */
          let ax = 0, ay = 0, ar = 0; for (let j = 0; j < NT; j++) { const t = (j + 0.5) / NT * TAU - PI, r = rad[k * NT + j]; ax += r * r * r * Math.cos(t); ay += r * r * r * Math.sin(t); ar += r * r; }
          c[k * 2] += (2 / 3) * ax / ar; c[k * 2 + 1] += (2 / 3) * ay / ar;
        }
      }
    }
    /* short gaps between good rows (holes in the scan, or sparse vertices) are filled from their neighbours */
    for (let k = 1; k < nr - 1; k++) {
      if (ok[k]) continue; let a = k - 1, b = k + 1; while (b < nr && !ok[b] && b - a < 6) b++;
      if (a < 0 || b >= nr || !ok[a] || !ok[b]) continue;
      for (let q = a + 1; q < b; q++) { const t = (q - a) / (b - a); ok[q] = 1; c[q * 2] = lerp(c[a * 2], c[b * 2], t); c[q * 2 + 1] = lerp(c[a * 2 + 1], c[b * 2 + 1], t);
        for (let j = 0; j < NT; j++) { rad[q * NT + j] = lerp(rad[a * NT + j], rad[b * NT + j], t); inner[q * NT + j] = lerp(inner[a * NT + j], inner[b * NT + j], t); } }
    }
    /* how many separate pieces each slice falls into: one for the forearm, wrist and palm, more where the thumb or fingers stand apart */
    const parts = new Uint8Array(nr), G = 3, GW = 120, occ = new Uint8Array(GW * GW), lab = new Int32Array(GW * GW), byRow = Array.from({ length: nr }, () => []);
    for (let i = 0; i < n; i++) byRow[row(i)].push(i);
    for (let k = 0; k < nr; k++) {
      if (!ok[k] || byRow[k].length < 20) continue; occ.fill(0); lab.fill(0); let cells = 0;
      for (const i of byRow[k]) { const gx = Math.floor((P[i * 2] - c[k * 2]) / G) + GW / 2, gy = Math.floor((P[i * 2 + 1] - c[k * 2 + 1]) / G) + GW / 2;
        if (gx > 0 && gy > 0 && gx < GW - 1 && gy < GW - 1 && !occ[gy * GW + gx]) { occ[gy * GW + gx] = 1; cells++; } }
      const sizes = []; let id = 0;
      for (let q0 = 0; q0 < GW * GW; q0++) { if (!occ[q0] || lab[q0]) continue; id++; let sz = 0; const st = [q0]; lab[q0] = id;
        while (st.length) { const q = st.pop(); sz++; const x = q % GW, y = (q - x) / GW;
          for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= GW || yy >= GW) continue; const qq = yy * GW + xx; if (occ[qq] && !lab[qq]) { lab[qq] = id; st.push(qq); } } }
        sizes.push(sz); }
      parts[k] = sizes.filter(z => z >= Math.max(4, 0.06 * cells)).length;
    }
    return { nr, amin, c, rad, inner, ok, parts };
  }
  const diam = (rad, k, j) => rad[k * NT + j] + rad[k * NT + (j + NT / 2) % NT];
  function rowStats(S, k) {
    let w = 0, th = 1e9, per = 0;
    for (let j = 0; j < NT / 2; j++) { const d = diam(S.rad, k, j); if (d > w) w = d; if (d < th) th = d; }
    for (let j = 0; j < NT; j++) { const t0 = (j + 0.5) / NT * TAU, t1 = (j + 1.5) / NT * TAU, r0 = S.rad[k * NT + j], r1 = S.rad[k * NT + (j + 1) % NT]; per += Math.hypot(r1 * Math.cos(t1) - r0 * Math.cos(t0), r1 * Math.sin(t1) - r0 * Math.sin(t0)); }
    return { w, th, per, asp: w / th };
  }

  /* Fits the scan. o: tape (wrist circumference, mm), side, flip (swap ends), crease (mm, moves the wrist line),
     rot (degrees, turns the palm direction), thumbRot (degrees), thumbZ (mm). */
  function fitScan(mesh, o = {}) {
    const warnings = [], src = mesh.pos, nv = src.length / 3, step = Math.max(1, Math.ceil(nv / 150000));
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < nv; i += step) for (let c = 0; c < 3; c++) { const x = src[i * 3 + c]; if (x < lo[c]) lo[c] = x; if (x > hi[c]) hi[c] = x; }
    const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), unit = diag < 5 ? 1000 : diag < 80 ? 10 : 1;
    let pts = []; for (let i = 0; i < nv; i += step) pts.push(src[i * 3] * unit, src[i * 3 + 1] * unit, src[i * 3 + 2] * unit);
    pts = Float64Array.from(pts); let n = pts.length / 3;

    /* a table or floor in the scan: the largest flat patch holding many points */
    const R = rng(7); let best = null;
    for (let it = 0; it < 240 && n > 2000; it++) {
      const [a, b, c] = [0, 1, 2].map(() => Math.floor(R() * n) * 3), A = [pts[a], pts[a + 1], pts[a + 2]];
      const nn = cross(sub([pts[b], pts[b + 1], pts[b + 2]], A), sub([pts[c], pts[c + 1], pts[c + 2]], A)); if (Math.hypot(...nn) < 1e-6) continue;
      const N = norm(nn), d = dot(N, A); let cnt = 0, tot = 0;
      for (let i = 0; i < n; i += 37) { tot++; if (Math.abs(N[0] * pts[i * 3] + N[1] * pts[i * 3 + 1] + N[2] * pts[i * 3 + 2] - d) < 2.5) cnt++; }
      if (!best || cnt > best.cnt) best = { cnt, frac: cnt / tot, N, d };
    }
    let isTable = false;
    if (best && best.frac > 0.05) { /* only a big flat patch counts as a table: an arm is never flat over 150 mm both ways */
      const u1 = basisFor(best.N), lo2 = [1e9, 1e9], hi2 = [-1e9, -1e9];
      for (let i = 0; i < n; i += 3) { const p = [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]]; if (Math.abs(dot(best.N, p) - best.d) < 2.5) for (let c = 0; c < 2; c++) { const q = dot(u1[c], p); if (q < lo2[c]) lo2[c] = q; if (q > hi2[c]) hi2[c] = q; } }
      isTable = hi2[0] - lo2[0] > 150 && hi2[1] - lo2[1] > 150;
    }
    if (isTable) {
      let up = 0, dn = 0; for (let i = 0; i < n; i++) { const s = dot(best.N, [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]]) - best.d; if (s > 6) up++; else if (s < -6) dn++; }
      const sg = up >= dn ? 1 : -1, keep = []; for (let i = 0; i < n; i++) { const p = [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]]; if (sg * (dot(best.N, p) - best.d) > 5) keep.push(...p); }
      pts = Float64Array.from(keep); n = pts.length / 3;
    }
    /* keep the biggest connected piece: the arm, not stray furniture */
    const V = 6, vk = (x, y, z) => (Math.floor(x / V) + 600) * 1440000 + (Math.floor(y / V) + 600) * 1200 + (Math.floor(z / V) + 600);
    const vox = new Map(); for (let i = 0; i < n; i++) { const k = vk(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]); vox.set(k, (vox.get(k) || 0) + 1); }
    const comp = new Map(); let bestComp = -1, bestN = 0, cid = 0;
    for (const k0 of vox.keys()) {
      if (comp.has(k0)) continue; const q = [k0]; comp.set(k0, cid); let tot = 0;
      while (q.length) { const k = q.pop(); tot += vox.get(k); const ix = Math.floor(k / 1440000), iy = Math.floor((k % 1440000) / 1200), iz = k % 1200;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) { const kk = (ix + dx) * 1440000 + (iy + dy) * 1200 + iz + dz; if (vox.has(kk) && !comp.has(kk)) { comp.set(kk, cid); q.push(kk); } } }
      if (tot > bestN) { bestN = tot; bestComp = cid; } cid++;
    }
    { const keep = []; for (let i = 0; i < n; i++) if (comp.get(vk(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2])) === bestComp) keep.push(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]); pts = Float64Array.from(keep); n = pts.length / 3; }
    if (n < 2000) throw new Error('Could not find a hand and forearm in this scan.');
    const keepVox = new Set(); for (const [k, c] of comp) if (c === bestComp) keepVox.add(k);

    const mean = [0, 0, 0]; for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) mean[c] += pts[i * 3 + c] / n;
    let a = principal(pts, n, mean), [e1, e2] = basisFor(a), S = sliceRows(pts, n, mean, a, e1, e2);
    let rows = []; for (let k = 0; k < S.nr; k++) if (S.ok[k]) rows.push(k);
    if (rows.length < 40) throw new Error('The scan is too short or patchy. It should run from mid-forearm past the knuckles.');
    /* the hand is flatter than the forearm: point +z toward the flatter end */
    const q = Math.max(5, Math.floor(rows.length / 4)), aspA = rows.slice(0, q).reduce((s, k) => s + rowStats(S, k).asp, 0) / q, aspB = rows.slice(-q).reduce((s, k) => s + rowStats(S, k).asp, 0) / q;
    if ((aspA > aspB) !== !!o.flip) { a = a.map(x => -x); [e1, e2] = basisFor(a); S = sliceRows(pts, n, mean, a, e1, e2); rows = []; for (let k = 0; k < S.nr; k++) if (S.ok[k]) rows.push(k); }
    const k0 = rows[0], k1 = rows[rows.length - 1];

    /* wrist crease: the narrowest waist between forearm and palm, with the clearest rise on both sides */
    const per = new Float64Array(S.nr); for (const k of rows) per[k] = rowStats(S, k).per;
    const ps = new Float64Array(S.nr); for (const k of rows) { let s = 0, c = 0; for (let d = -3; d <= 3; d++) if (S.ok[k + d]) { s += per[k + d]; c++; } ps[k] = s / c; }
    /* the wrist lies before the thumb or fingers split away from the hand: find the first lasting split from the forearm end */
    let kSplit = k1 - 8; for (const k of rows) { if (k < k0 + 15) continue; let run = 0; for (let d = 0; d < 4; d++) if (S.parts[k + d] >= 2) run++; if (run >= 4) { kSplit = Math.min(kSplit, k - 4); break; } }
    const span = Math.round(90 / DZ); let kc = -1, prom = -1;
    for (let k = k0 + 8; k <= kSplit; k++) {
      if (!S.ok[k]) continue; let l = 0, r = 0;
      for (let d = 1; d <= span; d++) { if (S.ok[k - d]) l = Math.max(l, ps[k - d]); if (S.ok[k + d]) r = Math.max(r, ps[k + d]); }
      const p = Math.min(l, r) - ps[k]; if (p >= 6 && (kc < 0 || ps[k] < ps[kc])) kc = k; prom = Math.max(prom, p);
    }
    let kw = kc;
    if (kc < 0 || prom < 6) { kw = kc = Math.round(lerp(k0, k1, 0.55)); warnings.push('Could not find the wrist clearly. Check the wrist line.'); }
    else { /* the crease sits where the hand starts to widen, at the far end of the narrow waist */
      const wd = k => { let s2 = 0, c = 0; for (let d = -2; d <= 2; d++) if (S.ok[k + d]) { s2 += rowStats(S, k + d).w; c++; } return s2 / c; };
      kw = kc; const floor = wd(kc); while (kc < k1 - 4 && S.ok[kc + 1] && wd(kc + 1) <= floor * 1.06) kc++;
    }
    /* scale from the tape measurement around the narrowest part of the wrist */
    const s = o.tape ? o.tape / per[kw] : 1, dz = DZ * s;
    if (!o.tape && (per[kw] < 110 || per[kw] > 260)) warnings.push('The scan size looks off. Enter your wrist measurement to set the scale.');
    const zOf = k => (k - kc) * dz - (o.crease || 0);

    /* palm direction: the thin direction of the palm; thumb: what sticks out beside it */
    const acc = new Float64Array(NT / 2), tacc = new Float64Array(NT), tz = new Float64Array(NT);
    /* the palm proper: the flattest rows past the wrist */
    const asps = rows.filter(k => { const z = zOf(k); return z > 15 && z < 90; }).map(k => rowStats(S, k).asp).sort((x, y) => y - x);
    const palmAsp = asps.length ? asps[Math.floor(asps.length / 3)] - 1e-9 : 0;
    for (const k of rows) {
      const z = zOf(k);
      if (z > 15 && z < 90 && rowStats(S, k).asp > palmAsp) for (let j = 0; j < NT / 2; j++) acc[j] += diam(S.rad, k, j);
      if (z > 0 && z < 60) for (let j = 0; j < NT; j++) {
        const w = []; for (let d = -14; d <= 14; d++) w.push(S.rad[k * NT + (j + d + NT) % NT]);
        const res = Math.max(0, S.rad[k * NT + j] - pct(w, 0.5)); tacc[j] += res; tz[j] += res * z;
      }
    }
    let jt = 0; { let bv = -1; for (let j = 0; j < NT; j++) { let v = 0; for (let d = -3; d <= 3; d++) v += tacc[(j + d + NT) % NT]; if (v > bv) { bv = v; jt = j; } } }
    let nz = 0; for (const k of rows) { const z = zOf(k); if (z > 0 && z < 60) nz++; }
    const thumbStrength = tacc[jt] / Math.max(1, nz), thumbFound = thumbStrength > 1.5;
    let zBase = 28; if (thumbFound) { const pr = []; for (const k of rows) { const z = zOf(k); if (z > 0 && z < 60) { const w = []; for (let d = -14; d <= 14; d++) w.push(S.rad[k * NT + (jt + d + NT) % NT]); pr.push([z, S.rad[k * NT + jt] - pct(w, 0.5)]); } }
      const mx = Math.max(...pr.map(p => p[1])), first = pr.find(p => p[1] > 0.35 * mx); if (first) zBase = first[0]; }
    let jth = 0; { let bv = 1e18; for (let j = 0; j < NT / 2; j++) if (acc[j] && acc[j] < bv) { bv = acc[j]; jth = j; } }
    const angOf = j => (j + 0.5) / NT * TAU - PI;
    let alpha = angOf(jth); const side = o.side === 'left' ? -1 : 1;
    if (thumbFound && Math.cos(angOf(jt) - (alpha + PI / 2)) * side < 0) alpha += PI;
    alpha += (o.rot || 0) * DEG;
    if (!thumbFound) warnings.push('Could not find the thumb. Check the thumb hole position.');
    let width = 0; for (let j = 1; j < NT; j++) if (tacc[j] > 0.4 * tacc[jt] && Math.abs(wrap(angOf(j) - angOf(jt))) < 0.8) width++;

    /* resample into the arm frame */
    const nr = k1 - k0 + 1, rad = new Float64Array(nr * NT), cx = new Float64Array(nr), cy = new Float64Array(nr);
    for (let r = 0; r < nr; r++) {
      const k = k0 + r, c1 = S.c[k * 2], c2 = S.c[k * 2 + 1];
      cx[r] = s * (c1 * Math.cos(alpha) + c2 * Math.sin(alpha)); cy[r] = s * (-c1 * Math.sin(alpha) + c2 * Math.cos(alpha));
      const kk = S.ok[k] ? k : rows.reduce((b, x) => Math.abs(x - k) < Math.abs(b - k) ? x : b, rows[0]);
      for (let j = 0; j < NT; j++) { const f = ((angOf(j) + alpha + PI) / TAU * NT - 0.5 + NT * 4) % NT, j0 = Math.floor(f), t = f - j0; rad[r * NT + j] = s * lerp(S.rad[kk * NT + j0 % NT], S.rad[kk * NT + (j0 + 1) % NT], t); }
    }
    const zr0 = zOf(k0);
    const thumb = {
      theta: thumbFound ? wrap(angOf(jt) - alpha) + (o.thumbRot || 0) * DEG : side * 100 * DEG + (o.thumbRot || 0) * DEG,
      z: 0, base: zBase,
      r: clamp(width / NT * TAU * 0.5 * (per[kc] * s / TAU), 9, 15), found: thumbFound
    };
    thumb.z = clamp(zBase + 0.8 * thumb.r, 14, 45) + (o.thumbZ || 0);
    /* the splint goes around the palm, not out along the thumb: where the thumb stands apart from the palm, use the palm's surface */
    const raw = Float64Array.from(rad);
    for (let r = 0; r < nr; r++) {
      const k = k0 + r, z = zr0 + r * dz; if (z < thumb.z - 25 || z > thumb.z + 60 || !S.ok[k]) continue;
      for (let j = 0; j < NT; j++) {
        const th = angOf(j); if (Math.abs(wrap(th - thumb.theta)) > 55 * DEG) continue;
        const f = ((th + alpha + PI) / TAU * NT - 0.5 + NT * 4) % NT, j0 = Math.floor(f), tt = f - j0;
        rad[r * NT + j] = Math.min(rad[r * NT + j], s * lerp(S.inner[k * NT + j0 % NT], S.inner[k * NT + (j0 + 1) % NT], tt));
      }
    }
    for (let pass = 0; pass < 3; pass++) { /* light smoothing around and along */
      const t = Float64Array.from(rad);
      for (let r = 0; r < nr; r++) for (let j = 0; j < NT; j++) {
        const g = (rr, jj) => t[clamp(rr, 0, nr - 1) * NT + (jj + NT) % NT];
        rad[r * NT + j] = (6 * g(r, j) + 4 * (g(r, j - 1) + g(r, j + 1)) + g(r, j - 2) + g(r, j + 2) + 4 * (g(r - 1, j) + g(r + 1, j)) + g(r - 2, j) + g(r + 2, j)) / 26;
      }
    }
    const X = e1.map((v, i) => v * Math.cos(alpha) + e2[i] * Math.sin(alpha)), Y = e1.map((v, i) => -v * Math.sin(alpha) + e2[i] * Math.cos(alpha));
    const Oc = mean.map((m, i) => m + a[i] * (S.amin + (kc + 0.5) * DZ + (o.crease || 0) / s));
    const H = { nr, nt: NT, dz, z0: zr0, rad, raw, cx, cy, thumb, side: o.side === 'left' ? 'left' : 'right', wristCirc: per[kw] * s, waistZ: zOf(kw), scaled: !!o.tape, warnings,
      frame: { O: Oc, X, Y, Z: a, unit, s }, voxel: { V, keep: keepVox, vk } };
    H.zMin = H.z0; H.zMax = H.z0 + (nr - 1) * dz;
    H.parts = rows.map(k => [zOf(k), S.parts[k], rowStats(S, k).w * s]);
    { /* if the scan reaches the fingertips, the hand's length sets where the palm piece ends: short of the distal
         palmar crease, about 45% of the way from wrist to fingertip, so the knuckles can still bend */
      const hand = H.parts.filter(p => p[0] > 0), wmax = Math.max(...hand.map(p => p[2]), 1), tip = hand.slice(-3);
      H.tips = tip.length === 3 && tip.every(p => p[2] < 0.45 * wmax);
      H.palmAuto = H.tips ? clamp(Math.round(0.45 * H.zMax), 55, 95) : clamp(Math.round(H.zMax - 30), 40, 65);
    }
    { /* the scan's points in the arm frame, for cutting the thumb opening where the thumb really is */
      const st = Math.max(1, Math.ceil(n / 120000)), out = new Float32Array(Math.ceil(n / st) * 3); let q = 0;
      for (let i = 0; i < n; i += st) { const d = [pts[i * 3] - Oc[0], pts[i * 3 + 1] - Oc[1], pts[i * 3 + 2] - Oc[2]]; out[q++] = s * dot(d, X); out[q++] = s * dot(d, Y); out[q++] = s * dot(d, a); }
      H.pts = out.subarray(0, q);
    }
    return H;
  }
  /* radius of the fitted surface at angle th and height z */
  function radiusAt(H, th, z, raw) {
    const R = raw ? H.raw : H.rad, f = clamp((z - H.z0) / H.dz, 0, H.nr - 1), r0 = Math.floor(f), r1 = Math.min(H.nr - 1, r0 + 1), t = f - r0;
    const g = ((wrap(th) + PI) / TAU * NT - 0.5 + NT) % NT, j0 = Math.floor(g), u = g - j0, j1 = (j0 + 1) % NT;
    return lerp(lerp(R[r0 * NT + j0], R[r0 * NT + j1], u), lerp(R[r1 * NT + j0], R[r1 * NT + j1], u), t);
  }
  function centerAt(H, z) { const f = clamp((z - H.z0) / H.dz, 0, H.nr - 1), r0 = Math.floor(f), r1 = Math.min(H.nr - 1, r0 + 1), t = f - r0; return [lerp(H.cx[r0], H.cx[r1], t), lerp(H.cy[r0], H.cy[r1], t)]; }
  /* the scan's own triangles, moved into the arm frame, without the table or anything not connected to the arm */
  function scanInFrame(mesh, H) {
    const { O, X, Y, Z, unit, s } = H.frame, { keep, vk } = H.voxel, p = mesh.pos, n = p.length / 3, P = new Float32Array(n * 3), ok = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const w = [p[i * 3] * unit, p[i * 3 + 1] * unit, p[i * 3 + 2] * unit], d = sub(w, O);
      P[i * 3] = s * dot(d, X); P[i * 3 + 1] = s * dot(d, Y); P[i * 3 + 2] = s * dot(d, Z); ok[i] = keep.has(vk(w[0], w[1], w[2])) ? 1 : 0;
    }
    let idx = null;
    if (mesh.idx) { const f = []; for (let i = 0; i < mesh.idx.length; i += 3) { const a = mesh.idx[i], b = mesh.idx[i + 1], c = mesh.idx[i + 2]; if (ok[a] && ok[b] && ok[c]) f.push(a, b, c); } idx = new Uint32Array(f); }
    return { pos: P, idx, ok };
  }
  /* smooth surface of the fit, for when a scan has no triangles */
  function armSurface(H) {
    const pos = [], idx = [], step = 2;
    for (let r = 0; r < H.nr; r += step) { const z = H.z0 + r * H.dz; for (let j = 0; j <= NT; j++) { const th = (j + 0.5) / NT * TAU - PI, R = radiusAt(H, th, z, true), c = centerAt(H, z); pos.push(c[0] + R * Math.cos(th), c[1] + R * Math.sin(th), z); } }
    const rows = Math.floor((H.nr - 1) / step) + 1;
    for (let r = 0; r < rows - 1; r++) for (let j = 0; j < NT; j++) { const a = r * (NT + 1) + j, b = a + NT + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  }

  /* ---------- the flat pattern ---------- */
  /* Unrolls the splint's mid-surface: each ring is laid out by its own length around the arm, and rings are spaced
     by their distance along the splint's centre line. Rings differ in length, so the outline follows the arm. */
  function buildMaps(H, P, t, zA, zB) {
    const thA = P.opening === 'ulnar' ? (H.side === 'left' ? 1 : -1) * PI / 2 + PI : 0; /* centre line, opposite the opening */
    const off = P.gap + P.swelling + ridgeH(P) + t / 2, kA = Math.max(0, Math.floor((zA - H.z0) / H.dz)), kB = Math.min(H.nr - 1, Math.ceil((zB - H.z0) / H.dz));
    const M = NT * 2, rows = [];
    for (let k = kA; k <= kB; k++) {
      const z = H.z0 + k * H.dz, c = centerAt(H, z), U = new Float64Array(M + 1), Phi = new Float64Array(M + 1); let px = 0, py = 0;
      for (let i = 0; i <= M; i++) {
        const ph = thA - PI + i / M * TAU, R = radiusAt(H, ph, z) + off, x = c[0] + R * Math.cos(ph), y = c[1] + R * Math.sin(ph);
        Phi[i] = ph; U[i] = i ? U[i - 1] + Math.hypot(x - px, y - py) : 0; px = x; py = y;
      }
      const mid = U[M / 2]; for (let i = 0; i <= M; i++) U[i] -= mid;
      const Ra = radiusAt(H, thA, z) + off;
      rows.push({ z, U, Phi, C: U[M] - U[0], A: [c[0] + Ra * Math.cos(thA), c[1] + Ra * Math.sin(thA), z], Ra });
    }
    let v = 0; rows.forEach((r, i) => { if (i) v += Math.hypot(...sub(r.A, rows[i - 1].A)); r.v = v; });
    const v0 = vOfZRows(rows, 0); rows.forEach(r => { r.v -= v0; });
    return { rows, thA, off, M };
  }
  function vOfZRows(rows, z) { for (let i = 1; i < rows.length; i++) if (rows[i].z >= z) { const a = rows[i - 1], b = rows[i], t = (z - a.z) / (b.z - a.z); return lerp(a.v, b.v, t); } return z < rows[0].z ? rows[0].v : rows[rows.length - 1].v; }
  function rowAtV(maps, v) {
    const R = maps.rows; if (v <= R[0].v) return { i: 0, t: 0 }; if (v >= R[R.length - 1].v) return { i: R.length - 2, t: 1 };
    let lo = 0, hi = R.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (R[m].v <= v) lo = m; else hi = m; }
    return { i: lo, t: (v - R[lo].v) / (R[hi].v - R[lo].v) };
  }
  function phiAtU(row, u) {
    const U = row.U; if (u <= U[0]) return row.Phi[0]; if (u >= U[U.length - 1]) return row.Phi[U.length - 1];
    let lo = 0, hi = U.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (U[m] <= u) lo = m; else hi = m; }
    return lerp(row.Phi[lo], row.Phi[hi], (u - U[lo]) / (U[hi] - U[lo]));
  }
  function uAtPhi(row, ph) { const M = row.U.length - 1, f = clamp((wrap(ph - row.Phi[0]) + (wrap(ph - row.Phi[0]) < 0 ? TAU : 0)) / TAU * M, 0, M), i = Math.min(M - 1, Math.floor(f)); return lerp(row.U[i], row.U[i + 1], f - i); }
  /* where a point of the flat part (u, v, w above the bed) ends up once formed: w = 0 is the face against the skin */
  function formedAt(H, maps, u, v, w) {
    const { i, t } = rowAtV(maps, v), a = maps.rows[i], b = maps.rows[Math.min(maps.rows.length - 1, i + 1)];
    let pa = phiAtU(a, u), pb = phiAtU(b, u); pb = pa + wrap(pb - pa);
    const ph = lerp(pa, pb, t), z = lerp(a.z, b.z, t), c = centerAt(H, z), R = radiusAt(H, ph, z) + maps.off - maps.t / 2 + w;
    return [c[0] + R * Math.cos(ph), c[1] + R * Math.sin(ph), z];
  }

  /* Poisson-disc points with spacing sp(x, y), inside the box */
  function poisson(x0, y0, x1, y1, sp, R) {
    const cell = 4, gw = Math.ceil((x1 - x0) / cell), gh = Math.ceil((y1 - y0) / cell), grid = Array.from({ length: gw * gh }, () => []), pts = [], act = [];
    const add = p => { pts.push(p); act.push(p); grid[Math.min(gh - 1, Math.floor((p[1] - y0) / cell)) * gw + Math.min(gw - 1, Math.floor((p[0] - x0) / cell))].push(p); };
    const far = (x, y, d) => { const r = Math.ceil(d / cell), gx = Math.floor((x - x0) / cell), gy = Math.floor((y - y0) / cell);
      for (let j = Math.max(0, gy - r); j <= Math.min(gh - 1, gy + r); j++) for (let i = Math.max(0, gx - r); i <= Math.min(gw - 1, gx + r); i++) for (const q of grid[j * gw + i]) if ((q[0] - x) ** 2 + (q[1] - y) ** 2 < Math.min(d, q[2]) ** 2) return false; return true; };
    add([lerp(x0, x1, 0.5), lerp(y0, y1, 0.5), sp(lerp(x0, x1, 0.5), lerp(y0, y1, 0.5))]);
    while (act.length) {
      const k = Math.floor(R() * act.length), p = act[k]; let placed = false;
      for (let tries = 0; tries < 24; tries++) {
        const a = R() * TAU, d = p[2] * (1 + R()), x = p[0] + d * Math.cos(a), y = p[1] + d * Math.sin(a);
        if (x < x0 || x > x1 || y < y0 || y > y1) continue; const s = sp(x, y);
        if (far(x, y, s)) { add([x, y, s]); placed = true; break; }
      }
      if (!placed) act.splice(k, 1);
    }
    return pts;
  }

  /* lays out one splint at thickness t: outline, thumb hole, strap slots and openings, on a grid of h mm */
  function layout(H, P, t, ribScale) {
    const palm = P.palm == null ? (H.palmAuto || 60) : P.palm, dors = P.dorsal == null ? palm - 15 : P.dorsal;
    const h = 0.5, zProx = -P.forearm, zPalm = palm, zDors = Math.min(dors, palm), warnings = [];
    const lo = H.zMin + 4, hiZ = H.zMax - 4;
    const zA = Math.max(zProx, lo); let zB = Math.min(zPalm, hiZ);
    /* where the thumb would pass through the shell: scan points that fall inside the material (or just under it),
       on the thumb's side. The opening is cut around these, so it follows the real thumb, whatever its shape. */
    const th = H.thumb, clr = P.gap + P.swelling, cross = [];
    if (H.pts) for (let k = 0; k < H.pts.length; k += 3) {
      const z = H.pts[k + 2]; if (z < zA || z > th.z + 45) continue;
      const c = centerAt(H, z), x = H.pts[k] - c[0], y = H.pts[k + 1] - c[1], ang = Math.atan2(y, x); if (Math.abs(wrap(ang - th.theta)) > 75 * DEG) continue;
      const r = Math.hypot(x, y), Ri = radiusAt(H, ang, z) + clr; if (r > Ri - 0.5 && r < Ri + ridgeH(P) + t + 1.2) cross.push(ang, z);
    }
    const hasThumb = cross.length >= 16; let zc0 = 1e9, zc1 = -1e9; for (let k = 1; k < cross.length; k += 2) { zc0 = Math.min(zc0, cross[k]); zc1 = Math.max(zc1, cross[k]); }
    /* no thumb opening: the palm piece has to stop before the thumb meets it */
    const noThumb = P.thumb === 'none', zThumbStop = hasThumb ? Math.max(8, zc0 - 5) : Math.max(12, th.base - 6);
    if (noThumb && zB > zThumbStop) { zB = zThumbStop; warnings.push(`Without a thumb opening the palm piece stops ${Math.round(zB)} mm past the wrist, before the thumb, so it holds the wrist less firmly.`); }
    if (zA > zProx + 1) warnings.push(`The scan only reaches ${Math.round(-zA)} mm up the forearm, so the splint is that long.`);
    if (zB < zPalm - 1 && !noThumb) warnings.push(`The scan only reaches ${Math.round(zB)} mm past the wrist, so the palm piece is shorter.`);
    /* a thumb hole needs material carried past the thumb on that side: a loop that reaches beyond it */
    const needOpening = hasThumb && !noThumb && zc0 < zB + 1, wantLoop = P.thumb === 'hole' && needOpening;
    const zTop = wantLoop ? Math.min(hiZ, Math.max(zB, zc1 + 16)) : zB;
    const maps = buildMaps(H, P, t, zA - 14, zTop + 14); maps.t = t;
    const vP = vOfZRows(maps.rows, zA), vD = vOfZRows(maps.rows, zB), vDo = vOfZRows(maps.rows, Math.min(zDors, zB)), vTop = vOfZRows(maps.rows, zTop);
    const cE = P.coverEnd == null ? P.cover : P.coverEnd, cH = P.coverHand == null ? P.cover : P.coverHand;
    const coverAt = z => z < -25 ? lerp(P.cover, cE, smooth(-25, Math.min(-35, zA + 15), z)) : z <= 12 ? P.cover : lerp(P.cover, cH, smooth(12, 32, z));
    const halfAt = v => { const { i, t: f } = rowAtV(maps, v), r0 = maps.rows[i], r1 = maps.rows[Math.min(maps.rows.length - 1, i + 1)]; return coverAt(lerp(r0.z, r1.z, f)) * lerp(r0.C, r1.C, f) / 2; };
    let hu = 0; for (const r of maps.rows) hu = Math.max(hu, Math.max(P.cover, cE, cH) * r.C / 2);
    const u0 = -hu - 12, v0 = vP - 12, W = Math.ceil((2 * hu + 24) / h), Ht = Math.ceil((Math.max(vD, vTop) - vP + 24) / h), N = W * Ht;
    const U = i => u0 + (i + 0.5) * h, Vv = j => v0 + (j + 0.5) * h;
    const halfRow = new Float64Array(Ht); for (let j = 0; j < Ht; j++) halfRow[j] = halfAt(Vv(j));
    const halfD = halfAt(vD);

    /* the thumb's footprint on the flat part: the convex outline of the crossing points, with 3 mm to spare */
    const T = new Uint8Array(N); let ut = 0, vt = 0, au = 0, vLo = 0, vHi = 0;
    if (needOpening) {
      const fp = []; for (let k = 0; k < cross.length; k += 2) { const z = cross[k + 1], v = vOfZRows(maps.rows, z), row = maps.rows[rowAtV(maps, v).i]; fp.push([uAtPhi(row, cross[k]), v]); }
      fp.sort((A, B) => A[0] - B[0] || A[1] - B[1]);
      const cr = (o, A, B) => (A[0] - o[0]) * (B[1] - o[1]) - (A[1] - o[1]) * (B[0] - o[0]), lw = [], up = [];
      for (const q of fp) { while (lw.length > 1 && cr(lw[lw.length - 2], lw[lw.length - 1], q) <= 0) lw.pop(); lw.push(q); }
      for (let k = fp.length - 1; k >= 0; k--) { const q = fp[k]; while (up.length > 1 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
      const hull = lw.slice(0, -1).concat(up.slice(0, -1));
      let u1 = 1e9, u2 = -1e9; vLo = 1e9; vHi = -1e9; for (const [u, v] of hull) { u1 = Math.min(u1, u); u2 = Math.max(u2, u); vLo = Math.min(vLo, v); vHi = Math.max(vHi, v); }
      for (let j = 0; j < Ht; j++) { const v = Vv(j); if (v < vLo - 1 || v > vHi + 1) continue; for (let i = 0; i < W; i++) { const u = U(i); if (u < u1 - 1 || u > u2 + 1) continue;
        let inside = hull.length > 2; for (let k = 0; k < hull.length && inside; k++) if (cr(hull[k], hull[(k + 1) % hull.length], [u, v]) < 0) inside = false;
        T[j * W + i] = inside ? 1 : 0; } }
      const Td = dilate(T, 3, W, Ht, h); T.set(Td);
      ut = (u1 + u2) / 2; au = (u2 - u1) / 2 + 3; vt = (vLo + vHi) / 2; vLo -= 3; vHi += 3;
    }
    const vDist0 = u => vD - (vD - vDo) * smooth(0.3, 0.85, Math.abs(u) / halfD), vLoop = vHi + 10;
    const room = needOpening && Math.abs(ut) + au + 7 <= halfAt(vt); let loop = wantLoop && room && vLoop <= vTop + 0.5;
    let vDist = loop ? u => Math.max(vDist0(u), lerp(vDist0(u), vLoop, 1 - smooth(au + 8, au + 24, Math.abs(u - ut)))) : vDist0;
    const outline = () => { let o = new Uint8Array(N);
      for (let j = 0; j < Ht; j++) { const v = Vv(j); for (let i = 0; i < W; i++) { const u = U(i); o[j * W + i] = Math.abs(u) <= halfRow[j] && v >= vP && v <= vDist(u) ? 1 : 0; } }
      return openM(closeM(o, 6, W, Ht, h), 7, W, Ht, h); };
    let O = outline(), loopBlocked = false;
    if (loop && H.pts) { /* the loop past the thumb must not run into the thumb or a finger further on */
      let hits = 0;
      for (let k = 0; k < H.pts.length && hits < 6; k += 3) {
        const z = H.pts[k + 2]; if (z < zB - 5 || z > zTop + 2) continue;
        const c = centerAt(H, z), x = H.pts[k] - c[0], y = H.pts[k + 1] - c[1], ang = Math.atan2(y, x), r = Math.hypot(x, y), Ri = radiusAt(H, ang, z) + clr;
        if (r < Ri - 0.5 || r > Ri + ridgeH(P) + t + 1.2) continue;
        const v = vOfZRows(maps.rows, z), u = uAtPhi(maps.rows[rowAtV(maps, v).i], ang), i = Math.floor((u - u0) / h), j = Math.floor((v - v0) / h);
        if (i >= 0 && j >= 0 && i < W && j < Ht && O[j * W + i] && !T[j * W + i]) hits++;
      }
      if (hits >= 4) { loop = false; loopBlocked = true; vDist = vDist0; O = outline(); }
    }

    /* thumb hole, or a cutout open to the edge: the footprint carried on to the far edge */
    const tight = needOpening && (!room || vDist(ut) - vHi < 9);
    const mode = !needOpening ? (noThumb ? 'none' : 'clear') : P.thumb === 'cutout' || tight ? 'cutout' : 'hole', notch = mode === 'cutout';
    if (P.thumb === 'hole' && loopBlocked) warnings.push('A loop past your thumb would press on the thumb or the next finger in this pose, so the thumb hole opens to the edge as a cutout.');
    else if (P.thumb === 'hole' && tight) warnings.push('There is no room for material around the thumb on this side, so the thumb hole opens to the edge as a cutout.');
    if (notch) for (let i = 0; i < W; i++) { let on = false; for (let j = 0; j < Ht; j++) { if (T[j * W + i]) on = true; else if (on) T[j * W + i] = 1; } }
    { /* anything else of the hand that crosses the palm piece in this pose, such as curled fingers, is cut back from the
         far edge the same way. Points are counted in 2 mm cells and a cell needs 2 of them, so a lone stray point is ignored. */
      const cnt = new Map(), cs = 2;
      if (H.pts) for (let k = 0; k < H.pts.length; k += 3) {
        const z = H.pts[k + 2]; if (z < 10 || z > zTop + 2) continue;
        const c = centerAt(H, z), x = H.pts[k] - c[0], y = H.pts[k + 1] - c[1], ang = Math.atan2(y, x);
        if (needOpening && Math.abs(wrap(ang - th.theta)) <= 75 * DEG) continue;
        if (Math.hypot(x, y) < radiusAt(H, ang, z) + clr - 0.5) continue;
        const v = vOfZRows(maps.rows, z), u = uAtPhi(maps.rows[rowAtV(maps, v).i], ang), key = Math.floor(u / cs) + ',' + Math.floor(v / cs);
        cnt.set(key, (cnt.get(key) || 0) + 1);
      }
      const F = new Uint8Array(N); let any = false;
      for (const [key, n] of cnt) { if (n < 2) continue; const [a, b] = key.split(',').map(Number);
        for (let j = Math.floor((b * cs - v0) / h); j < Math.ceil(((b + 1) * cs - v0) / h); j++) for (let i = Math.floor((a * cs - u0) / h); i < Math.ceil(((a + 1) * cs - u0) / h); i++)
          if (i >= 0 && j >= 0 && i < W && j < Ht && O[j * W + i]) { F[j * W + i] = 1; any = true; } }
      if (any) {
        const Fd = dilate(F, 4, W, Ht, h); let zCut = 1e9;
        for (let i = 0; i < W; i++) { let on = false; for (let j = 0; j < Ht; j++) { if (Fd[j * W + i] && O[j * W + i]) { if (!on) zCut = Math.min(zCut, Vv(j)); on = true; } if (on) T[j * W + i] = 1; } }
        const zc = maps.rows[Math.min(maps.rows.length - 1, rowAtV(maps, zCut).i)].z;
        warnings.push(`In the scan's pose your fingers or palm reach over the palm piece, so it is cut back around them, from ${Math.max(0, Math.round(zc))} mm past the wrist.`);
      }
    }
    const thumbClear = Math.abs(ut) < halfD - 4;
    if (!thumbClear && needOpening && P.thumb === 'hole' && !loopBlocked && !tight) warnings.push('The thumb sits near the opening, so the thumb hole opens into the edge.');

    /* strap slots: three straps across the opening, kept clear of the thumb hole */
    const Sl = new Uint8Array(N), slots = [], Td = dilate(T, 8, W, Ht, h);
    const SW = 2.2, SL = 13.5, keep = (P.minWidth || 8) + 1; /* slot half-width and half-length for 25 mm straps */
    const fits = (us, v) => { /* the slot, with keep mm of solid material all round it, lies inside the part and clear of the thumb */
      for (let j = Math.floor((v - SL - keep - v0) / h); j <= Math.ceil((v + SL + keep - v0) / h); j++) for (let i = Math.floor((us - SW - keep - u0) / h); i <= Math.ceil((us + SW + keep - u0) / h); i++) {
        if (i < 0 || j < 0 || i >= W || j >= Ht) return false; const k = j * W + i; if (!O[k] || T[k]) return false; }
      return true; };
    const place = (z, sg, tries) => { for (const dz of tries) { const zz = z + dz; if (zz < zA + 5 || zz > zB - 5) continue; const v = vOfZRows(maps.rows, zz); for (const ex of [2, 5, 8, 12, 16]) { const us = sg * (halfAt(v) - SW - keep - ex); if (fits(us, v)) return { u: us, v, z: zz }; } } return null; };
    const near = [0, 2, -2, 4, -4, 6, -6, 8, -8, 10, -10, 12, -12];
    const zw = Math.min(-16, zB - 30), zH = zDors - SL - keep - 2, straps = [
      { name: 'forearm', z: zA + SL + keep + 4, tries: near.map(d => Math.abs(d)) },
      { name: 'middle', z: (zA + SL + keep + 4 + zw) / 2, tries: near },
      { name: 'wrist', z: zw, tries: near.map(d => -Math.abs(d)) },
      { name: 'hand', z: zH, tries: Array.from({ length: 22 }, (_, k) => -2 * k) }];
    let handSlots = 0;
    for (const st of straps) {
      if (st.name === 'hand' && st.z < zw + 2 * SL + 12) continue;
      for (const sg of [-1, 1]) {
        let tries = st.tries; if (st.name === 'hand') tries = tries.filter(d => st.z + d >= zw + 2 * SL + 12);
        const sp = place(st.z, sg, tries); if (!sp) continue; sp.strap = st.name; slots.push(sp); if (st.name === 'hand') handSlots++;
        const ic = Math.floor((sp.u - u0) / h), jc = Math.floor((sp.v - v0) / h);
        for (let j = Math.max(0, jc - 32); j < Math.min(Ht, jc + 32); j++) for (let i = Math.max(0, ic - 8); i < Math.min(W, ic + 8); i++) if (Math.abs(U(i) - sp.u) <= SW && Math.abs(Vv(j) - sp.v) <= SL) Sl[j * W + i] = 1;
      }
    }
    if (handSlots < 2) warnings.push(handSlots ? 'There is room for a hand strap slot on one side only. Take that strap across the back of the hand and between the thumb and index finger.' : 'There is no room for a strap across the hand, so nothing holds the hand down on the palm piece. Make the palm piece longer, or wrap more of the hand.');
    /* parts that stay solid: a border, and rims around the thumb hole and slots */
    const dOut = edt(notM(O), W, Ht, h), rimT = dilate(T, 4.5, W, Ht, h), rimS = dilate(Sl, 6.5, W, Ht, h);
    /* openings: rounded cells between organic ribs, smaller and with heavier ribs around the wrist where bending is greatest */
    let Vh = new Uint8Array(N);
    if ((VENTS[VENT_ALIAS[P.vent] || P.vent] || VENTS.holes).cell) {
      const VP = VENTS[VENT_ALIAS[P.vent] || P.vent] || VENTS.holes, base = P.cell || VP.cell, R = rng(11);
      const sp = (u, v) => base * (1 - 0.28 * Math.exp(-((v / 32) ** 2))) * (1 - 0.15 * Math.exp(-(((u - ut) ** 2 + (v - vt) ** 2) / 900)));
      const seeds = poisson(u0, v0, u0 + W * h, v0 + Ht * h, sp, R), cs = 10, gw = Math.ceil(W * h / cs) + 1, gh = Math.ceil(Ht * h / cs) + 1, G = Array.from({ length: gw * gh }, () => []);
      for (const p of seeds) G[Math.floor((p[1] - v0) / cs) * gw + Math.floor((p[0] - u0) / cs)].push(p);
      const rib = (P.rib || VP.rib) * ribScale;
      for (let j = 0; j < Ht; j++) {
        const v = Vv(j), half = rib / 2 * (1 + 0.6 * Math.exp(-((v / 28) ** 2))), gy = Math.floor((v - v0) / cs);
        for (let i = 0; i < W; i++) {
          const id = j * W + i; if (!O[id] || dOut[id] < 5.5 || rimT[id] || rimS[id]) continue;
          const u = U(i), gx = Math.floor((u - u0) / cs); let f1 = 1e9, f2 = 1e9;
          for (let b = Math.max(0, gy - 2); b <= Math.min(gh - 1, gy + 2); b++) for (let a = Math.max(0, gx - 2); a <= Math.min(gw - 1, gx + 2); a++) for (const p of G[b * gw + a]) { const d = Math.hypot(p[0] - u, p[1] - v); if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d; }
          if ((f2 - f1) / 2 > half) Vh[id] = 1;
        }
      }
      Vh = openM(Vh, 2.4, W, Ht, h);
    }
    let Sd = new Uint8Array(N); for (let i = 0; i < N; i++) Sd[i] = O[i] && !T[i] && !Sl[i] && !Vh[i] ? 1 : 0;
    Sd = openM(Sd, Math.max(1.1, (P.minWidth || 0) / 2), W, Ht, h);
    /* a solid ring round every strap slot, so no vent hole, trim or relief cut can open a slot to the edge */
    const ring = dilate(Sl, keep, W, Ht, h); for (let i = 0; i < N; i++) { ring[i] = ring[i] && !Sl[i] && O[i] && !T[i] ? 1 : 0; if (ring[i]) Sd[i] = 1; }
    { /* keep the one main piece */
      const lab = new Int32Array(N).fill(-1); let bestL = -1, bestC = 0, L = 0;
      for (let s0 = 0; s0 < N; s0++) { if (!Sd[s0] || lab[s0] >= 0) continue; const st = [s0]; lab[s0] = L; let c = 0;
        while (st.length) { const q = st.pop(); c++; const x = q % W, y = (q - x) / W; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= Ht) continue; const r = yy * W + xx; if (Sd[r] && lab[r] < 0) { lab[r] = L; st.push(r); } } }
        if (c > bestC) { bestC = c; bestL = L; } L++; }
      for (let i = 0; i < N; i++) if (lab[i] !== bestL) Sd[i] = 0;
    }
    let outlineArea = 0; for (let i = 0; i < N; i++) outlineArea += O[i] && !T[i] ? 1 : 0; outlineArea *= h * h;
    const L = { h, W, Ht, u0, v0, palm, dorsal: zDors, solid: Sd, maps, outlineArea, slots, ring, rh: ridgeH(P), thumb: { u: ut, v: vt, au, av: (vHi - vLo) / 2, notch, mode }, zA, zB, warnings, halfAt, cuts: [] };
    return finishSolid(L, P);
  }
  /* everything that follows from the solid map: the distance field for the mesh, the air-channel ridges, and what
     the print-time model needs (area, outline length, number of loops) */
  function finishSolid(L, P) {
    const { h, W, Ht, u0, solid: Sd } = L, N = W * Ht, Vv = j => L.v0 + j * h;
    const dIn = edt(notM(Sd), W, Ht, h), dO = edt(Sd, W, Ht, h), sd = new Float32Array(N);
    /* ridges: lines along the arm, a fixed distance apart around it, kept 4.5 mm in from every edge, slot, cut and
       opening, so each channel between them is open at the ends of the splint */
    const rh = L.rh, ridges = [];
    if (rh) {
      const gap = P.ridgeGap || 12, edge = 4.5, minLen = 16;
      for (let u = -gap / 2 - gap * Math.floor((-u0) / gap); u < u0 + W * h; u += gap) {
        const i = Math.floor((u - u0) / h); if (i < 0 || i >= W) continue; let start = null;
        for (let j = 0; j <= Ht; j++) {
          const ok = j < Ht && Sd[j * W + i] && dIn[j * W + i] >= edge;
          if (ok && start == null) start = j; else if (!ok && start != null) { const a = Vv(start), b = Vv(j - 1); if (b - a >= minLen) ridges.push({ u, v0: a, v1: b }); start = null; }
        }
      }
    }
    for (let i = 0; i < N; i++) sd[i] = Sd[i] ? dIn[i] - h / 2 : -(dO[i] - h / 2);
    let area = 0; for (let i = 0; i < N; i++) area += Sd[i]; area *= h * h;
    /* what a slicer spends its time on: the outline and every opening is a loop of walls on every layer */
    let perim = 0; for (let j = 0; j < Ht; j++) for (let i = 0; i < W; i++) { const k = j * W + i; if (!Sd[k]) continue; if (i + 1 < W && !Sd[k + 1] || i + 1 >= W) perim++; if (i > 0 && !Sd[k - 1] || !i) perim++; if (j + 1 < Ht && !Sd[k + W] || j + 1 >= Ht) perim++; if (j > 0 && !Sd[k - W] || !j) perim++; }
    perim *= h * Math.PI / 4;
    let loops = 0; { const seen = new Uint8Array(N); for (let s0 = 0; s0 < N; s0++) { if (Sd[s0] || seen[s0]) continue; loops++; const st = [s0]; seen[s0] = 1;
      while (st.length) { const q = st.pop(), x = q % W, y = (q - x) / W; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= Ht) continue; const r = yy * W + xx; if (!Sd[r] && !seen[r]) { seen[r] = 1; st.push(r); } } } } }
    return Object.assign(L, { sd, area, openFrac: 1 - area / L.outlineArea, perim, loops, ridges });
  }

  /* ---------- developing the shell: a flat shape that only bends ---------- */
  /* The shell is curved two ways (the forearm tapers and changes shape, the wrist flares into the palm), so no flat
     sheet fits it by bending alone. This finds the flat shape that needs the least stretch everywhere (as-rigid-as-
     possible flattening of the formed shell, on a 4 mm grid), then cuts relief slits in from the side edges where
     the sheet would otherwise have to stretch or squash more than RELIEF.limit. A slit lets the material on either
     side fan apart (or close up) instead of stretching. Each slit ends in a round hole so it cannot tear on. */
  const RELIEF = { limit: 0.05, maxCuts: 6, grid: 4, spacing: 20, depth: 0.4, maxDepth: 48, minDepth: 10, slit: 1.2, hole: 1.6, rounds: 4, iters: 18 };
  function develop(H, L, t, cuts) {
    const { W, Ht, h, u0, v0, solid } = L, step = Math.round(RELIEF.grid / h), cs = step * h, gw = Math.floor(W / step), gh = Math.floor(Ht / step);
    const on = new Uint8Array(gw * gh);
    for (let J = 0; J < gh; J++) for (let I = 0; I < gw; I++) { let c = 0;
      for (let j = J * step; j < (J + 1) * step && !c; j++) for (let i = I * step; i < (I + 1) * step; i++) if (solid[j * W + i]) { c = 1; break; }
      on[J * gw + I] = c; }
    /* a slit runs along the grid line between cell rows J-1 and J: its corners get a second vertex for the row below */
    const split = new Set(); for (const c of cuts) for (let I = c.I0; I <= c.I1; I++) split.add(I + ',' + c.J);
    const vid = new Int32Array((gw + 1) * (gh + 1)).fill(-1), dup = new Map(), U = [], V = [], cell = new Int32Array(gw * gh * 4).fill(-1);
    const vtx = (I, J, below) => { const k = J * (gw + 1) + I;
      if (below && split.has(I + ',' + J)) { if (!dup.has(k)) { dup.set(k, U.length); U.push(u0 + I * cs); V.push(v0 + J * cs); } return dup.get(k); }
      if (vid[k] < 0) { vid[k] = U.length; U.push(u0 + I * cs); V.push(v0 + J * cs); } return vid[k]; };
    const tris = [];
    for (let J = 0; J < gh; J++) for (let I = 0; I < gw; I++) if (on[J * gw + I]) {
      const a = vtx(I, J), b = vtx(I + 1, J), c = vtx(I + 1, J + 1, true), d = vtx(I, J + 1, true);
      cell.set([a, b, c, d], (J * gw + I) * 4); tris.push([a, b, c, J * gw + I], [a, c, d, J * gw + I]);
    }
    const n = U.length, Pf = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) Pf.set(formedAt(H, L.maps, U[i], V[i], t / 2), 3 * i);
    const nt = tris.length, loc = new Float64Array(nt * 6), cot = new Float64Array(nt * 3);
    for (let k = 0; k < nt; k++) {
      const [a, b, c] = tris[k], e1 = [0, 1, 2].map(q => Pf[3 * b + q] - Pf[3 * a + q]), e2 = [0, 1, 2].map(q => Pf[3 * c + q] - Pf[3 * a + q]), l1 = Math.hypot(...e1) || 1e-9;
      const x = e1.map(q => q / l1), d2 = e2[0] * x[0] + e2[1] * x[1] + e2[2] * x[2], y2 = Math.max(1e-9, Math.hypot(e2[0] - d2 * x[0], e2[1] - d2 * x[1], e2[2] - d2 * x[2]));
      const q = [[0, 0], [l1, 0], [d2, y2]]; loc.set([0, 0, l1, 0, d2, y2], 6 * k);
      for (let r = 0; r < 3; r++) { const o = q[r], p1 = q[(r + 1) % 3], p2 = q[(r + 2) % 3], ux = p1[0] - o[0], uy = p1[1] - o[1], wx = p2[0] - o[0], wy = p2[1] - o[1];
        cot[3 * k + r] = clamp((ux * wx + uy * wy) / Math.abs(ux * wy - uy * wx), 1e-3, 50); }
    }
    /* cotangent Laplacian, solved by conjugate gradients with a light pull towards the last answer */
    const nb = Array.from({ length: n }, () => new Map()), diag = new Float64Array(n);
    for (let k = 0; k < nt; k++) { const tr = tris[k]; for (let r = 0; r < 3; r++) { const i = tr[(r + 1) % 3], j = tr[(r + 2) % 3], w = cot[3 * k + r] / 2;
      nb[i].set(j, (nb[i].get(j) || 0) + w); nb[j].set(i, (nb[j].get(i) || 0) + w); diag[i] += w; diag[j] += w; } }
    const NB = nb.map(m => [...m]); let md = 0; for (let i = 0; i < n; i++) md += diag[i]; const reg = 1e-5 * md / Math.max(1, n);
    const mul = (x, out) => { for (let i = 0; i < n; i++) { let a = (diag[i] + reg) * x[i]; for (const [j, w] of NB[i]) a -= w * x[j]; out[i] = a; } };
    const r = new Float64Array(n), pp = new Float64Array(n), Ap = new Float64Array(n);
    const cg = (b, x, it) => { mul(x, Ap); let rr = 0; for (let i = 0; i < n; i++) { r[i] = b[i] + reg * x[i] - Ap[i]; pp[i] = r[i]; rr += r[i] * r[i]; }
      for (let k = 0; k < it && rr > 1e-12; k++) { mul(pp, Ap); let pAp = 0; for (let i = 0; i < n; i++) pAp += pp[i] * Ap[i]; const al = rr / pAp; let rn = 0;
        for (let i = 0; i < n; i++) { x[i] += al * pp[i]; r[i] -= al * Ap[i]; rn += r[i] * r[i]; } for (let i = 0; i < n; i++) pp[i] = r[i] + rn / rr * pp[i]; rr = rn; } };
    const X = Float64Array.from(U), Y = Float64Array.from(V), R = new Float64Array(nt * 4), bx = new Float64Array(n), by = new Float64Array(n);
    for (let it = 0; it < RELIEF.iters; it++) {
      for (let k = 0; k < nt; k++) { const tr = tris[k]; let s11 = 0, s12 = 0, s21 = 0, s22 = 0;
        for (let q = 0; q < 3; q++) { const i = tr[(q + 1) % 3], j = tr[(q + 2) % 3], w = cot[3 * k + q], si = (q + 1) % 3, sj = (q + 2) % 3;
          const ex = loc[6 * k + 2 * si] - loc[6 * k + 2 * sj], ey = loc[6 * k + 2 * si + 1] - loc[6 * k + 2 * sj + 1], fx = X[i] - X[j], fy = Y[i] - Y[j];
          s11 += w * fx * ex; s12 += w * fx * ey; s21 += w * fy * ex; s22 += w * fy * ey; }
        const a = s11 + s22, b = s21 - s12, l = Math.hypot(a, b) || 1; R[4 * k] = a / l; R[4 * k + 1] = -b / l; R[4 * k + 2] = b / l; R[4 * k + 3] = a / l; }
      bx.fill(0); by.fill(0);
      for (let k = 0; k < nt; k++) { const tr = tris[k];
        for (let q = 0; q < 3; q++) { const i = tr[(q + 1) % 3], j = tr[(q + 2) % 3], w = cot[3 * k + q] / 2, si = (q + 1) % 3, sj = (q + 2) % 3;
          const ex = loc[6 * k + 2 * si] - loc[6 * k + 2 * sj], ey = loc[6 * k + 2 * si + 1] - loc[6 * k + 2 * sj + 1], rx = R[4 * k] * ex + R[4 * k + 1] * ey, ry = R[4 * k + 2] * ex + R[4 * k + 3] * ey;
          bx[i] += w * rx; by[i] += w * ry; bx[j] -= w * rx; by[j] -= w * ry; } }
      cg(bx, X, 120); cg(by, Y, 120);
    }
    /* put it back where the unrolled pattern was (best rigid fit), so the flat part keeps its place and turn */
    { let su = 0, sv = 0, sx = 0, sy = 0; for (let i = 0; i < n; i++) { su += U[i]; sv += V[i]; sx += X[i]; sy += Y[i]; } su /= n; sv /= n; sx /= n; sy /= n;
      let a = 0, b = 0; for (let i = 0; i < n; i++) { const x = X[i] - sx, y = Y[i] - sy, u = U[i] - su, v = V[i] - sv; a += x * u + y * v; b += x * v - y * u; }
      const th = Math.atan2(b, a), c = Math.cos(th), s = Math.sin(th);
      for (let i = 0; i < n; i++) { const x = X[i] - sx, y = Y[i] - sy; X[i] = su + c * x - s * y; Y[i] = sv + s * x + c * y; } }
    /* strain left in each triangle: the larger of its two principal stretches, flat to formed */
    const strain = new Float64Array(nt);
    for (let k = 0; k < nt; k++) { const [a, b, c] = tris[k];
      const f1x = X[b] - X[a], f1y = Y[b] - Y[a], f2x = X[c] - X[a], f2y = Y[c] - Y[a], det = f1x * f2y - f1y * f2x;
      if (det <= 0) { strain[k] = 1; continue; }
      const i11 = f2y / det, i12 = -f2x / det, i21 = -f1y / det, i22 = f1x / det, g1x = loc[6 * k + 2], g1y = loc[6 * k + 3], g2x = loc[6 * k + 4], g2y = loc[6 * k + 5];
      const m11 = g1x * i11 + g2x * i21, m12 = g1x * i12 + g2x * i22, m21 = g1y * i11 + g2y * i21, m22 = g1y * i12 + g2y * i22;
      const pq = m11 * m11 + m21 * m21, qq = m12 * m12 + m22 * m22, rq = m11 * m12 + m21 * m22, tr2 = (pq + qq) / 2, dd = Math.sqrt(Math.max(0, tr2 * tr2 - (pq * qq - rq * rq)));
      const l1 = Math.sqrt(tr2 + dd) - 1, l2 = Math.sqrt(Math.max(0, tr2 - dd)) - 1; strain[k] = Math.abs(l1) > Math.abs(l2) ? l1 : l2; }
    /* flat position of any point of the pattern, from the triangle it falls in */
    const map = (u, v) => {
      let I = Math.floor((u - u0) / cs), J = Math.floor((v - v0) / cs);
      if (I < 0 || J < 0 || I >= gw || J >= gh || cell[(J * gw + I) * 4] < 0) { let best = -1, bd = 1e9;
        for (let dj = -3; dj <= 3; dj++) for (let di = -3; di <= 3; di++) { const II = I + di, JJ = J + dj; if (II < 0 || JJ < 0 || II >= gw || JJ >= gh || cell[(JJ * gw + II) * 4] < 0) continue; const d = di * di + dj * dj; if (d < bd) { bd = d; best = JJ * gw + II; } }
        if (best < 0) return [u, v]; I = best % gw; J = (best - I) / gw; }
      const fx = (u - u0) / cs - I, fy = (v - v0) / cs - J, o = (J * gw + I) * 4, a = cell[o], b = cell[o + 1], c = cell[o + 2], d = cell[o + 3];
      return fy <= fx ? [X[a] + fx * (X[b] - X[a]) + fy * (X[c] - X[b]), Y[a] + fx * (Y[b] - Y[a]) + fy * (Y[c] - Y[b])]
                      : [X[a] + fy * (X[d] - X[a]) + fx * (X[c] - X[d]), Y[a] + fy * (Y[d] - Y[a]) + fx * (Y[c] - Y[d])];
    };
    /* how far each slit opens in the flat part: + is a V gap (material taken out), - would be an overlap */
    const open = cuts.map(c => { const g = []; for (let I = c.I0; I <= c.I1; I++) { const k = c.J * (gw + 1) + I; g.push(dup.has(k) && vid[k] >= 0 ? Y[vid[k]] - Y[dup.get(k)] : 0); }
      return { g, min: Math.min(...g), max: Math.max(...g) }; });
    return { map, strain, tris, gw, gh, on, cs, X, Y, open };
  }
  /* strain statistics by area */
  function strainStats(dv) { const a = Array.from(dv.strain).sort((x, y) => Math.abs(x) - Math.abs(y)), n = a.length || 1, q = f => Math.abs(a[Math.min(n - 1, Math.floor(f * n))] || 0);
    return { p95: q(0.95), p99: q(0.99), max: q(1 - 1e-9), over: a.filter(x => Math.abs(x) > RELIEF.limit).length / n }; }
  /* relief slits from the side edges where the flat sheet would have to stretch, then the flat shape with them */
  function relieve(H, P, L, t) {
    const lim = RELIEF.limit, cuts = [], { W, Ht, h, u0, v0 } = L, base = L.solid.slice(); let dv = develop(H, L, t, cuts);
    const { gw, gh, on, cs } = dv, sp = Math.round(RELIEF.spacing / cs);
    const nearSlot = (u, v) => L.slots.some(q => Math.abs(u - q.u) < 2.2 + 5 && Math.abs(v - q.v) < 13.5 + 3.5);
    /* cut a slit into a solid map, and where the developed shape says the two sides would overlap, a V of that width
       (half from each side): that part of the edge is left open once formed, instead of being stretched shut */
    const carve = (S, c, open) => {
      const v = v0 + c.J * cs, half = RELIEF.slit / 2, rr = RELIEF.hole, ut = u0 + c.tipI * cs, n = c.I1 - c.I0 + 1;
      const wAt = u => { const f = clamp((u - u0) / cs - c.I0, 0, n - 1), k = Math.floor(f), a = f - k, g = open ? lerp(open[Math.min(n - 1, k)], open[Math.min(n - 1, k + 1)], a) : 0; return Math.max(half, -g / 2 + half); };
      const ua = c.side < 0 ? -1e9 : ut, ub = c.side < 0 ? ut : 1e9, reach = Math.max(rr, ...(open || [0]).map(g => -g / 2 + half)) + h; let blocked = 0;
      for (let j = Math.max(0, Math.floor((v - reach - v0) / h)); j <= Math.min(Ht - 1, Math.ceil((v + reach - v0) / h)); j++) for (let i = 0; i < W; i++) {
        const u = u0 + i * h, vv = v0 + j * h; if (!S[j * W + i]) continue;
        if ((u >= ua && u <= ub && Math.abs(vv - v) <= wAt(u)) || Math.hypot(u - ut, vv - v) <= rr) { if (L.ring[j * W + i]) blocked++; else S[j * W + i] = 0; }
      }
      return blocked;
    };
    /* is there slot-ring material within halfW of the cut's line, over its length? */
    const ringNear = (c, halfW) => { const v = v0 + c.J * cs, ua = u0 + (c.side < 0 ? c.I0 - 3 : c.tipI) * cs - RELIEF.hole, ub = u0 + (c.side < 0 ? c.tipI : c.I1 + 3) * cs + RELIEF.hole;
      for (let j = Math.max(0, Math.floor((v - halfW - v0) / h)); j <= Math.min(Ht - 1, Math.ceil((v + halfW - v0) / h)); j++) for (let i = Math.max(0, Math.floor((ua - u0) / h)); i <= Math.min(W - 1, Math.ceil((ub - u0) / h)); i++) if (L.ring[j * W + i]) return true;
      return false; };
    let estHalf = RELIEF.hole + 1;
    const fosWith = (list, opens) => { const S = base.slice(); list.forEach((c, k) => carve(S, c, opens && opens[k])); return strength(H, P, Object.assign({}, L, { solid: S }), t).fos; };
    const need = Math.min(P.fos, strength(H, P, L, t).fos);
    for (let round = 0; round < RELIEF.rounds; round++) {
      const ex = new Float64Array(gw * gh); dv.tris.forEach((tr, k) => { ex[tr[3]] += Math.max(0, Math.abs(dv.strain[k]) - lim); });
      const cand = [];
      for (let J = 2; J < gh - 1; J++) {
        let lo = -1, hi = -1; for (let I = 0; I < gw; I++) if (on[J * gw + I] && on[(J - 1) * gw + I]) { if (lo < 0) lo = I; hi = I; }
        if (lo < 0 || hi - lo < 8) continue;
        const k = clamp(Math.round(RELIEF.depth * (hi - lo + 1)), Math.ceil(RELIEF.minDepth / cs), Math.floor(RELIEF.maxDepth / cs));
        for (const side of [-1, 1]) {
          const I0 = side < 0 ? lo : hi + 1 - k, I1 = side < 0 ? lo + k - 1 : hi + 1; let score = 0;
          for (let JJ = J - 2; JJ <= J + 1; JJ++) for (let I = Math.max(0, I0 - 1); I <= Math.min(gw - 1, I1); I++) score += ex[JJ * gw + I];
          let ok = score > 0.02;
          for (let I = I0; I <= I1 && ok; I++) { if (nearSlot(u0 + I * cs, v0 + J * cs)) ok = false; if (I > I0 && I < I1 && !(on[J * gw + I] && on[(J - 1) * gw + I])) ok = false; }
          if (ok) cand.push({ J, I0: side < 0 ? I0 : I0 + 1, I1: side < 0 ? I1 - 1 : I1, side, score, tipI: side < 0 ? I1 : I0 });
        }
      }
      cand.sort((a, b) => b.score - a.score); let added = 0;
      for (const c of cand) {
        /* not next to another cut on the same side, not straight across from one on the other side, and only if the
           part is still strong enough with it */
        if (cuts.length >= RELIEF.maxCuts) break;
        if (ringNear(c, estHalf)) continue;
        if (cuts.some(o => (o.side === c.side && Math.abs(o.J - c.J) < sp) || Math.abs(o.J - c.J) < 3)) continue;
        if (fosWith(cuts.concat([c])) < need) continue;
        cuts.push(c); added++;
      }
      if (!added) break;
      dv = develop(H, L, t, cuts);
      /* a cut whose V would reach the solid ring round a strap slot can't open fully (the flat part would overlap
         itself), so take it out and look again further from the slots */
      let hit = false;
      for (let k = cuts.length - 1; k >= 0; k--) if (carve(base.slice(), cuts[k], dv.open[k].g)) { estHalf = Math.max(estHalf, -dv.open[k].min / 2 + 2); cuts.splice(k, 1); hit = true; }
      if (hit) dv = develop(H, L, t, cuts);
    }
    /* final shape: slits, with a V where the sides would overlap; drop cuts (least useful first) until it is strong enough */
    let opens = dv.open.map((o, k) => o.g);
    /* a cut whose V would reach the solid ring round a strap slot can't open fully, so the flat part would overlap
       itself there: drop it */
    for (let k = cuts.length - 1; k >= 0; k--) if (carve(base.slice(), cuts[k], opens[k])) { cuts.splice(k, 1); dv = develop(H, L, t, cuts); opens = dv.open.map(o => o.g); k = cuts.length; }
    while (cuts.length && fosWith(cuts, opens) < need) { let worst = 0; cuts.forEach((c, k) => { if (c.score < cuts[worst].score) worst = k; }); cuts.splice(worst, 1); dv = develop(H, L, t, cuts); opens = dv.open.map(o => o.g); }
    if (cuts.length) {
      const S = base.slice(); cuts.forEach((c, k) => { carve(S, c, opens[k]); const v = v0 + c.J * cs; c.u = u0 + c.tipI * cs; c.v = v; c.z = L.maps.rows[rowAtV(L.maps, v).i].z; c.vee = Math.max(0, -Math.min(0, ...opens[k])); });
      L.solid.set(S); finishSolid(L, P);
    }
    L.cuts = cuts; L.dev = dv; L.strain = strainStats(dv); L.flatMap = dv.map;
    return L;
  }
  /* the mesh of the unrolled pattern, moved to its developed flat shape */
  function warpMesh(m, map) { const p = m.pos, out = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) { const f = map(p[i], p[i + 1]); out[i] = f[0]; out[i + 1] = f[1]; out[i + 2] = p[i + 2]; }
    return { pos: out, idx: m.idx }; }

  /* Bending check across the wrist: the formed cross-section, with its openings, against the wrist moment. */
  function strength(H, P, L, t) {
    const mat = MATERIALS[P.material], M = LOADS[P.activity], allow = mat.strength * mat.knock, rh = ridgeH(P), off = P.gap + P.swelling + rh + t / 2;
    let worst = null;
    for (let z = Math.max(L.zA, -18); z <= Math.min(L.zB, 14); z += H.dz) {
      const v = vOfZRows(L.maps.rows, z), jr = Math.floor((v - L.v0) / L.h); if (jr < 0 || jr >= L.Ht) continue;
      const { i } = rowAtV(L.maps, v), row = L.maps.rows[i], c = centerAt(H, z), pts = [];
      for (let k = 0; k < row.U.length - 1; k++) {
        const ua = row.U[k], ub = row.U[k + 1], ia = Math.floor((ua - L.u0) / L.h), ib = Math.floor((ub - L.u0) / L.h); let s = 0, n = 0;
        for (let q = Math.max(0, ia); q <= Math.min(L.W - 1, ib); q++) { s += L.solid[jr * L.W + q]; n++; }
        const f = n ? s / n : 0; if (!f) continue;
        const ph = (row.Phi[k] + row.Phi[k + 1]) / 2, R = radiusAt(H, ph, z) + off;
        pts.push({ x: c[0] + R * Math.cos(ph), y: c[1] + R * Math.sin(ph), A: f * t * (ub - ua) });
      }
      if (rh) { const ar = 2.4 * rh * 0.75; for (const r of L.ridges) if (v >= r.v0 && v <= r.v1) {
        const ph = phiAtU(row, r.u), R = radiusAt(H, ph, z) + off - t / 2 - rh / 2; pts.push({ x: c[0] + R * Math.cos(ph), y: c[1] + R * Math.sin(ph), A: ar }); } }
      const A = pts.reduce((s, p) => s + p.A, 0); if (A < 1) continue;
      const xb = pts.reduce((s, p) => s + p.A * p.x, 0) / A, yb = pts.reduce((s, p) => s + p.A * p.y, 0) / A;
      let Iy = 0, Ix = 0, cxm = 0, cym = 0; for (const p of pts) { Iy += p.A * (p.x - xb) ** 2; Ix += p.A * (p.y - yb) ** 2; cxm = Math.max(cxm, Math.abs(p.x - xb)); cym = Math.max(cym, Math.abs(p.y - yb)); }
      const sig = Math.max(M * (cxm + t / 2) / Iy, 0.6 * M * (cym + t / 2) / Ix), fos = allow / sig, bend = M * 40 / (mat.E * Iy) / DEG;
      if (!worst || fos < worst.fos) worst = { z, fos, sigma: sig, bend, I: Iy };
    }
    worst = worst || { z: 0, fos: 0, sigma: Infinity, bend: Infinity, I: 0 };
    /* strap slots: the strip of material beside each slot is pulled sideways by its strap, like a beam held at both
       ends. Straps on either side of the wrist hold the wrist moment over their distance from it; never less than a
       firm 30 N pull per slot. sigma = F L / (2 t b^2) for a strip b wide and t thick over the slot's length L. */
    let slotFos = Infinity, slotZ = null; const b = (P.minWidth || 8) + 1, Ls = 27;
    for (const q of L.slots || []) {
      const lever = Math.max(25, Math.abs(q.z)), F = Math.max(30, M / lever / 2), sg = F * Ls / (2 * t * b * b), f = allow / sg;
      if (f < slotFos) { slotFos = f; slotZ = q.z; }
    }
    worst.slotFos = slotFos; worst.slotZ = slotZ; worst.sectionFos = worst.fos; worst.fos = Math.min(worst.fos, slotFos);
    return worst;
  }

  /* ---------- meshes ---------- */
  /* Closed mesh of the flat part from the signed distance grid: marching squares, top and bottom faces and side walls. */
  function flatMesh(L, t, hm) {
    const { h, W, Ht, u0, v0, sd } = L, sample = (u, v) => { const x = (u - u0) / h - 0.5, y = (v - v0) / h - 0.5, i = clamp(Math.floor(x), 0, W - 2), j = clamp(Math.floor(y), 0, Ht - 2), a = clamp(x - i, 0, 1), b = clamp(y - j, 0, 1);
      return lerp(lerp(sd[j * W + i], sd[j * W + i + 1], a), lerp(sd[(j + 1) * W + i], sd[(j + 1) * W + i + 1], a), b); };
    const nx = Math.floor(W * h / hm), ny = Math.floor(Ht * h / hm), F = new Float32Array((nx + 1) * (ny + 1));
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const val = sample(u0 + i * hm, v0 + j * hm); F[j * (nx + 1) + i] = i === 0 || j === 0 || i === nx || j === ny ? Math.min(val, -0.01) : (Math.abs(val) < 0.02 ? (val < 0 ? -0.02 : 0.02) : val); }
    const pos = [], uv = [], idx = [], corner = new Int32Array((nx + 1) * (ny + 1)).fill(-1), eh = new Int32Array(nx * (ny + 1)).fill(-1), ev = new Int32Array((nx + 1) * ny).fill(-1);
    const vert = (u, v) => { const n = pos.length / 6; pos.push(u, v, 0, u, v, t); return n; }; /* each 2D point makes a bottom (2n) and top (2n+1) vertex */
    const C = (i, j) => { const k = j * (nx + 1) + i; if (corner[k] < 0) corner[k] = vert(u0 + i * hm, v0 + j * hm); return corner[k]; };
    const EH = (i, j) => { const k = j * nx + i; if (eh[k] < 0) { const a = F[j * (nx + 1) + i], b = F[j * (nx + 1) + i + 1], s = a / (a - b); eh[k] = vert(u0 + (i + s) * hm, v0 + j * hm); } return eh[k]; };
    const EV = (i, j) => { const k = j * (nx + 1) + i; if (ev[k] < 0) { const a = F[j * (nx + 1) + i], b = F[(j + 1) * (nx + 1) + i], s = a / (a - b); ev[k] = vert(u0 + i * hm, v0 + (j + s) * hm); } return ev[k]; };
    const face = poly => { for (let k = 1; k < poly.length - 1; k++) { idx.push(2 * poly[0], 2 * poly[k + 1], 2 * poly[k]); idx.push(2 * poly[0] + 1, 2 * poly[k] + 1, 2 * poly[k + 1] + 1); } };
    const wall = (a, b) => { idx.push(2 * a, 2 * b, 2 * b + 1, 2 * a, 2 * b + 1, 2 * a + 1); }; /* solid on the left of a→b, seen from above */
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const f = [F[j * (nx + 1) + i], F[j * (nx + 1) + i + 1], F[(j + 1) * (nx + 1) + i + 1], F[(j + 1) * (nx + 1) + i]], ins = f.map(x => x > 0);
      const nIn = ins.filter(Boolean).length; if (!nIn) continue;
      const cs = [() => C(i, j), () => C(i + 1, j), () => C(i + 1, j + 1), () => C(i, j + 1)], es = [() => EH(i, j), () => EV(i + 1, j), () => EH(i, j + 1), () => EV(i, j)];
      if (nIn === 4) { face([cs[0](), cs[1](), cs[2](), cs[3]()]); continue; }
      const saddle = nIn === 2 && ins[0] === ins[2];
      if (saddle && (f[0] + f[1] + f[2] + f[3]) / 4 > 0) { /* joined saddle: one hexagon */
        const p = [];
        for (let k = 0; k < 4; k++) { if (ins[k]) p.push(cs[k]()); p.push(es[k]()); }
        face(p); for (let k = 0; k < 4; k++) if (ins[k] && !ins[(k + 1) % 4]) wall(es[k](), es[(k + 1) % 4]());
        continue;
      }
      /* walk around the cell; each run of inside corners is one polygon */
      for (let s0 = 0; s0 < 4; s0++) {
        if (!ins[s0] || ins[(s0 + 3) % 4]) continue; const p = [es[(s0 + 3) % 4]()]; let k = s0;
        while (ins[k]) { p.push(cs[k]()); k = (k + 1) % 4; if (k === s0) break; }
        const eOut = es[(k + 3) % 4](); p.push(eOut); face(p); wall(eOut, p[0]);
      }
    }
    if (L.ridges && L.rh) for (const r of L.ridges) addRidge(pos, idx, r, L.rh, Math.max(1, hm * 2));
    return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
  }
  /* one ridge: its cross-section swept along v, lower over its last 6 mm at each end, with end caps */
  function addRidge(P3, I, r, rh, step) {
    const n = Math.max(2, Math.ceil((r.v1 - r.v0) / step)), K = RIDGE.length, base = P3.length / 3, i0 = I.length;
    for (let j = 0; j <= n; j++) {
      const v = r.v0 + (r.v1 - r.v0) * j / n, e = Math.min(v - r.v0, r.v1 - v), f = 0.35 + 0.65 * smooth(0, 6, e);
      for (const [du, q] of RIDGE) P3.push(r.u + du, v, -rh * q * f);
    }
    for (let j = 0; j < n; j++) for (let k = 0; k < K - 1; k++) { const a = base + j * K + k, b = a + K; I.push(a, a + 1, b + 1, a, b + 1, b); }
    for (let k = 1; k < K - 1; k++) { I.push(base, base + k + 1, base + k); const e = base + n * K; I.push(e, e + k, e + k + 1); }
    { const a = base + K - 1, b = base; for (let j = 0; j < n; j++) I.push(a + j * K, b + j * K, b + (j + 1) * K, a + j * K, b + (j + 1) * K, a + (j + 1) * K); }
    for (let k = i0; k < I.length; k += 3) { const x = I[k + 1]; I[k + 1] = I[k + 2]; I[k + 2] = x; } /* faces outward */
  }
  /* area of a ridge's cross-section per mm of height */
  function ridgeArea() { let a = 0; for (let k = 0; k < RIDGE.length; k++) { const [x0, y0] = RIDGE[k], [x1, y1] = RIDGE[(k + 1) % RIDGE.length]; a += x0 * y1 - x1 * y0; } return Math.abs(a) / 2; }
  /* outline paths of the flat part for a 1:1 paper template */
  function contours(L) {
    const { h, W, Ht, u0, v0, sd } = L, segs = [];
    const at = (i, j) => sd[j * W + i], pt = (i, j, di, dj) => { const a = at(i, j), b = at(i + di, j + dj), s = a / (a - b); return [u0 + (i + 0.5 + di * s) * h, v0 + (j + 0.5 + dj * s) * h]; };
    for (let j = 0; j < Ht - 1; j++) for (let i = 0; i < W - 1; i++) {
      const c = [at(i, j) > 0, at(i + 1, j) > 0, at(i + 1, j + 1) > 0, at(i, j + 1) > 0], e = [];
      if (c[0] !== c[1]) e.push(pt(i, j, 1, 0)); if (c[1] !== c[2]) e.push(pt(i + 1, j, 0, 1)); if (c[3] !== c[2]) e.push(pt(i, j + 1, 1, 0)); if (c[0] !== c[3]) e.push(pt(i, j, 0, 1));
      if (e.length === 2) segs.push(e); else if (e.length === 4) segs.push([e[0], e[1]], [e[2], e[3]]);
    }
    return segs;
  }
  /* smallest-footprint turn of the flat part, and whether it fits a square bed */
  function bedFit(L, bed) {
    const pts = []; for (let j = 1; j < L.Ht - 1; j += 2) for (let i = 1; i < L.W - 1; i += 2) { const k = j * L.W + i; if (L.solid[k] && (!L.solid[k - 2] || !L.solid[k + 2] || !L.solid[k - 2 * L.W] || !L.solid[k + 2 * L.W])) pts.push(L.flatMap ? L.flatMap(L.u0 + i * L.h, L.v0 + j * L.h) : [L.u0 + i * L.h, L.v0 + j * L.h]); }
    let best = null;
    for (let a = 0; a < 180; a += 2) { const c = Math.cos(a * DEG), s = Math.sin(a * DEG); let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (const [u, v] of pts) { const x = c * u - s * v, y = s * u + c * v; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      const w = x1 - x0, hh = y1 - y0, m = Math.max(w, hh); if (!best || m < best.m) best = { a, w, h: hh, m, x0, y0 }; }
    best.fits = best.w <= bed - 10 && best.h <= bed - 10; return best;
  }

  /* ---------- the whole design ---------- */
  function design(H, params) {
    const P0 = Object.assign({}, DEFAULTS, params), mat = MATERIALS[P0.material], t0 = Date.now();
    P0.vent = VENT_ALIAS[P0.vent] || (VENTS[P0.vent] ? P0.vent : 'solid');
    /* thinnest part that passes the bending check, with heavier ribs (or no vents) if it has to */
    const floor = tFloor(mat); P0.tMin = Math.max(P0.tMin, floor);
    const attempt = P => {
      const tries = []; let ribScale = 1, L = null, pick = null;
      for (let round = 0; round < 4 && !pick; round++) {
        const vent = round === 3 && P.vent === 'holes' ? 'solid' : P.vent; L = layout(H, Object.assign({}, P, { vent }), 3, ribScale);
        for (let t = P.tMin; t <= P.tMax + 1e-6; t += 0.25) { const s = strength(H, P, L, t); tries.push({ t, ribScale, vent, fos: s.fos }); if (s.fos >= P.fos && s.bend <= P.maxBend) { pick = { t, vent }; break; } }
        if (!pick && P.vent === 'holes') ribScale *= 1.35;
      }
      const pass = !!pick; if (!pick) pick = { t: P.tMax, vent: P.vent === 'holes' ? 'solid' : P.vent };
      L = layout(H, Object.assign({}, P, { vent: pick.vent }), pick.t, ribScale);
      const s = strength(H, P, L, pick.t);
      return { P, L, t: pick.t, vent: pick.vent, ribScale, s, pass: pass && s.fos >= P.fos, tries, mins: printMinutes(L, pick.t, mat) };
    };
    /* keep to the print time limit: shorten the forearm piece, 10 mm at a time, until it fits (1 minute kept spare) */
    let A = attempt(P0); const want = P0.printLimit ? P0.printLimit - (P0.vent === 'holes' ? 3 : 1.5) : Infinity, asked = P0.forearm, tAsked = P0.tMin;
    let thinned = false, shortest = null;
    if (A.mins > want && floor < P0.tMin) { /* first: thinner, down to the stiffness of a clinic splint */
      const B = attempt(Object.assign({}, P0, { tMin: floor })); if (B.pass || !A.pass) { A = B; thinned = true; }
    }
    if (A.mins > want) { /* then shorter, not below 100 mm; if even that is too slow, keep the length that was asked for */
      const first = A, Pt = Object.assign({}, P0, { tMin: thinned ? floor : P0.tMin });
      for (let f = asked - 10; f >= 100; f -= 10) { const B = attempt(Object.assign({}, Pt, { forearm: f })); shortest = B; if (B.mins <= want && (B.pass || !first.pass)) { A = B; break; } }
    }
    /* relief cuts so the flat part only has to bend; then the strength and time of the part with them. If the cuts
       push a part that fitted the time limit over it, shorten the forearm piece a little more. */
    const relieved = B => { relieve(H, B.P, B.L, B.t); B.s = strength(H, B.P, B.L, B.t); B.pass = B.pass && B.s.fos >= B.P.fos; B.mins = printMinutes(B.L, B.t, mat); return B; };
    { const fitted = A.mins <= want; relieved(A);
      for (let f = A.P.forearm - 10; fitted && A.mins > want && f >= 100; f -= 10) { const B = relieved(attempt(Object.assign({}, A.P, { forearm: f }))); if (B.pass || !A.pass) A = B; } }
    const { P, L, t, s } = A, flat = warpMesh(flatMesh(L, t, 0.6), L.flatMap), preview = flatMesh(L, t, 1.4), fit = bedFit(L, P.bed);
    const ridgeVol = L.rh ? L.ridges.reduce((a, r) => a + r.v1 - r.v0 - 4, 0) * ridgeArea() * L.rh : 0;
    const massG = (L.area * t + ridgeVol) * mat.rho, warnings = H.warnings.concat(L.warnings);
    if (A.t < tAsked - 1e-6) warnings.push(`To print in ${P0.printLimit} minutes the part is ${A.t.toFixed(1)} mm thick instead of ${tAsked.toFixed(1)} mm. In ${mat.name.split(',')[0]} that is still as stiff as the 3.2 mm plastic hand therapists use. Turn off the time limit for ${tAsked.toFixed(1)} mm.`);
    if (P.forearm < asked) warnings.push(`To print in ${P0.printLimit} minutes the forearm piece is ${P.forearm} mm instead of ${asked} mm. Turn off the time limit to keep it longer.`);
    const over = P0.printLimit && A.mins > P0.printLimit;
    if (over && L.rh) {
      const add = A.mins - printMinutes({ area: L.area, perim: L.perim, loops: L.loops }, t, mat);
      warnings.push(`This splint takes about ${Math.round(A.mins)} minutes to print, more than the ${P0.printLimit} minute limit. The air channels add about ${Math.round(add)} of those minutes.${shortest && shortest.P.forearm < P.forearm ? ` With the forearm piece at ${shortest.P.forearm} mm it would take about ${Math.round(shortest.mins)}.` : ''} Choose no vents to print in under ${P0.printLimit} minutes, or turn off the time limit to keep the channels.`);
    } else if (over) warnings.push(`This splint takes about ${Math.round(A.mins)} minutes to print, more than the ${P0.printLimit} minute limit, even with the forearm piece at 100 mm. A shorter forearm piece or less wrap would help.`);
    if (L.strain.over > 0.15) warnings.push(`Your arm curves two ways in places, so ${Math.round(L.strain.over * 100)}% of the part has to stretch or squeeze more than ${RELIEF.limit * 100}% while you form it. Press those areas on while the plastic is hottest.`);
    if (!fit.fits) warnings.push(`The flat part is ${fit.w.toFixed(0)} by ${fit.h.toFixed(0)} mm, which does not fit a ${P.bed} mm bed. Shorten the forearm piece or use a larger printer.`);
    if (!mat.onSkin) warnings.push(`${mat.name} softens at ${mat.formC[0]} to ${mat.formC[1]} °C, which is too hot to form against skin. Form it over a thick barrier, or choose PLA.`);
    return { P, material: mat, t, ribScale: A.ribScale, vent: A.vent, pass: A.pass, check: s, layout: L, flat, preview, fit, massG, warnings, tries: A.tries, seconds: (Date.now() - t0) / 1000,
      size: { w: fit.w, h: fit.h }, openFrac: L.openFrac, printMin: A.mins, print: Object.assign({}, PRINT, { filament: mat.filament || PRINT.filament }), forearmAsked: asked };
  }
  /* flat part as printed: turned to fit the bed and moved to the origin */
  function printMesh(D) {
    const c = Math.cos(D.fit.a * DEG), s = Math.sin(D.fit.a * DEG), p = D.flat.pos, out = new Float32Array(p.length), up = !!D.layout.rh;
    for (let i = 0; i < p.length; i += 3) { const u = p[i], v = p[i + 1], x = c * u - s * v - D.fit.x0; out[i] = up ? D.fit.w - x : x; out[i + 1] = s * u + c * v - D.fit.y0; out[i + 2] = up ? D.t - p[i + 2] : p[i + 2]; }
    return { pos: out, idx: D.flat.idx };
  }
  function templateSVG(D, note) {
    const c = Math.cos(D.fit.a * DEG), s = Math.sin(D.fit.a * DEG), m = 12, tr = ([u, v]) => [c * u - s * v - D.fit.x0 + m, D.fit.h - (s * u + c * v - D.fit.y0) + m];
    const fm = D.layout.flatMap || ((u, v) => [u, v]), W = D.fit.w + 2 * m, Hh = D.fit.h + 2 * m + 26, d = contours(D.layout).map(([a, b]) => { const p = tr(fm(a[0], a[1])), q = tr(fm(b[0], b[1])); return `M${p[0].toFixed(2)} ${p[1].toFixed(2)}L${q[0].toFixed(2)} ${q[1].toFixed(2)}`; }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W.toFixed(1)}mm" height="${Hh.toFixed(1)}mm" viewBox="0 0 ${W.toFixed(1)} ${Hh.toFixed(1)}">
<path d="${d}" fill="none" stroke="#000" stroke-width="0.3"/>
<path d="M${m} ${(D.fit.h + 2 * m + 12).toFixed(1)}h100" stroke="#000" stroke-width="0.6"/><text x="${m}" y="${(D.fit.h + 2 * m + 20).toFixed(1)}" font-size="4" font-family="sans-serif">100 mm. Print at 100% scale and measure this line. ${note || ''}</text>
</svg>`;
  }

  /* ---------- Bambu Studio project ---------- */
  /* Every print setting the time estimate assumes, exported from Bambu Studio itself: Bambu Lab X1 Carbon 0.4 mm,
     Bambu PLA Basic, 0.28mm Extra Draft @BBL X1C with 6 top and 6 bottom shell layers, no supports. */
  const BAMBU = {"accel_to_decel_enable":"0","accel_to_decel_factor":"50%","activate_air_filtration":["0"],"additional_cooling_fan_speed":["70"],"additional_fan_full_speed_layer":["0"],"alternate_extra_wall":"0","ams_filament_load_time_ams":"0","ams_filament_load_time_ams_lite":"0","ams_filament_load_time_n3f_s":"0","ams_filament_unload_time_ams":"0","ams_filament_unload_time_ams_lite":"0","ams_filament_unload_time_n3f_s":"0","apply_scarf_seam_on_circles":"1","auxiliary_fan":"1","avoid_crossing_wall_includes_support":"0","bed_custom_model":"","bed_custom_texture":"","bed_exclude_area":["0x0","18x0","18x28","0x28"],"bed_heat_soak_area":[],"bed_temperature_formula":"by_first_filament","before_layer_change_gcode":"","best_object_pos":"0.5,0.5","bottom_color_penetration_layers":"3","bottom_shell_layers":"6","bottom_shell_thickness":"0","bottom_surface_density":"100%","bottom_surface_pattern":"monotonic","bridge_angle":"0","bridge_flow":"1","bridge_no_support":"0","bridge_speed":["50","50"],"brim_object_gap":"0.1","brim_type":"auto_brim","brim_width":"5","chamber_temperatures":["0"],"change_filament_gcode":"M620 S[next_extruder]A\nM204 S9000\nG1 Z{max_layer_z + 3.0} F1200\n\nG1 X70 F21000\nG1 Y245\nG1 Y265 F3000\nM400\nM106 P1 S0\nM106 P2 S0\n{if old_filament_temp > 142 && next_extruder < 255}\nM104 S[old_filament_temp]\n{endif}\nG1 X90 F3000\nG1 Y255 F4000\nG1 X100 F5000\nG1 X120 F15000\n\nG1 X20 Y50 F21000\nG1 Y-3\n{if toolchange_count == 2}\n; get travel path for change filament\nM620.1 X[travel_point_1_x] Y[travel_point_1_y] F21000 P0\nM620.1 X[travel_point_2_x] Y[travel_point_2_y] F21000 P1\nM620.1 X[travel_point_3_x] Y[travel_point_3_y] F21000 P2\n{endif}\nM620.1 E F[old_filament_e_feedrate] T{nozzle_temperature_range_high[previous_extruder]}\nT[next_extruder]\nM620.1 E F[new_filament_e_feedrate] T{nozzle_temperature_range_high[next_extruder]}\n\n{if next_extruder < 255}\nM400\n\nG92 E0\n{if flush_length_1 > 1}\n; FLUSH_START\n; always use highest temperature to flush\nM400\nM109 S[nozzle_temperature_range_high]\n{if flush_length_1 > 23.7}\nG1 E23.7 F{old_filament_e_feedrate} ; do not need pulsatile flushing for start part\nG1 E{(flush_length_1 - 23.7) * 0.02} F50\nG1 E{(flush_length_1 - 23.7) * 0.23} F{old_filament_e_feedrate}\nG1 E{(flush_length_1 - 23.7) * 0.02} F50\nG1 E{(flush_length_1 - 23.7) * 0.23} F{new_filament_e_feedrate}\nG1 E{(flush_length_1 - 23.7) * 0.02} F50\nG1 E{(flush_length_1 - 23.7) * 0.23} F{new_filament_e_feedrate}\nG1 E{(flush_length_1 - 23.7) * 0.02} F50\nG1 E{(flush_length_1 - 23.7) * 0.23} F{new_filament_e_feedrate}\n{else}\nG1 E{flush_length_1} F{old_filament_e_feedrate}\n{endif}\n; FLUSH_END\nG1 E-[old_retract_length_toolchange] F1800\nG1 E[old_retract_length_toolchange] F300\n{endif}\n\n{if flush_length_2 > 1}\n; FLUSH_START\nG1 E{flush_length_2 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_2 * 0.02} F50\nG1 E{flush_length_2 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_2 * 0.02} F50\nG1 E{flush_length_2 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_2 * 0.02} F50\nG1 E{flush_length_2 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_2 * 0.02} F50\nG1 E{flush_length_2 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_2 * 0.02} F50\n; FLUSH_END\nG1 E-[new_retract_length_toolchange] F1800\nG1 E[new_retract_length_toolchange] F300\n{endif}\n\n{if flush_length_3 > 1}\n; FLUSH_START\nG1 E{flush_length_3 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_3 * 0.02} F50\nG1 E{flush_length_3 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_3 * 0.02} F50\nG1 E{flush_length_3 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_3 * 0.02} F50\nG1 E{flush_length_3 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_3 * 0.02} F50\nG1 E{flush_length_3 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_3 * 0.02} F50\n; FLUSH_END\nG1 E-[new_retract_length_toolchange] F1800\nG1 E[new_retract_length_toolchange] F300\n{endif}\n\n{if flush_length_4 > 1}\n; FLUSH_START\nG1 E{flush_length_4 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_4 * 0.02} F50\nG1 E{flush_length_4 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_4 * 0.02} F50\nG1 E{flush_length_4 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_4 * 0.02} F50\nG1 E{flush_length_4 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_4 * 0.02} F50\nG1 E{flush_length_4 * 0.18} F{new_filament_e_feedrate}\nG1 E{flush_length_4 * 0.02} F50\n; FLUSH_END\n{endif}\n; FLUSH_START\nM400\nM109 S[new_filament_temp]\nG1 E2 F{new_filament_e_feedrate} ;Compensate for filament spillage during waiting temperature\n; FLUSH_END\nM400\nG92 E0\nG1 E-[new_retract_length_toolchange] F1800\nM106 P1 S255\nM400 S3\nG1 X80 F15000\nG1 X60 F15000\nG1 X80 F15000\nG1 X60 F15000; shake to put down garbage\n\nG1 X70 F5000\nG1 X90 F3000\nG1 Y255 F4000\nG1 X100 F5000\nG1 Y265 F5000\nG1 X70 F10000\nG1 X100 F5000\nG1 X70 F10000\nG1 X100 F5000\nG1 X165 F15000; wipe and shake\nG1 Y256 ; move Y to aside, prevent collision\nM400\nG1 Z{max_layer_z + 3.0} F3000\n{if layer_z <= (initial_layer_print_height + 0.001)}\nM204 S[initial_layer_acceleration]\n{else}\nM204 S[default_acceleration]\n{endif}\n{else}\nG1 X[x_after_toolchange] Y[y_after_toolchange] Z[z_after_toolchange] F12000\n{endif}\nM621 S[next_extruder]A","circle_compensation_manual_offset":"0","circle_compensation_speed":["200"],"close_additional_fan_first_x_layers":["1"],"close_fan_the_first_x_layers":["1"],"compatible_printers_condition":"","complete_print_exhaust_fan_speed":["70"],"cool_plate_temp":["35"],"cool_plate_temp_initial_layer":["35"],"cooling_filter_enabled":"0","cooling_perimeter_transition_distance":["10"],"cooling_slowdown_logic":["uniform_cooling"],"counter_coef_1":["0"],"counter_coef_2":["0.008"],"counter_coef_3":["-0.041"],"counter_limit_max":["0.033"],"counter_limit_min":["-0.035"],"counterbore_hole_bridging":"none","curr_bed_type":"Textured PEI Plate","default_acceleration":["10000","10000"],"default_ams_type":"-1","default_filament_colour":[""],"default_filament_profile":["Bambu PLA Basic @BBL X1C"],"default_jerk":"0","default_nozzle_volume_type":["Standard"],"default_print_profile":"0.20mm Standard @BBL X1C","deretraction_speed":["30","30"],"detect_floating_vertical_shell":"1","detect_narrow_internal_solid_infill":"1","detect_overhang_wall":"1","detect_thin_wall":"0","diameter_limit":["50"],"different_settings_to_system":["bottom_shell_layers;top_shell_layers","",""],"draft_shield":"disabled","during_print_exhaust_fan_speed":["70"],"elefant_foot_compensation":"0.15","embedding_wall_into_infill":"0","enable_arc_fitting":"1","enable_circle_compensation":"0","enable_filament_dynamic_map":"0","enable_height_slowdown":["0","0"],"enable_long_retraction_when_cut":"2","enable_mixed_color_sublayer":"0","enable_order_independent_overlap_carving":"0","enable_overhang_bridge_fan":["1"],"enable_overhang_speed":["1","1"],"enable_pre_heating":"0","enable_pressure_advance":["0"],"enable_prime_tower":"1","enable_support":"0","enable_support_ironing":"0","enable_tower_interface_features":"0","enable_wrapping_detection":"0","enforce_support_layers":"0","eng_plate_temp":["0"],"eng_plate_temp_initial_layer":["0"],"ensure_vertical_shell_thickness":"enabled","exclude_object":"1","extruder_ams_count":[],"extruder_clearance_dist_to_rod":"33","extruder_clearance_height_to_lid":"90","extruder_clearance_height_to_rod":"34","extruder_clearance_max_radius":"68","extruder_colour":["#018001"],"extruder_max_nozzle_count":["1"],"extruder_nozzle_stats":[],"extruder_offset":["0x2"],"extruder_printable_area":[],"extruder_printable_height":[],"extruder_type":["Direct Drive"],"extruder_variant_list":["Direct Drive Standard,Direct Drive High Flow"],"fan_cooling_layer_time":["100"],"fan_direction":"left","fan_max_speed":["100"],"fan_min_speed":["100"],"farthest_point_timelapse":"1","filament_adaptive_volumetric_speed":["0"],"filament_adhesiveness_category":["100"],"filament_bridge_speed":["25"],"filament_change_length":["5"],"filament_change_length_nc":["10"],"filament_colour":["#00AE42"],"filament_cooling_before_tower":["0"],"filament_cost":["19.99"],"filament_density":["1.26"],"filament_deretraction_speed":["nil"],"filament_dev_ams_drying_ams_limitations":["1"],"filament_dev_ams_drying_heat_distortion_temperature":["45"],"filament_dev_ams_drying_temperature":["45"],"filament_dev_ams_drying_time":["12"],"filament_dev_chamber_drying_bed_temperature":["70"],"filament_dev_chamber_drying_time":["12"],"filament_dev_drying_cooling_temperature":["45"],"filament_dev_drying_softening_temperature":["50"],"filament_diameter":["1.75"],"filament_enable_overhang_speed":["1"],"filament_end_gcode":["; filament end gcode \n\n"],"filament_extruder_compatibility":["0"],"filament_extruder_variant":["Direct Drive Standard"],"filament_flow_ratio":["0.98"],"filament_flush_temp":["0"],"filament_flush_temp_fast":["0"],"filament_flush_volumetric_speed":["0"],"filament_ids":["GFA00"],"filament_is_mixed":["0"],"filament_is_support":["0"],"filament_long_retractions_when_cut":["1"],"filament_map":["1"],"filament_map_2":["1"],"filament_map_mode":"Auto For Flush","filament_max_volumetric_speed":["21"],"filament_metal_stickiness":["None"],"filament_minimal_purge_on_wipe_tower":["15"],"filament_mixed_components":[""],"filament_mixed_gradient":["0"],"filament_mixed_gradient_curve":[""],"filament_mixed_gradient_per_part":["0"],"filament_mixed_gradient_range":[""],"filament_mixed_sublayer_ratios":[""],"filament_notes":"","filament_nozzle_map":["1"],"filament_overhang_1_4_speed":["0"],"filament_overhang_2_4_speed":["50"],"filament_overhang_3_4_speed":["30"],"filament_overhang_4_4_speed":["10"],"filament_overhang_totally_speed":["10"],"filament_pre_cooling_temperature":["0"],"filament_pre_cooling_temperature_nc":["0"],"filament_preheat_temperature_delta":["0"],"filament_prime_volume":["30"],"filament_prime_volume_nc":["60"],"filament_printable":["3"],"filament_ramming_travel_time":["0"],"filament_ramming_travel_time_nc":["0"],"filament_ramming_volumetric_speed":["-1"],"filament_ramming_volumetric_speed_nc":["-1"],"filament_retract_before_wipe":["nil"],"filament_retract_length_nc":["14"],"filament_retract_restart_extra":["nil"],"filament_retract_when_changing_layer":["nil"],"filament_retraction_distances_when_cut":["18"],"filament_retraction_length":["nil"],"filament_retraction_minimum_travel":["nil"],"filament_retraction_speed":["nil"],"filament_scarf_gap":["0%"],"filament_scarf_height":["10%"],"filament_scarf_length":["10"],"filament_scarf_seam_type":["none"],"filament_self_index":["1"],"filament_settings_id":["Bambu PLA Basic @BBL X1C"],"filament_shrink":["100%"],"filament_soluble":["0"],"filament_start_gcode":["; filament start gcode\n{if  (bed_temperature[current_extruder] >55)||(bed_temperature_initial_layer[current_extruder] >55)}M106 P3 S200\n{elsif(bed_temperature[current_extruder] >50)||(bed_temperature_initial_layer[current_extruder] >50)}M106 P3 S150\n{elsif(bed_temperature[current_extruder] >45)||(bed_temperature_initial_layer[current_extruder] >45)}M106 P3 S50\n{endif}\nM142 P1 R35 S40\n{if activate_air_filtration[current_extruder] && support_air_filtration}\nM106 P3 S{during_print_exhaust_fan_speed_num[current_extruder]} \n{endif}"],"filament_tower_interface_pre_extrusion_dist":["10"],"filament_tower_interface_pre_extrusion_length":["0"],"filament_tower_interface_print_temp":["-1"],"filament_tower_interface_purge_volume":["20"],"filament_tower_ironing_area":["4"],"filament_type":["PLA"],"filament_velocity_adaptation_factor":["1"],"filament_vendor":["Bambu Lab"],"filament_volume_map":["0"],"filament_wipe":["nil"],"filament_wipe_distance":["nil"],"filament_z_hop":["nil"],"filament_z_hop_types":["nil"],"filename_format":"{input_filename_base}_{filament_type[0]}_{print_time}.gcode","fill_multiline":"1","filter_out_gap_fill":"0","first_layer_print_sequence":["0"],"first_x_layer_fan_speed":["0"],"first_x_layer_part_fan_speed":["0"],"flush_into_infill":"0","flush_into_objects":"0","flush_into_support":"1","flush_multiplier":["1"],"flush_multiplier_fast":["1.2"],"flush_volumes_matrix":["0","280","280","280","280","0","280","280","280","280","0","280","280","280","280","0"],"flush_volumes_vector":["140","140","140","140","140","140","140","140"],"from":"project","full_fan_speed_layer":["0"],"fuzzy_skin":"none","fuzzy_skin_first_layer":"0","fuzzy_skin_mode":"displacement","fuzzy_skin_noise_type":"classic","fuzzy_skin_octaves":"4","fuzzy_skin_persistence":"0.5","fuzzy_skin_point_distance":"0.8","fuzzy_skin_scale":"1","fuzzy_skin_thickness":"0.3","gap_infill_speed":["200","200"],"gcode_add_line_number":"0","gcode_flavor":"marlin","grab_length":["0"],"group_algo_with_time":"0","has_filament_switcher":"0","has_scarf_joint_seam":"0","head_wrap_detect_zone":[],"hole_coef_1":["0"],"hole_coef_2":["-0.008"],"hole_coef_3":["0.23415"],"hole_limit_max":["0.22"],"hole_limit_min":["0.088"],"hot_plate_temp":["55"],"hot_plate_temp_initial_layer":["55"],"hotend_cooling_rate":["2","2"],"hotend_heating_rate":["2","2"],"impact_strength_z":["13.8"],"independent_support_layer_height":"1","infill_combination":"0","infill_direction":"45","infill_instead_top_bottom_surfaces":"0","infill_jerk":"9","infill_lock_depth":"1","infill_rotate_step":"0","infill_shift_step":"0.4","infill_wall_overlap":"15%","inherits_group":["0.28mm Extra Draft @BBL X1C","Bambu PLA Basic @BBL X1C","Bambu Lab X1 Carbon 0.4 nozzle"],"initial_layer_acceleration":["500","500"],"initial_layer_flow_ratio":"1","initial_layer_infill_speed":["105","105"],"initial_layer_jerk":"9","initial_layer_line_width":"0.5","initial_layer_print_height":"0.2","initial_layer_speed":["50","50"],"initial_layer_travel_acceleration":["6000","6000"],"inner_wall_acceleration":["0","0"],"inner_wall_jerk":"9","inner_wall_line_width":"0.45","inner_wall_speed":["200","200"],"interface_shells":"0","interlocking_beam":"0","interlocking_beam_layer_count":"2","interlocking_beam_width":"0.8","interlocking_boundary_avoidance":"2","interlocking_depth":"2","interlocking_orientation":"22.5","internal_bridge_support_thickness":"0.8","internal_solid_infill_line_width":"0.42","internal_solid_infill_pattern":"zig-zag","internal_solid_infill_speed":["200","200"],"ironing_direction":"45","ironing_fan_speed":["-1"],"ironing_flow":"10%","ironing_inset":"0.21","ironing_pattern":"zig-zag","ironing_spacing":"0.15","ironing_speed":"30","ironing_type":"no ironing","is_infill_first":"0","layer_change_gcode":"; layer num/total_layer_count: {layer_num+1}/[total_layer_count]\n; update layer progress\nM73 L{layer_num+1}\nM991 S0 P{layer_num} ;notify layer change","layer_height":"0.28","line_width":"0.42","locked_skeleton_infill_pattern":"zigzag","locked_skin_infill_pattern":"crosszag","long_retractions_when_cut":["0","0"],"long_retractions_when_ec":["0"],"machine_bed_mass_Y":"0","machine_end_gcode":";===== date: 20230428 =====================\nM400 ; wait for buffer to clear\nG92 E0 ; zero the extruder\nG1 E-0.8 F1800 ; retract\nG1 Z{max_layer_z + 0.5} F900 ; lower z a little\nG1 X65 Y245 F12000 ; move to safe pos \nG1 Y265 F3000\n\nG1 X65 Y245 F12000\nG1 Y265 F3000\nM140 S0 ; turn off bed\nM106 S0 ; turn off fan\nM106 P2 S0 ; turn off remote part cooling fan\nM106 P3 S0 ; turn off chamber cooling fan\n\nG1 X100 F12000 ; wipe\n; pull back filament to AMS\nM620 S255\nG1 X20 Y50 F12000\nG1 Y-3\nT255\nG1 X65 F12000\nG1 Y265\nG1 X100 F12000 ; wipe\nM621 S255\nM104 S0 ; turn off hotend\n\nM622.1 S1 ; for prev firmware, default turned on\nM1002 judge_flag timelapse_record_flag\nM622 J1\n    M400 ; wait all motion done\n    M991 S0 P-1 ;end smooth timelapse at safe pos\n    M400 S3 ;wait for last picture to be taken\nM623; end of \"timelapse_record_flag\"\n\nM400 ; wait all motion done\nM17 S\nM17 Z0.4 ; lower z motor current to reduce impact if there is something in the bottom\n{if (max_layer_z + 100.0) < 250}\n    G1 Z{max_layer_z + 100.0} F600\n    G1 Z{max_layer_z +98.0}\n{else}\n    G1 Z250 F600\n    G1 Z248\n{endif}\nM400 P100\nM17 R ; restore z current\n\nG90\nG1 X128 Y250 F3600\n\nM220 S100  ; Reset feedrate magnitude\nM201.2 K1.0 ; Reset acc magnitude\nM73.2   R1.0 ;Reset left time magnitude\nM1002 set_gcode_claim_speed_level : 0\n\nM17 X0.8 Y0.8 Z0.5 ; lower motor current to 45% power\n","machine_hotend_change_time":"0","machine_load_filament_time":"29","machine_max_acceleration_e":["5000","5000","5000","5000"],"machine_max_acceleration_extruding":["20000","20000","20000","20000"],"machine_max_acceleration_retracting":["5000","5000","5000","5000"],"machine_max_acceleration_travel":["9000","9000","9000","9000"],"machine_max_acceleration_x":["20000","20000","20000","20000"],"machine_max_acceleration_y":["20000","20000","20000","20000"],"machine_max_acceleration_z":["500","500","500","500"],"machine_max_force_Y":"0","machine_max_jerk_e":["2.5","2.5","2.5","2.5"],"machine_max_jerk_x":["9","9","9","9"],"machine_max_jerk_y":["9","9","9","9"],"machine_max_jerk_z":["3","3","3","3"],"machine_max_printed_mass":"0","machine_max_speed_e":["30","30","30","30"],"machine_max_speed_x":["500","500","500","500"],"machine_max_speed_y":["500","500","500","500"],"machine_max_speed_z":["20","20","20","20"],"machine_min_extruding_rate":["0"],"machine_min_travel_rate":["0"],"machine_pause_gcode":"M400 U1","machine_prepare_compensation_time":"260","machine_start_gcode":"G0 Z20 F9000\nG92 E0; G1 E-10 F1200\nG28\nM970 Q1 A10 B10 C130 K0\nM970 Q1 A10 B131 C250 K1\nM974 Q1 S1 P0\nM970 Q0 A10 B10 C130 H20 K0\nM970 Q0 A10 B131 C250 K1\nM974 Q0 S1 P0\nM220 S100 ;Reset Feedrate\nM221 S100 ;Reset Flowrate\nG29 ;Home\nG90;\nG92 E0 ;Reset Extruder \nG1 Z2.0 F3000 ;Move Z Axis up \nG1 X10.1 Y20 Z0.28 F5000.0 ;Move to start position\nM109 S205;\nG1 X10.1 Y200.0 Z0.28 F1500.0 E15 ;Draw the first line\nG1 X10.4 Y200.0 Z0.28 F5000.0 ;Move to side a little\nG1 X10.4 Y20 Z0.28 F1500.0 E30 ;Draw the second line\nG92 E0 ;Reset Extruder \nG1 X110 Y110 Z2.0 F3000 ;Move Z Axis up","machine_switch_extruder_time":"0","machine_unload_filament_time":"28","master_extruder_id":"1","max_bridge_length":"0","max_layer_height":["0.28"],"max_travel_detour_distance":"0","min_bead_width":"85%","min_feature_size":"25%","min_layer_height":["0.08"],"minimum_sparse_infill_area":"15","mmu_segmented_region_interlocking_depth":"0","mmu_segmented_region_max_width":"0","monotonic_travel_into_wall":"0%","name":"project_settings","no_slow_down_for_cooling_on_outwalls":["0"],"nozzle_diameter":["0.4"],"nozzle_flush_dataset":["0","0"],"nozzle_height":"4.2","nozzle_temperature":["220"],"nozzle_temperature_initial_layer":["220"],"nozzle_temperature_range_high":["240"],"nozzle_temperature_range_low":["190"],"nozzle_type":["hardened_steel","hardened_steel"],"nozzle_volume":["107","107"],"nozzle_volume_type":["Standard"],"only_one_wall_first_layer":"0","ooze_prevention":"0","other_layers_print_sequence":["0"],"other_layers_print_sequence_nums":"0","outer_wall_acceleration":["5000","5000"],"outer_wall_jerk":"9","outer_wall_line_width":"0.42","outer_wall_speed":["200","200"],"overhang_1_4_speed":["0","0"],"overhang_2_4_speed":["50","50"],"overhang_3_4_speed":["30","30"],"overhang_4_4_speed":["10","10"],"overhang_fan_speed":["100"],"overhang_fan_threshold":["50%"],"overhang_threshold_participating_cooling":["95%"],"overhang_totally_speed":["10","10"],"override_filament_scarf_seam_setting":"0","override_process_overhang_speed":["0"],"physical_extruder_map":["0"],"post_process":[],"pre_start_fan_time":["0"],"precise_outer_wall":"0","precise_z_height":"0","pressure_advance":["0.02"],"prime_tower_brim_width":"3","prime_tower_enable_framework":"0","prime_tower_extra_rib_length":"0","prime_tower_fillet_wall":"1","prime_tower_flat_ironing":"0","prime_tower_infill_gap":"150%","prime_tower_lift_height":"-1","prime_tower_lift_speed":"90","prime_tower_max_speed":"90","prime_tower_rib_wall":"1","prime_tower_rib_width":"8","prime_tower_skip_points":"1","prime_tower_width":"35","prime_volume_mode":"Default","print_compatible_printers":["Bambu Lab X1 Carbon 0.4 nozzle","Bambu Lab X1 0.4 nozzle","Bambu Lab P1S 0.4 nozzle","Bambu Lab X1E 0.4 nozzle"],"print_extruder_id":["1","1"],"print_extruder_variant":["Direct Drive Standard","Direct Drive High Flow"],"print_flow_ratio":"1","print_in_clockwise":"0","print_sequence":"by layer","print_settings_id":"0.28mm Extra Draft @BBL X1C","printable_area":["0x0","256x0","256x256","0x256"],"printable_height":"250","printer_extruder_id":["1","1"],"printer_extruder_variant":["Direct Drive Standard","Direct Drive High Flow"],"printer_model":"Bambu Lab X1 Carbon","printer_notes":"","printer_settings_id":"Bambu Lab X1 Carbon 0.4 nozzle","printer_structure":"corexy","printer_technology":"FFF","printer_variant":"0.4","printing_by_object_gcode":"","process_notes":"","raft_contact_distance":"0.1","raft_expansion":"1.5","raft_first_layer_density":"90%","raft_first_layer_expansion":"-1","raft_layers":"0","reduce_crossing_wall":"0","reduce_fan_stop_start_freq":["1"],"reduce_infill_retraction_mode":"Auto","required_nozzle_HRC":["3"],"resolution":"0.012","retract_before_wipe":["0%","0%"],"retract_length_toolchange":["2","2"],"retract_lift_above":["0","0"],"retract_lift_below":["249","249"],"retract_restart_extra":["0","0"],"retract_restart_extra_toolchange":["0","0"],"retract_when_changing_layer":["1","1"],"retraction_distances_when_cut":["18","18"],"retraction_distances_when_ec":["0"],"retraction_length":["0.8","0.8"],"retraction_minimum_travel":["1","1"],"retraction_speed":["30","30"],"role_base_wipe_speed":"1","scan_first_layer":"1","scarf_angle_threshold":"155","seam_gap":"15%","seam_placement_away_from_overhangs":"0","seam_position":"aligned","seam_slope_conditional":"1","seam_slope_entire_loop":"0","seam_slope_gap":"0","seam_slope_inner_walls":"1","seam_slope_min_length":"10","seam_slope_start_height":"10%","seam_slope_steps":"10","seam_slope_type":"none","silent_mode":"0","single_extruder_multi_material":"1","skeleton_infill_density":"15%","skeleton_infill_line_width":"0.45","skin_infill_density":"15%","skin_infill_depth":"2","skin_infill_line_width":"0.45","skirt_distance":"2","skirt_height":"1","skirt_loops":"0","skirt_per_object":"1","slice_closing_radius":"0.049","slicing_mode":"regular","slow_down_for_layer_cooling":["1"],"slow_down_layer_time":["4"],"slow_down_min_speed":["20"],"slowdown_end_acc":["100000","100000"],"slowdown_end_height":["400","400"],"slowdown_end_speed":["1000","1000"],"slowdown_start_acc":["100000","100000"],"slowdown_start_height":["0","0"],"slowdown_start_speed":["1000","1000"],"small_perimeter_speed":["50%","50%"],"small_perimeter_threshold":["0","0"],"smooth_coefficient":"150","smooth_speed_discontinuity_area":"1","solid_infill_filament":"0","sparse_infill_acceleration":["100%","100%"],"sparse_infill_anchor":"400%","sparse_infill_anchor_max":"20","sparse_infill_density":"15%","sparse_infill_filament":"0","sparse_infill_lattice_angle_1":"-45","sparse_infill_lattice_angle_2":"45","sparse_infill_line_width":"0.45","sparse_infill_pattern":"grid","sparse_infill_speed":["200","200"],"spiral_mode":"0","spiral_mode_max_xy_smoothing":"200%","spiral_mode_smooth":"0","standby_temperature_delta":"-5","start_end_points":["30x-3","54x245"],"supertack_plate_temp":["45"],"supertack_plate_temp_initial_layer":["45"],"support_air_filtration":"0","support_angle":"0","support_base_pattern":"default","support_base_pattern_spacing":"2.5","support_bottom_interface_spacing":"0.5","support_bottom_z_distance":"0.2","support_chamber_temp_control":"0","support_cooling_filter":"0","support_critical_regions_only":"0","support_expansion":"0","support_fast_purge_mode":"0","support_filament":"0","support_interface_bottom_layers":"2","support_interface_filament":"0","support_interface_loop_pattern":"0","support_interface_not_for_body":"1","support_interface_pattern":"auto","support_interface_spacing":"0.5","support_interface_speed":["80","80"],"support_interface_top_layers":"2","support_ironing_direction":"0","support_ironing_flow":"10%","support_ironing_inset":"0","support_ironing_pattern":"zig-zag","support_ironing_spacing":"0.15","support_ironing_speed":"30","support_line_width":"0.42","support_object_first_layer_gap":"0.2","support_object_skip_flush":"0","support_object_xy_distance":"0.35","support_on_build_plate_only":"0","support_remove_small_overhang":"1","support_speed":["150","150"],"support_style":"default","support_threshold_angle":"40","support_top_z_distance":"0.2","support_type":"tree(auto)","symmetric_infill_y_axis":"0","temperature_vitrification":["45"],"template_custom_gcode":"","textured_plate_temp":["55"],"textured_plate_temp_initial_layer":["55"],"thick_bridges":"0","thumbnail_size":["50x50"],"time_lapse_gcode":";========Date 20250206========\nM622.1 S1 ; for prev firmware, default turned on\nM1002 judge_flag timelapse_record_flag\nM622 J1\n{if timelapse_type == 0} ; timelapse without wipe tower\nM971 S11 C10 O0\n{elsif timelapse_type == 1} ; timelapse with wipe tower\nG92 E0\nG1 X65 Y245 F20000 ; move to safe pos\nG17\nG2 Z{layer_z} I0.86 J0.86 P1 F20000\nG1 Y265 F3000\nM400 P300\nM971 S11 C10 O0\nG92 E0\nG1 X100 F5000\nG1 Y255 F20000\n{endif}\nM623\n","timelapse_type":"0","top_area_threshold":"200%","top_color_penetration_layers":"4","top_one_wall_type":"all top","top_shell_layers":"6","top_shell_thickness":"1","top_solid_infill_flow_ratio":["1","1"],"top_surface_acceleration":["2000","2000"],"top_surface_density":"100%","top_surface_jerk":"9","top_surface_line_width":"0.45","top_surface_pattern":"monotonicline","top_surface_speed":["200","200"],"top_z_overrides_xy_distance":"0","travel_acceleration":["10000","10000"],"travel_jerk":"9","travel_short_distance_acceleration":["250","250"],"travel_speed":["500","500"],"travel_speed_z":["0","0"],"tree_support_branch_angle":"45","tree_support_branch_diameter":"2","tree_support_branch_diameter_angle":"5","tree_support_branch_distance":"5","tree_support_wall_count":"-1","upward_compatible_machine":["Bambu Lab P1S 0.4 nozzle","Bambu Lab P1P 0.4 nozzle","Bambu Lab X1 0.4 nozzle","Bambu Lab X1E 0.4 nozzle","Bambu Lab A1 0.4 nozzle","Bambu Lab H2D 0.4 nozzle","Bambu Lab H2D Pro 0.4 nozzle","Bambu Lab H2S 0.4 nozzle","Bambu Lab P2S 0.4 nozzle","Bambu Lab H2C 0.4 nozzle","Bambu Lab X2D 0.4 nozzle","Bambu Lab A2L 0.4 nozzle"],"use_firmware_retraction":"0","use_relative_e_distances":"1","version":"02.08.02.61","vertical_shell_speed":["80%","80%"],"volumetric_speed_coefficients":["0 0 0 0 0 0"],"wall_distribution_count":"1","wall_filament":"0","wall_generator":"classic","wall_loops":"2","wall_sequence":"inner wall/outer wall","wall_transition_angle":"10","wall_transition_filter_deviation":"25%","wall_transition_length":"100%","wipe":["1","1"],"wipe_distance":["2","2"],"wipe_speed":"80%","wipe_tower_no_sparse_layers":"0","wipe_tower_rotation_angle":"0","wipe_tower_x":["15"],"wipe_tower_y":["220"],"wrapping_detection_gcode":"","wrapping_detection_layers":"20","wrapping_exclude_area":[],"xy_contour_compensation":"0","xy_hole_compensation":"0","z_direction_outwall_speed_continuous":"0","z_hop":["0.4","0.4"],"z_hop_types":["Auto Lift","Auto Lift"]};
  /* the filament settings that change for Bambu PETG Basic @BBL X1C, also exported from Bambu Studio */
  const BAMBU_PETG = {"activate_air_filtration":["0"],"additional_cooling_fan_speed":["0"],"chamber_temperatures":["0"],"circle_compensation_speed":["200"],"close_fan_the_first_x_layers":["3"],"close_additional_fan_first_x_layers":["3"],"complete_print_exhaust_fan_speed":["70"],"cool_plate_temp":["0"],"cool_plate_temp_initial_layer":["0"],"counter_coef_1":["0"],"counter_coef_2":["0.008"],"counter_coef_3":["-0.041"],"counter_limit_max":["0.033"],"counter_limit_min":["-0.035"],"diameter_limit":["50"],"during_print_exhaust_fan_speed":["70"],"eng_plate_temp":["70"],"eng_plate_temp_initial_layer":["70"],"fan_cooling_layer_time":["30"],"fan_max_speed":["40"],"fan_min_speed":["20"],"filament_adaptive_volumetric_speed":["0"],"filament_extruder_compatibility":["0"],"filament_cooling_before_tower":["0"],"filament_preheat_temperature_delta":["0"],"filament_tower_interface_pre_extrusion_dist":["10"],"filament_tower_interface_pre_extrusion_length":["0"],"filament_tower_ironing_area":["4"],"filament_tower_interface_purge_volume":["20"],"filament_tower_interface_print_temp":["-1"],"filament_cost":["17.99"],"filament_density":["1.25"],"filament_deretraction_speed":["nil"],"filament_dev_ams_drying_ams_limitations":["1"],"filament_dev_ams_drying_heat_distortion_temperature":["75"],"filament_dev_ams_drying_temperature":["65"],"filament_dev_ams_drying_time":["12"],"filament_dev_chamber_drying_bed_temperature":["80"],"filament_dev_chamber_drying_time":["12.0"],"filament_dev_drying_cooling_temperature":["55"],"filament_dev_drying_softening_temperature":["60"],"filament_diameter":["1.75"],"filament_extruder_variant":["Direct Drive Standard"],"filament_flow_ratio":["0.95"],"filament_flush_temp":["0"],"filament_flush_temp_fast":["0"],"filament_flush_volumetric_speed":["0"],"filament_is_support":["0"],"filament_long_retractions_when_cut":["1"],"filament_max_volumetric_speed":["15"],"filament_metal_stickiness":["High"],"filament_minimal_purge_on_wipe_tower":["15"],"filament_pre_cooling_temperature":["0"],"filament_pre_cooling_temperature_nc":["0"],"filament_prime_volume":["45"],"filament_prime_volume_nc":["60"],"filament_printable":["3"],"filament_ramming_travel_time_nc":["0"],"filament_ramming_volumetric_speed":["-1"],"filament_ramming_volumetric_speed_nc":["-1"],"filament_retract_before_wipe":["nil"],"filament_retract_restart_extra":["nil"],"filament_retract_when_changing_layer":["nil"],"filament_retraction_distances_when_cut":["18"],"filament_retraction_length":["0.4"],"filament_retraction_minimum_travel":["nil"],"filament_retraction_speed":["nil"],"filament_scarf_seam_type":["none"],"filament_settings_id":["Bambu PETG Basic @BBL X1C"],"filament_shrink":["100%"],"filament_soluble":["0"],"filament_type":["PETG"],"filament_vendor":["Bambu Lab"],"filament_wipe":["1"],"filament_wipe_distance":["1"],"filament_z_hop":["nil"],"filament_z_hop_types":["Spiral Lift"],"full_fan_speed_layer":["0"],"additional_fan_full_speed_layer":["0"],"filament_scarf_height":["10%"],"filament_scarf_gap":["0%"],"filament_scarf_length":["10"],"filament_ramming_travel_time":["0"],"filament_retract_length_nc":["14"],"filament_enable_overhang_speed":["1"],"filament_overhang_1_4_speed":["0"],"filament_overhang_2_4_speed":["50"],"filament_overhang_3_4_speed":["30"],"filament_overhang_4_4_speed":["10"],"filament_overhang_totally_speed":["10"],"filament_bridge_speed":["25"],"filament_change_length":["10"],"filament_velocity_adaptation_factor":["1"],"hot_plate_temp":["70"],"hot_plate_temp_initial_layer":["70"],"hole_coef_1":["0"],"hole_coef_2":["-0.008"],"hole_coef_3":["0.23415"],"hole_limit_max":["0.22"],"hole_limit_min":["0.088"],"impact_strength_z":["13.6"],"long_retractions_when_ec":["0"],"no_slow_down_for_cooling_on_outwalls":["0"],"nozzle_temperature":["255"],"nozzle_temperature_initial_layer":["245"],"nozzle_temperature_range_high":["270"],"nozzle_temperature_range_low":["230"],"overhang_fan_speed":["50"],"overhang_fan_threshold":["10%"],"override_process_overhang_speed":["0"],"reduce_fan_stop_start_freq":["1"],"required_nozzle_HRC":["3"],"retraction_distances_when_ec":["0"],"slow_down_for_layer_cooling":["1"],"cooling_slowdown_logic":["uniform_cooling"],"cooling_perimeter_transition_distance":["10"],"slow_down_layer_time":["12"],"slow_down_min_speed":["10"],"supertack_plate_temp":["70"],"supertack_plate_temp_initial_layer":["70"],"temperature_vitrification":["60"],"textured_plate_temp":["70"],"textured_plate_temp_initial_layer":["70"],"volumetric_speed_coefficients":["0 0 0 0 0 0"],"filament_start_gcode":["; filament start gcode\n{if (bed_temperature[current_extruder] >80)||(bed_temperature_initial_layer[current_extruder] >80)}M106 P3 S255\n{elsif (bed_temperature[current_extruder] >60)||(bed_temperature_initial_layer[current_extruder] >60)}M106 P3 S180\n{endif}\n\n{if activate_air_filtration[current_extruder] && support_air_filtration}\nM106 P3 S{during_print_exhaust_fan_speed_num[current_extruder]} \n{endif}"],"filament_end_gcode":["; filament end gcode \n\n"],"filament_adhesiveness_category":["300"],"filament_change_length_nc":["10"],"first_x_layer_fan_speed":["0"],"pre_start_fan_time":["2"],"filament_ids":["GFG00"]};
  /* A Bambu Studio project (.3mf) with the flat part in the middle of the plate and those settings in it, so it
     opens ready to slice. Returns the files of the package; zip them with zipDeflate. */
  function bambuProject(D, title) {
    const m = printMesh(D), p = m.pos, ix = m.idx, n = p.length / 3, f = x => String(Math.round(x * 1e4) / 1e4);
    let w = 0, hh = 0; for (let i = 0; i < p.length; i += 3) { w = Math.max(w, p[i]); hh = Math.max(hh, p[i + 1]); }
    const bed = (BAMBU && +((BAMBU.printable_area || [])[2] || '256x256').split('x')[0]) || 256, tx = bed / 2 - w / 2, ty = bed / 2 - hh / 2;
    const NS = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" requiredextensions="p"';
    const out = [`<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" ${NS}>\n <metadata name="BambuStudio:3mfVersion">1</metadata>\n <resources>\n  <object id="1" p:UUID="00010000-81cb-4c03-9d28-80fed5dfa1dc" type="model">\n   <mesh>\n    <vertices>\n`];
    for (let i = 0; i < n; i++) out.push(`     <vertex x="${f(p[3 * i])}" y="${f(p[3 * i + 1])}" z="${f(p[3 * i + 2])}"/>\n`);
    out.push('    </vertices>\n    <triangles>\n');
    for (let k = 0; k < ix.length; k += 3) out.push(`     <triangle v1="${ix[k]}" v2="${ix[k + 1]}" v3="${ix[k + 2]}"/>\n`);
    out.push('    </triangles>\n   </mesh>\n  </object>\n </resources>\n <build/>\n</model>\n');
    const day = new Date().toISOString().slice(0, 10), esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const main = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" ${NS}>
 <metadata name="Application">BambuStudio-${(BAMBU && BAMBU.version) || '02.00.00.00'}</metadata>
 <metadata name="BambuStudio:3mfVersion">1</metadata>
 <metadata name="CreationDate">${day}</metadata>
 <metadata name="ModificationDate">${day}</metadata>
 <metadata name="Title">${esc(title)}</metadata>
 <resources>
  <object id="2" p:UUID="00000001-61cb-4c03-9d28-80fed5dfa1dc" type="model">
   <components>
    <component p:path="/3D/Objects/object_1.model" objectid="1" p:UUID="00010000-b206-40ff-9872-83e8017abed1" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>
   </components>
  </object>
 </resources>
 <build p:UUID="2c7c17d8-22b5-4d84-8835-1976022ea369">
  <item objectid="2" p:UUID="00000002-b1ec-4553-aec9-835e5b724bb4" transform="1 0 0 0 1 0 0 0 1 ${f(tx)} ${f(ty)} 0" printable="1"/>
 </build>
</model>
`;
    const settings = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="2">
    <metadata key="name" value="${esc(title)}"/>
    <metadata key="extruder" value="1"/>
    <part id="1" subtype="normal_part">
      <metadata key="name" value="${esc(title)}"/>
      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
    </part>
  </object>
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value=""/>
    <metadata key="locked" value="false"/>
    <model_instance>
      <metadata key="object_id" value="2"/>
      <metadata key="instance_id" value="0"/>
    </model_instance>
  </plate>
  <assemble>
  </assemble>
</config>
`;
    const rels = t => `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n <Relationship Target="${t}" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n</Relationships>\n`;
    return [
      { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n <Default Extension="png" ContentType="image/png"/>\n <Default Extension="gcode" ContentType="text/x.gcode"/>\n</Types>\n' },
      { name: '_rels/.rels', data: rels('/3D/3dmodel.model') },
      { name: '3D/3dmodel.model', data: main },
      { name: '3D/_rels/3dmodel.model.rels', data: rels('/3D/Objects/object_1.model') },
      { name: '3D/Objects/object_1.model', data: out.join('') },
      { name: 'Metadata/project_settings.config', data: JSON.stringify(D.P.material === 'petg' && BAMBU_PETG ? Object.assign({}, BAMBU, BAMBU_PETG, { inherits_group: [BAMBU.inherits_group[0], 'Bambu PETG Basic @BBL X1C', BAMBU.inherits_group[2]] }) : BAMBU || {}, null, 4) },
      { name: 'Metadata/model_settings.config', data: settings },
      { name: 'Metadata/slice_info.config', data: '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n  <header>\n    <header_item key="X-BBL-Client-Type" value="slicer"/>\n  </header>\n</config>\n' }
    ];
  }
  /* zip with deflate where the platform has CompressionStream (browsers, Node 18+), stored otherwise */
  async function zipDeflate(files) {
    const enc = new TextEncoder(), parts = [], central = []; let off = 0;
    const now = new Date(), dt = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate(), tm = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    for (const x of files) {
      const raw = typeof x.data === 'string' ? enc.encode(x.data) : x.data, crc = crc32(raw);
      let data = raw, method = 0;
      if (x.store !== true && raw.length > 256 && typeof CompressionStream !== 'undefined') {
        const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
        if (z.length < raw.length) { data = z; method = 8; }
      }
      const name = enc.encode(x.name), L = new DataView(new ArrayBuffer(30)), C = new DataView(new ArrayBuffer(46));
      L.setUint32(0, 0x04034b50, true); L.setUint16(4, 20, true); L.setUint16(6, 0x800, true); L.setUint16(8, method, true); L.setUint16(10, tm, true); L.setUint16(12, dt, true);
      L.setUint32(14, crc >>> 0, true); L.setUint32(18, data.length, true); L.setUint32(22, raw.length, true); L.setUint16(26, name.length, true);
      C.setUint32(0, 0x02014b50, true); C.setUint16(4, 20, true); C.setUint16(6, 20, true); C.setUint16(8, 0x800, true); C.setUint16(10, method, true); C.setUint16(12, tm, true); C.setUint16(14, dt, true);
      C.setUint32(16, crc >>> 0, true); C.setUint32(20, data.length, true); C.setUint32(24, raw.length, true); C.setUint16(28, name.length, true); C.setUint32(42, off, true);
      parts.push(new Uint8Array(L.buffer), name, data); central.push(new Uint8Array(C.buffer), name); off += 30 + name.length + data.length;
    }
    const cs = central.reduce((a, c) => a + c.length, 0), E = new DataView(new ArrayBuffer(22));
    E.setUint32(0, 0x06054b50, true); E.setUint16(8, files.length, true); E.setUint16(10, files.length, true); E.setUint32(12, cs, true); E.setUint32(16, off, true);
    const all = [...parts, ...central, new Uint8Array(E.buffer)], total = all.reduce((a, c) => a + c.length, 0), u8 = new Uint8Array(total); let q = 0;
    for (const c of all) { u8.set(c, q); q += c.length; }
    return u8;
  }

  /* ---------- example hand, stored the way a phone app exports: metres, Y up, resting on a table ---------- */
  function demoScan() {
    const pos = [], idx = [], ell = (a, b, th) => 1 / Math.sqrt((Math.cos(th) / b) ** 2 + (Math.sin(th) / a) ** 2);
    const armR = (th, z) => { /* x volar (thickness b), y across (width a) */
      const f = smooth(-250, 0, z), a = lerp(40, 29.5, f), b = lerp(33, 19, f), hp = smooth(4, 34, z), ap = 43, bp = 15.5 + 3 * Math.exp(-(((th - 1.2) / 0.7) ** 2));
      let r = lerp(ell(a, b, th), ell(ap, bp, th), hp); r += 4 * Math.exp(-((wrap(th - PI) / 0.5) ** 2)) * smooth(-200, -40, z) * (1 - hp);
      return r * (z > 92 ? 1 - smooth(92, 104, z) * 0.35 : 1);
    };
    const grid = (nu, nv, f) => { const b = pos.length / 3; for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) pos.push(...f(i / nu, j / nv)); for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = b + j * (nu + 1) + i, c = a + nu + 1; idx.push(a, a + 1, c, a + 1, c + 1, c); } };
    grid(180, 400, (u, v) => { const th = u * TAU - PI, z = lerp(-265, 104, v), r = armR(th, z); return [r * Math.cos(th), r * Math.sin(th), z]; });
    const capsule = (A, B, r) => { const ax = norm(sub(B, A)), [p, q] = basisFor(ax), L = Math.hypot(...sub(B, A));
      grid(32, 40, (u, v) => { const th = u * TAU, s = lerp(-r, L + r, v), rr = s < 0 ? Math.sqrt(Math.max(0, r * r - s * s)) : s > L ? Math.sqrt(Math.max(0, r * r - (s - L) ** 2)) : r;
        return [0, 1, 2].map(k => A[k] + ax[k] * clamp(s, -r, L + r) + rr * (Math.cos(th) * p[k] + Math.sin(th) * q[k])); }); };
    capsule([6, 26, 14], [26, 52, 70], 11.5);
    for (let f = 0; f < 4; f++) capsule([0, lerp(-30, 28, f / 3), 100], [2, lerp(-32, 31, f / 3), 172 - Math.abs(f - 1.4) * 14], 8.6);
    /* lay it palm-down on a table: arm frame (x volar, y, z) to world (metres, Y up) */
    const out = [];
    for (let i = 0; i < pos.length; i += 3) { const x = pos[i], y = pos[i + 1], z = pos[i + 2]; out.push((z * 0.94 + y * 0.34) / 1000, (-x + 40) / 1000, (z * 0.34 - y * 0.94) / 1000); }
    const b = out.length / 3, n = 70; for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) out.push(lerp(-0.32, 0.26, i / n), 0.0055, lerp(-0.25, 0.25, j / n));
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = b + j * (n + 1) + i, c = a + n + 1; idx.push(a, c, a + 1, a + 1, c, c + 1); }
    return { pos: new Float32Array(out), idx: new Uint32Array(idx) };
  }

  function toSTL(m, title) {
    const n = m.idx.length / 3, b = new ArrayBuffer(84 + n * 50), dv = new DataView(b), t = new TextEncoder().encode(title.slice(0, 79)); new Uint8Array(b).set(t, 0); dv.setUint32(80, n, true); let o = 84;
    for (let i = 0; i < m.idx.length; i += 3, o += 50) {
      const A = m.idx[i] * 3, B = m.idx[i + 1] * 3, C = m.idx[i + 2] * 3, p = m.pos, nr = norm(cross([p[B] - p[A], p[B + 1] - p[A + 1], p[B + 2] - p[A + 2]], [p[C] - p[A], p[C + 1] - p[A + 1], p[C + 2] - p[A + 2]]));
      for (let c = 0; c < 3; c++) { dv.setFloat32(o + c * 4, nr[c], true); dv.setFloat32(o + 12 + c * 4, p[A + c], true); dv.setFloat32(o + 24 + c * 4, p[B + c], true); dv.setFloat32(o + 36 + c * 4, p[C + c], true); }
    }
    return new Uint8Array(b);
  }
  const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
  const crc32 = u => { let c = -1; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  function zip(files) {
    const enc = new TextEncoder(), chunks = [], central = []; let off = 0;
    const hdr = (sig, f, cen) => { const n = enc.encode(f.name), b = new DataView(new ArrayBuffer((cen ? 46 : 30) + n.length)); let p = 0; const w16 = v => { b.setUint16(p, v, true); p += 2; }, w32 = v => { b.setUint32(p, v >>> 0, true); p += 4; }; w32(sig); if (cen) w16(20); w16(20); w16(0x0800); w16(0); w16(0); w16(0x21); w32(f.crc); w32(f.size); w32(f.size); w16(n.length); w16(0); if (cen) { w16(0); w16(0); w16(0); w32(0); w32(f.off); } new Uint8Array(b.buffer).set(n, p); return new Uint8Array(b.buffer); };
    for (const x of files) { const data = typeof x.data === 'string' ? enc.encode(x.data) : x.data, f = { name: x.name, crc: crc32(data), size: data.length, off }, h = hdr(0x04034b50, f, false); chunks.push(h, data); off += h.length + data.length; central.push(hdr(0x02014b50, f, true)); }
    const cs = central.reduce((a, c) => a + c.length, 0), e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cs, true); e.setUint32(16, off, true);
    return new Blob([...chunks, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
  }

  const api = { RELIEF, develop, relieve, strainStats, warpMesh, finishSolid, MATERIALS, LOADS, DEFAULTS, tFloor, ridgeH, RIDGE, VENTS, PRINT, printMinutes, parseScan, demoScan, fitScan, scanInFrame, armSurface, radiusAt, centerAt, design, layout, strength, formedAt, buildMaps, rowAtV, vOfZRows, flatMesh, printMesh, templateSVG, contours, toSTL, zip, crc32, edt, bambuProject, zipDeflate, BAMBU };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ReformEngine = api;
})(typeof self !== 'undefined' ? self : this);
