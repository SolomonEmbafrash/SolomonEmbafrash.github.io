// XR_008: put the twin on the real room. The headset knows the floor (local-floor: y = 0 on the floor, y up), so only a
// turn about the vertical axis and a shift are unknown (plus a small height correction).
// A pair is one spot seen twice: `twin` = the spot picked on the scan, in the twin's own room frame (the `align` group's
// local frame, three.js axes), and `real` = the same spot touched with the controller, in the headset's frame.
// solveAlign() finds yaw, tx, ty, tz with  real ≈ Ry(yaw) · twin + t  (least squares; 2-D Kabsch in the floor plane).

export function solveAlign(pairs, maxDy = 0.3) {
  const n = pairs.length;
  if (!n) return null;
  let ctx = 0, ctz = 0, crx = 0, crz = 0, dy = 0;
  for (const p of pairs) { ctx += p.twin[0]; ctz += p.twin[2]; crx += p.real[0]; crz += p.real[2]; dy += p.real[1] - p.twin[1]; }
  ctx /= n; ctz /= n; crx /= n; crz /= n; dy /= n;
  let yaw = 0;
  if (n >= 2) {
    // three.js Ry(yaw): (x, z) -> (x cos + z sin, -x sin + z cos); maximise sum of b · Ry a
    let sc = 0, ss = 0;
    for (const p of pairs) {
      const ax = p.twin[0] - ctx, az = p.twin[2] - ctz, bx = p.real[0] - crx, bz = p.real[2] - crz;
      sc += ax * bx + az * bz; ss += bx * az - bz * ax;
    }
    yaw = Math.atan2(ss, sc);
  }
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const tx = crx - (ctx * c + ctz * s), tz = crz - (-ctx * s + ctz * c);
  const ty = Math.max(-maxDy, Math.min(maxDy, dy));
  const res = pairs.map(p => {
    const x = p.twin[0] * c + p.twin[2] * s + tx, y = p.twin[1] + ty, z = -p.twin[0] * s + p.twin[2] * c + tz;
    return Math.hypot(x - p.real[0], y - p.real[1], z - p.real[2]);
  });
  const rms = Math.sqrt(res.reduce((a, r) => a + r * r, 0) / n);
  // pairs close together give a shaky turn: report how far apart they are (m)
  let spread = 0;
  for (const p of pairs) spread = Math.max(spread, Math.hypot(p.twin[0] - ctx, p.twin[2] - ctz));
  return { yaw, tx, ty, tz, rms, res, n, spread };
}

// the same transform as a 4x4 (column-major, three.js order), for storing it next to an anchor
export function alignMatrix(a) {
  const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, a.tx, a.ty, a.tz, 1];
}
export function fromMatrix(m) {
  return { yaw: Math.atan2(m[8], m[0]), tx: m[12], ty: m[13], tz: m[14] };
}
