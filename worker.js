/* reFORM worker: holds the scan, fits it and designs the splint off the main thread so the page stays smooth.
   Also runs in the page itself (self.ReformHandle) when the app is opened straight from disk. */
(function () {
  const inWorker = typeof window === 'undefined' && typeof importScripts === 'function';
  if (inWorker) importScripts('engine.js' + (self.location.search || ''));
  const E = self.ReformEngine, PI = Math.PI, TAU = PI * 2;
  const st = { mesh: null, H: null, D: null, fit: {}, params: {}, name: '' };

  function fitSummary(H) {
    /* contour lines of the fitted surface every 10 mm, and the wrist line, in the arm frame */
    const lines = [], NT = 96;
    for (let z = Math.ceil(H.zMin / 10) * 10; z <= H.zMax; z += 10) {
      const c = E.centerAt(H, z), ring = new Float32Array(NT * 3);
      for (let j = 0; j < NT; j++) { const th = j / NT * TAU - PI, r = E.radiusAt(H, th, z, true) + 0.4; ring[j * 3] = c[0] + r * Math.cos(th); ring[j * 3 + 1] = c[1] + r * Math.sin(th); ring[j * 3 + 2] = z; }
      lines.push({ z, ring });
    }
    const th = H.thumb, c = E.centerAt(H, th.z), r = E.radiusAt(H, th.theta, th.z, true);
    return {
      wristCirc: H.wristCirc, scaled: H.scaled, warnings: H.warnings, zMin: H.zMin, zMax: H.zMax, side: H.side,
      thumb: { found: th.found, r: th.r, z: th.z, theta: th.theta, at: [c[0] + (r + 2) * Math.cos(th.theta), c[1] + (r + 2) * Math.sin(th.theta), th.z], n: [Math.cos(th.theta), Math.sin(th.theta), 0] },
      lines
    };
  }

  function designSummary(H, D) {
    const pv = D.preview, n = pv.pos.length / 3, maps = D.layout.maps, thA = maps.thA;
    /* each vertex of the flat part: where it sits once formed, and what the wrap animation needs */
    const formed = new Float32Array(n * 3), wrap = new Float32Array(n * 6), radius = new Float32Array(n), cache = new Map();
    let x0 = -1e9;
    for (let i = 0; i < n; i++) {
      const u = pv.pos[i * 3], v = pv.pos[i * 3 + 1], w = pv.pos[i * 3 + 2];
      const f = E.formedAt(H, maps, u, v, w); formed[i * 3] = f[0]; formed[i * 3 + 1] = f[1]; formed[i * 3 + 2] = f[2];
      const key = Math.round(v * 20); let a = cache.get(key);
      if (!a) { const A = E.formedAt(H, maps, 0, v, 0), { i: ri, t } = E.rowAtV(maps, v), r0 = maps.rows[ri], r1 = maps.rows[Math.min(maps.rows.length - 1, ri + 1)], C = r0.C + (r1.C - r0.C) * t; a = [A[0], A[1], A[2], C / TAU]; cache.set(key, a); }
      wrap[i * 6] = u; wrap[i * 6 + 1] = v; wrap[i * 6 + 2] = w; wrap[i * 6 + 3] = a[0]; wrap[i * 6 + 4] = a[1]; wrap[i * 6 + 5] = a[2];
      x0 = Math.max(x0, a[0] * Math.cos(thA) + a[1] * Math.sin(thA));
      radius[i] = a[3];
    }
    /* outline on the print bed, for the minimap */
    const c = Math.cos(D.fit.a * PI / 180), s = Math.sin(D.fit.a * PI / 180), segs = E.contours(D.layout);
    let path = ''; for (const [p, q] of segs) { const fm = D.layout.flatMap || ((u, v) => [u, v]), tr = ([u0, v0]) => { const [u, v] = fm(u0, v0), x = c * u - s * v - D.fit.x0; return [D.layout.rh ? D.fit.w - x : x, s * u + c * v - D.fit.y0]; }, a = tr(p), b = tr(q); path += `M${a[0].toFixed(1)} ${a[1].toFixed(1)}L${b[0].toFixed(1)} ${b[1].toFixed(1)}`; }
    /* the formed inner face sampled on a 2 mm grid of the flat part, with its outward normal: the wrap animation
       presses the sheet on from the centre line outward along these */
    let vLo = 1e9, vHi = -1e9; for (let i = 0; i < n; i++) { const v = pv.pos[i * 3 + 1]; if (v < vLo) vLo = v; if (v > vHi) vHi = v; }
    let umax = 0; for (let i = 0; i < n; i++) umax = Math.max(umax, Math.abs(pv.pos[i * 3]));
    const dg = 2, tu0 = -umax - 4, tv0 = vLo - 4, nu = Math.ceil((2 * umax + 8) / dg) + 1, nv = Math.ceil((vHi - vLo + 8) / dg) + 1;
    const tab = new Float32Array(nu * nv * 3), tabN = new Float32Array(nu * nv * 3);
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const u = tu0 + i * dg, v = tv0 + j * dg, f0 = E.formedAt(H, maps, u, v, 0), f1 = E.formedAt(H, maps, u, v, 1), k = (j * nu + i) * 3;
      for (let c = 0; c < 3; c++) { tab[k + c] = f0[c]; tabN[k + c] = f1[c] - f0[c]; }
    }
    const surf = { rad: Float32Array.from(H.rad), nr: H.nr, nt: H.nt, z0: H.z0, dz: H.dz, cx: Float32Array.from(H.cx), cy: Float32Array.from(H.cy), clear: D.P.gap + D.P.swelling + (D.layout.rh || 0) };
    const m = D.material;
    return {
      pass: D.pass, t: D.t, tMin: D.P.tMin, tMax: D.P.tMax, activity: D.P.activity, massG: D.massG, fitA: { a: D.fit.a, x0: D.fit.x0, y0: D.fit.y0 }, fos: D.check.fos, bend: D.check.bend, atZ: D.check.z, size: D.size, fits: D.fit.fits, bed: D.P.bed,
      openFrac: D.openFrac, vent: D.vent, ridges: D.layout.rh ? D.layout.ridges.length : 0, cuts: D.layout.cuts.length, cutsOpen: D.layout.cuts.filter(c => c.vee > 1).length, strainOver: D.layout.strain ? D.layout.strain.over : 0, ribScale: D.ribScale, warnings: D.warnings, seconds: D.seconds, slots: D.layout.slots.length, notch: D.layout.thumb.notch,
      material: { name: m.name, formC: m.formC, onSkin: m.onSkin, rho: m.rho }, volume: D.layout.area * D.t, printMin: D.printMin, print: { printer: D.print.printer, machine: D.print.machine, nozzle: D.print.nozzle, process: D.print.process, shells: D.print.shells, filament: D.print.filament }, printLimit: D.P.printLimit, forearm: D.P.forearm, forearmAsked: D.forearmAsked, palm: D.layout.palm, dorsal: D.layout.dorsal, handStrap: D.layout.slots.some(q => q.strap === 'hand'),
      mesh: { pos: pv.pos, idx: pv.idx, formed, wrap, radius, thA, x0, zLo: D.layout.zA, zHi: D.layout.zB, umax, table: { tab, tabN, u0: tu0, v0: tv0, nu, nv, d: dg }, surf }, path, thumbMode: D.layout.thumb.mode
    };
  }

  function readme(D) {
    const m = D.material, P = D.P, mid = Math.round((m.formC[0] + m.formC[1]) / 2);
    return `reFORM wrist splint (${st.H.side} hand)
${'='.repeat(34)}

Files
  splint.3mf            Bambu Studio project: the flat part with every print setting, ready to slice
  splint-flat.stl       the flat part on its own, for other slicers
  paper-template.svg    the same outline at 1:1, to cut from paper and check the fit first
  design.json           every setting used

The design
  Material        ${m.name}
  Thickness       ${D.t.toFixed(2)} mm
  Mass            ${D.massG.toFixed(0)} g${D.layout.rh ? `
  Air channels    ${D.layout.ridges.length} ridges ${D.layout.rh} mm tall on the side against your skin, ${D.P.ridgeGap || 18} mm apart` : ''}
  Print time      about ${Math.round(D.printMin)} min (${D.print.printer})
  Palm piece      ${D.layout.palm} mm past the wrist${P.palm == null ? (st.H.tips ? ' (45% of your hand length, short of the crease where the knuckles bend)' : ' (the scan does not reach the fingertips; check it ends before your knuckle crease)') : ''}
  Forearm piece   ${P.forearm} mm${P.forearm < D.forearmAsked ? ` (shortened from ${D.forearmAsked} mm to keep to the ${P.printLimit} minute limit)` : ''}
  Flat size       ${D.size.w.toFixed(0)} x ${D.size.h.toFixed(0)} mm
  Strength check  safety factor ${D.check.fos.toFixed(1)} at ${D.P.activity} use (wrist bending and strap slots), ${D.pass ? 'passes' : 'DOES NOT PASS'}
  Wrist           ${st.H.wristCirc.toFixed(0)} mm around${st.H.scaled ? ' (from your tape measurement)' : ' (from the scan; enter a tape measurement to be sure of the scale)'}

1. Check the fit on paper
  Print paper-template.svg at 100% scale and measure the 100 mm line.
  Cut it out and wrap it around your forearm and hand${D.layout.thumb.mode === 'none' ? '' : ', thumb through the opening'}.
  The edges should leave a gap over the ${P.opening === 'dorsal' ? 'back of the hand and forearm' : 'little-finger side'} for the straps.

2. Print it flat
  Open splint.3mf in Bambu Studio. Every setting the print time assumes is already in it,
  so slice it and send it to the printer without changing anything:${D.material.filament || D.P.material === 'pla' ? '' : `\n  (It is set up for Bambu PLA Basic: choose your ${D.material.name.split(',')[0]} filament first.)`}
    Printer     ${D.print.printer}
    Filament    ${D.print.filament}
    Process     ${D.print.process}, with Top and Bottom shell layers at ${D.print.shells}
                (so the whole part prints solid, with no sparse infill)
    Supports    off
    Plate       Textured PEI. If yours is different, pick it in the plate menu: that only changes the bed temperature.
  Other Bambu printers: choose yours when Bambu Studio asks, and keep the process settings.
  Other printers: use splint-flat.stl with 0.28 mm layers, 2 walls, ${D.print.shells} top and ${D.print.shells} bottom layers, no supports.
  Bambu Studio's estimate leaves out the printer's warm-up and bed levelling, a few minutes more.
  Print it in the colour you like: it will be the outside of the splint.${D.layout.rh ? `
  The file is laid out with the ridges facing up, so it needs no supports. Don't flip it.` : ''}

3. Form it
  You need a helper, a thermometer, tongs, a towel, and a thin cotton sleeve or sock for your arm.
  - Heat water in a wide pan to ${m.formC[0]}-${m.formC[1]} °C (aim for ${mid} °C).${m.onSkin ? '' : `
  - ${m.name} needs water too hot for skin. Form it over a thick towel layer or a cast of your arm, never on bare skin.`}
  - Put on the cotton sleeve.
  - Lower the part into the water for 30-60 seconds, until it bends easily.
  - Lift it out with tongs, let it drip, and check it is only warm, not hot, against the inside of your forearm.
  - Lay it on the towel, ${D.layout.rh ? 'ridges up' : 'smooth side up'}. Rest your forearm and palm on it${D.layout.thumb.mode === 'none' ? ',' : D.layout.thumb.mode === 'hole' ? ' with the thumb through the hole,' : ' with the thumb in the cutout,'}
    in the same pose as the scan.
  - Your helper wraps the sides up around your arm and holds them gently for 60-90 seconds while it cools.${D.layout.cuts.length ? `
  - The flat shape is worked out so the plastic only bends as it wraps, without stretching. The ${D.layout.cuts.length} short
    cut${D.layout.cuts.length > 1 ? 's' : ''} in from the edges are relief cuts: let each one close up or open into a V as the side wraps,
    don't pull them shut or force them apart.` : ''}
  - If it goes wrong, reheat it and try again.

4. Finish
  Thread 25 mm hook-and-loop straps through the slots.${D.layout.slots.some(q => q.strap === 'hand') ? `
  The strap nearest your fingers goes across the back of your hand, from the little-finger side
  to between your thumb and index finger. It holds your hand down on the palm piece, so don't leave it off.` : ''}
  Do the straps up firmly but not tight: you should fit a finger under each one.
  Smooth any sharp edges with fine sandpaper.

Safety
  This is a self-made splint, not a medical device. If you are injured, ask your doctor or hand therapist
  before wearing it. Take it off at once if your fingers tingle, go numb, change colour or swell more.
  Check your skin for red marks after the first 20 minutes, and don't sleep in it unless you've been told to.
`;
  }

  function handle(msg, post) {
    const { id, type } = msg;
    try {
      if (type === 'load' || type === 'demo') {
        st.mesh = type === 'demo' ? E.demoScan() : E.parseScan(msg.name, msg.buf); st.name = type === 'demo' ? 'Example hand' : msg.name;
        st.fit = msg.fit || {}; st.params = msg.params || {};
        st.H = E.fitScan(st.mesh, st.fit);
        const sc = E.scanInFrame(st.mesh, st.H), idx = sc.idx || E.armSurface(st.H).idx, pos = sc.idx ? sc.pos : E.armSurface(st.H).pos;
        post({ id, type: 'scan', name: st.name, verts: st.mesh.pos.length / 3, pos, idx });
        post({ id, type: 'fit', fit: fitSummary(st.H) });
        st.D = E.design(st.H, st.params); post({ id, type: 'design', design: designSummary(st.H, st.D) });
      } else if (type === 'fit') {
        if (!st.mesh) return; st.fit = msg.fit; st.params = msg.params;
        st.H = E.fitScan(st.mesh, st.fit);
        const sc = E.scanInFrame(st.mesh, st.H);
        post({ id, type: 'scan', name: st.name, verts: st.mesh.pos.length / 3, pos: sc.idx ? sc.pos : E.armSurface(st.H).pos, idx: sc.idx || E.armSurface(st.H).idx, refit: true });
        post({ id, type: 'fit', fit: fitSummary(st.H) });
        st.D = E.design(st.H, st.params); post({ id, type: 'design', design: designSummary(st.H, st.D) });
      } else if (type === 'design') {
        if (!st.H) return; st.params = msg.params;
        st.D = E.design(st.H, st.params); post({ id, type: 'design', design: designSummary(st.H, st.D) });
      } else if (type === 'export') {
        const D = st.D, stl = E.toSTL(E.printMesh(D), 'reFORM wrist splint, flat'), svg = E.templateSVG(D, `reFORM ${st.H.side} wrist splint`);
        const json = JSON.stringify({ app: 'reFORM', fit: st.fit, params: D.P, result: { thickness: D.t, massG: +D.massG.toFixed(1), fos: +D.check.fos.toFixed(2), wristCirc: +st.H.wristCirc.toFixed(1) } }, null, 2);
        (async () => { /* the Bambu Studio project carries every print setting; deflate keeps the files small */
          try {
            const tmf = await E.zipDeflate(E.bambuProject(D, `reFORM ${st.H.side} wrist splint`));
            const zip = new Blob([await E.zipDeflate([{ name: 'splint.3mf', data: tmf, store: true }, { name: 'splint-flat.stl', data: stl }, { name: 'paper-template.svg', data: svg }, { name: 'README.txt', data: readme(D) }, { name: 'design.json', data: json }])], { type: 'application/zip' });
            post({ id, type: 'export', zip, stl, svg, tmf, side: st.H.side });
          } catch (e) { post({ id, type: 'error', message: e.message || String(e) }); }
        })();
      }
    } catch (e) { post({ id, type: 'error', message: e.message || String(e) }); }
  }

  if (inWorker) self.onmessage = e => handle(e.data, (m) => self.postMessage(m));
  else self.ReformHandle = handle;
})();
