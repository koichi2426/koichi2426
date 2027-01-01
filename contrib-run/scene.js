// Contribution graph -> first-person run over the year, with a live aerial strip.
// Everything is a pure function of time, so the clip renders deterministically.
import * as THREE from 'three';

const W = 960, H = 540, STRIP = 158;
const LAYER = 0.25; // one stair step
const GREENS = ['#9be9a8', '#40c463', '#30a14e', '#216e39']; // GitHub's four greens
const T = { dive: 1.5, run: 2.7, launch: 10.9, land: 12.7, end: 15.2 };

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

const cal = await (await fetch('dist/calendar.json')).json();
const stack = await (await fetch('dist/stack.json')).json();
const N = cal.weeks.length;
const counts = cal.weeks.flatMap(w => w.contributionDays.map(d => d.contributionCount));
const best = Math.max(1, ...counts);
// Square root keeps quiet days visible; very busy years are scaled to the same ceiling.
const unit = Math.min(0.32, 5.2 / Math.sqrt(best));
const cells = [];
const grid = Array.from({ length: N }, () => Array(7).fill(null));
cal.weeks.forEach((w, x) => w.contributionDays.forEach(d => {
  const n = d.contributionCount;
  const layers = n ? Math.max(1, Math.round(unit * Math.sqrt(n) / LAYER)) : 0;
  // Coloured by height, not GitHub's quartiles: one huge day would turn the rest of the year pale.
  const level = n ? Math.min(3, Math.floor(Math.sqrt(n / best) * 5.2)) : -1;
  const c = { x, z: d.weekday, n, h: layers * LAYER, layers, level };
  grid[x][d.weekday] = c; cells.push(c);
}));
const weekTotals = []; let acc = 0;
for (const w of cal.weeks) { acc += w.contributionDays.reduce((s, d) => s + d.contributionCount, 0); weekTotals.push(acc); }

// ---------- seasons (northern hemisphere), looked up by where you are in the year ----------
const WINTER = 0, SPRING = 1, SUMMER = 2, AUTUMN = 3;
const SEASON = [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 0]; // by month
const GROUND = ['#edf4f9', '#e6eff4', '#dbe6c4', '#f6d5de', '#cfe6a2', '#e9dfa6', '#f5dfa4', '#f5dfa4', '#ecd294', '#e5b673', '#dba063', '#e9f0f5'];
const SKY = { lo: ['#e6eef4', '#ffe3ec', '#cfeefb', '#ffdcae'], hi: ['#8db3d2', '#79bdf0', '#1f8ee6', '#5f9fd8'] };
const monthPos = cal.weeks.map(w => { const d = w.contributionDays[0].date; return +d.slice(5, 7) - 1 + (+d.slice(8, 10) - 1) / 31; });
const monthAt = x => monthPos[clamp(Math.round(x), 0, N - 1)];
const seasonAt = x => SEASON[Math.floor(monthAt(x))];
const colors = list => list.map(c => new THREE.Color(c));
const ground = colors(GROUND), skyLo = colors(SKY.lo), skyHi = colors(SKY.hi);
const groundAtX = x => { // blend into the next month over its last third
  const m = monthAt(x), i = Math.floor(m); return ground[i].clone().lerp(ground[(i + 1) % 12], smooth(0.6, 1, m - i) * 0.5);
};
const skyAt = (list, x) => { // average over a few weeks for a slow change of light
  const c = new THREE.Color(0, 0, 0); let w = 0;
  for (let d = -5; d <= 5; d++) { const k = Math.exp(-(d * d) / 8); c.add(list[seasonAt(x + d)].clone().multiplyScalar(k)); w += k; }
  return c.multiplyScalar(1 / w);
};

// ---------- route: one day per week, picked for the biggest ups and downs ----------
const height = (x, z) => grid[x]?.[z]?.h ?? 0;
function planRoute() {
  const score = [Array(7).fill(0).map((_, z) => -Math.abs(z - 3) * 0.1)], from = [];
  for (let x = 1; x < N; x++) {
    score[x] = []; from[x] = [];
    for (let z = 0; z < 7; z++) {
      let top = -1e9, arg = 0;
      for (let p = Math.max(0, z - 1); p <= Math.min(6, z + 1); p++) {
        const rise = Math.abs(height(x, z) - height(x - 1, p));
        const v = score[x - 1][p] + Math.min(rise, 2.2) * 1.6 - Math.max(0, rise - 2.2)
          + height(x, z) * 0.25 - Math.abs(z - p) * 0.25 - Math.abs(z - 3) * 0.06 - (grid[x][z] ? 0 : 50) + (grid[x][z]?.n === best ? 20 : 0);
        if (v > top) { top = v; arg = p; }
      }
      score[x][z] = top; from[x][z] = arg;
    }
  }
  const r = []; let z = score[N - 1].indexOf(Math.max(...score[N - 1]));
  for (let x = N - 1; x >= 0; x--) { r[x] = z; if (x) z = from[x][z]; }
  return r;
}
const route = planRoute();

// Sampled route. Ground is dilated before it is blurred, so the camera never enters a block.
const STEP = 0.05, S0 = -3, S1 = N - 1, M = Math.round((S1 - S0) / STEP) + 1;
const blur = (a, sigma) => {
  const r = Math.ceil(sigma * 2.5 / STEP), k = [];
  for (let i = -r; i <= r; i++) k.push(Math.exp(-0.5 * (i * STEP / sigma) ** 2));
  const sum = k.reduce((x, y) => x + y);
  return a.map((_, i) => k.reduce((s, w, j) => s + w * a[clamp(i + j - r, 0, a.length - 1)], 0) / sum);
};
const laneRaw = Array.from({ length: M }, (_, i) => {
  const s = clamp(S0 + i * STEP, 0, N - 1), a = Math.floor(s), b = Math.min(N - 1, a + 1);
  return lerp(route[a], route[b], smooth(0.2, 0.8, s - a));
});
const lane = blur(laneRaw, 0.45);
const groundAt = (s, z, r) => {
  let m = 0;
  for (const dx of [-r, 0, r]) for (const dz of [-0.28, 0, 0.28]) m = Math.max(m, height(Math.round(s + dx), Math.round(z + dz)));
  return m;
};
const eyeLine = blur(lane.map((z, i) => groundAt(S0 + i * STEP, z, 0.4)), 0.17);
const gaze = blur(eyeLine, 0.9);
const at = (a, s) => { const f = clamp((s - S0) / STEP, 0, M - 1.001), i = Math.floor(f); return lerp(a[i], a[i + 1], f - i); };

// ---------- scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
renderer.setSize(W, H, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.autoClear = false;
const scene = new THREE.Scene();
const HORIZON = new THREE.Color('#cfeefb');
scene.fog = new THREE.Fog(HORIZON, 75, 330);

const world = new THREE.Group(); // grid units, centred
world.position.set(-(N - 1) / 2, 0, -3);
scene.add(world);

scene.add(new THREE.HemisphereLight('#dff4ff', '#8fb37a', 1.9));
const sun = new THREE.DirectionalLight('#fff0cf', 2.9);
sun.position.set(-22, 30, 20);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 2048);
Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 17, bottom: -17, near: 1, far: 90 });
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.03;
scene.add(sun);

const lambert = (color, extra = {}) => new THREE.MeshLambertMaterial({ color, ...extra });
const mesh = (geo, mat, x = 0, y = 0, z = 0, parent = world) => {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; parent.add(m); return m;
};

// sky dome
const sky = new THREE.Mesh(new THREE.SphereGeometry(400, 32, 24), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { lo: { value: HORIZON }, hi: { value: new THREE.Color('#3aa0e8') } },
  vertexShader: 'varying vec3 p;void main(){p=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: 'varying vec3 p;uniform vec3 lo,hi;void main(){gl_FragColor=vec4(mix(lo,hi,pow(clamp(p.y*1.5,0.,1.),.7)),1.);\n#include <colorspace_fragment>\n}',
}));
scene.add(sky);

// sea, shallows, beach
const sea = mesh(new THREE.PlaneGeometry(900, 900).rotateX(-Math.PI / 2), lambert('#1f9bd1'), 0, -0.9, 0, scene); sea.castShadow = false;
const slab = (w, d, r, h) => {
  const s = new THREE.Shape(), a = w / 2, b = d / 2;
  s.moveTo(-a + r, -b); s.lineTo(a - r, -b); s.quadraticCurveTo(a, -b, a, -b + r); s.lineTo(a, b - r); s.quadraticCurveTo(a, b, a - r, b);
  s.lineTo(-a + r, b); s.quadraticCurveTo(-a, b, -a, b - r); s.lineTo(-a, -b + r); s.quadraticCurveTo(-a, -b, -a + r, -b);
  return new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: false }).rotateX(-Math.PI / 2);
};
const cx = (N - 1) / 2;
mesh(slab(N + 11, 18, 7, 0.05), lambert('#55c4e0'), cx, -0.9, 3).castShadow = false;
mesh(slab(N + 8, 14.5, 5.5, 0.05), lambert('#a5e6ea'), cx, -0.86, 3).castShadow = false;
const islandGeo = slab(N + 5.5, 11.5, 4, 0.72), islandW = N + 5.5;
{ // ground colour runs along the year
  const c = document.createElement('canvas'); c.width = 512; c.height = 1; const g = c.getContext('2d');
  for (let i = 0; i < 512; i++) { g.fillStyle = `#${groundAtX(i / 511 * islandW - islandW / 2 + cx).getHexString()}`; g.fillRect(i, 0, 1, 1); }
  const p = islandGeo.attributes.position, uv = islandGeo.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / islandW + 0.5, 0.5);
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace;
  mesh(islandGeo, lambert('#fff', { map }), cx, -0.84, 3);
}

// blocks: one slab per stair step
const dummy = new THREE.Object3D(), col = new THREE.Color();
const nLayers = cells.reduce((s, c) => s + Math.max(1, c.layers), 0);
const blocks = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), lambert('#fff'), nLayers);
blocks.castShadow = blocks.receiveShadow = true; blocks.frustumCulled = false;
let k = 0;
for (const c of cells) {
  for (let i = 0; i < Math.max(1, c.layers); i++) {
    const top = i === c.layers - 1 || !c.layers, w = top ? 0.94 : i % 2 ? 0.86 : 0.9;
    const th = c.layers ? LAYER : 0.12;
    dummy.position.set(c.x, c.layers ? (i + 0.5) * LAYER : -0.06, c.z);
    dummy.scale.set(w, th, w); dummy.rotation.set(0, 0, 0); dummy.updateMatrix();
    blocks.setMatrixAt(k, dummy.matrix);
    c.n ? col.set(GREENS[c.level]) : col.copy(groundAtX(c.x)).multiplyScalar(0.95);
    if (!top) col.multiplyScalar(i % 2 ? 0.74 : 0.9);
    blocks.setColorAt(k++, col);
  }
}
world.add(blocks);

// grass: denser on busier days
const DENS = c => (c.n ? 7 + c.level * 4 : 0);
const BLADE = colors(['#ffffff', '#ffd0e0', '#e9ffb0', '#ffb347']);
const blades = new THREE.InstancedMesh(new THREE.ConeGeometry(0.035, 1, 3).translate(0, 0.5, 0), lambert('#fff'), cells.reduce((s, c) => s + DENS(c), 0));
blades.receiveShadow = true; blades.frustumCulled = false;
k = 0;
for (const c of cells) for (let i = 0; i < DENS(c); i++) {
  dummy.position.set(c.x + (rnd() - 0.5) * 0.84, c.h, c.z + (rnd() - 0.5) * 0.84);
  dummy.rotation.set((rnd() - 0.5) * 0.7, rnd() * 6, (rnd() - 0.5) * 0.7);
  dummy.scale.set(1, 0.1 + rnd() * 0.16, 1); dummy.updateMatrix();
  blades.setMatrixAt(k, dummy.matrix);
  blades.setColorAt(k++, col.set(GREENS[c.level]).lerp(BLADE[seasonAt(c.x)], 0.12 + rnd() * 0.4));
}
world.add(blades);

// ---------- seasonal scenery ----------
const litter = []; // snow caps, petals, flowers and fallen leaves lying on the blocks
const FALL = { [SPRING]: ['#ffb7cf', '#ff9dbd', '#fff'], [SUMMER]: ['#ffd93b', '#fff', '#ff8f6b'], [AUTUMN]: ['#e8502e', '#f59a23', '#ffcf3f', '#b5361f'] };
for (const c of cells) {
  const q = seasonAt(c.x);
  if (q === WINTER) { if (c.n) litter.push([c.x + (rnd() - 0.5) * 0.12, c.h + 0.035, c.z + (rnd() - 0.5) * 0.12, 0.62 + rnd() * 0.2, 0.07, 0.62 + rnd() * 0.2, (rnd() - 0.5) * 0.3, '#ffffff']); continue; }
  for (let i = 0; i < (q === SUMMER ? 1 : q === AUTUMN ? 9 : 5); i++) {
    const w = (q === AUTUMN ? 0.1 : 0.07) + rnd() * 0.06; litter.push([c.x + (rnd() - 0.5) * 0.85, c.h + (q === SUMMER ? 0.16 : 0.015), c.z + (rnd() - 0.5) * 0.85, w, q === SUMMER ? w : 0.02, w, rnd() * 3, FALL[q][Math.floor(rnd() * FALL[q].length)]]);
  }
}
const bits = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), lambert('#fff'), litter.length);
bits.receiveShadow = true; bits.frustumCulled = false;
litter.forEach(([x, y, z, a, b, c, ry, color], i) => {
  dummy.position.set(x, y, z); dummy.scale.set(a, b, c); dummy.rotation.set(0, ry, 0); dummy.updateMatrix(); bits.setMatrixAt(i, dummy.matrix); bits.setColorAt(i, col.set(color));
});
world.add(bits);

const ball = new THREE.IcosahedronGeometry(1, 1), BARK = lambert('#7a5238'), SNOW = lambert('#ffffff'), pick = a => a[Math.floor(rnd() * a.length)];
const mats = list => list.map(c => lambert(c, { flatShading: true }));
const SAKURA = mats(['#ffb3cc', '#ff9fc0', '#ffc9da']), MAPLE = mats(['#e14b2b', '#f28a1e', '#f7bd33', '#c43a22']), PINE = lambert('#2f6b4f', { flatShading: true }), PALM = lambert('#2fa257', { flatShading: true, side: THREE.DoubleSide });
function tree(q, size) {
  const g = new THREE.Group();
  if (q === WINTER) {
    mesh(new THREE.CylinderGeometry(0.1, 0.13, 0.5, 6), BARK, 0, 0.25, 0, g);
    for (let i = 0; i < 3; i++) {
      mesh(new THREE.ConeGeometry(0.78 - i * 0.18, 0.95, 7), PINE, 0, 0.8 + i * 0.52, 0, g);
      mesh(new THREE.ConeGeometry(0.52 - i * 0.12, 0.64, 7), SNOW, 0, 0.99 + i * 0.52, 0, g);
    }
  } else if (q === SUMMER) {
    for (let i = 0; i < 4; i++) { const t = mesh(new THREE.CylinderGeometry(0.085, 0.11, 0.62, 6), BARK, i * i * 0.045, 0.28 + i * 0.55, 0, g); t.rotation.z = -i * 0.09; }
    for (let i = 0; i < 7; i++) {
      const arm = new THREE.Group(); arm.position.set(0.45, 2.28, 0); arm.rotation.y = i / 7 * Math.PI * 2; g.add(arm);
      const a = mesh(new THREE.ConeGeometry(0.2, 0.75, 4).scale(1, 1, 0.25).rotateZ(-1.35), PALM, 0.36, 0.05, 0, arm); a.rotation.x = Math.PI / 2 * 0;
      mesh(new THREE.ConeGeometry(0.17, 0.75, 4).scale(1, 1, 0.25).rotateZ(-2.2), PALM, 0.92, -0.16, 0, arm);
    }
  } else {
    const m = q === SPRING ? SAKURA : MAPLE;
    mesh(new THREE.CylinderGeometry(0.08, 0.15, 1.2, 6), BARK, 0, 0.6, 0, g);
    for (const [x, y, z, k] of [[0, 1.75, 0, 0.72], [0.52, 1.45, 0.1, 0.5], [-0.5, 1.5, -0.1, 0.54], [0.05, 1.4, 0.5, 0.46], [0, 1.45, -0.48, 0.46]]) {
      const b = mesh(ball, pick(m), x, y, z, g); b.scale.setScalar(k); b.rotation.set(rnd() * 3, rnd() * 3, 0);
    }
  }
  g.scale.setScalar(size); g.rotation.y = rnd() * 6; return g;
}
function prop(q) {
  const g = new THREE.Group();
  if (q === WINTER) { // snowman
    for (const [y, k] of [[0.3, 0.36], [0.78, 0.26], [1.14, 0.19]]) mesh(new THREE.SphereGeometry(k, 14, 10), SNOW, 0, y, 0, g);
    mesh(new THREE.ConeGeometry(0.045, 0.24, 6).rotateZ(Math.PI / 2), lambert('#ff8a2b'), -0.27, 1.14, 0, g);
    mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.07, 12), lambert('#e23d3d'), 0, 0.98, 0, g);
    mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.22, 12), lambert('#2b3440'), 0, 1.4, 0, g);
  } else if (q === SPRING) { // tulips
    for (let i = 0; i < 9; i++) { const x = (i % 3 - 1) * 0.28, z = (Math.floor(i / 3) - 1) * 0.28; mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.4, 4), PALM, x, 0.2, z, g); mesh(ball, lambert(['#ff5d7d', '#ffd23f', '#ffffff'][i % 3]), x, 0.46, z, g).scale.set(0.09, 0.13, 0.09); }
  } else if (q === SUMMER) { // parasol and ball
    mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.3, 6), SNOW, 0, 0.65, 0, g);
    const geo = new THREE.ConeGeometry(0.85, 0.38, 12, 1, true).toNonIndexed(), rgb = [];
    for (let v = 0; v < geo.attributes.position.count; v++) rgb.push(...new THREE.Color(Math.floor(v / 6) % 2 ? '#ffffff' : '#ff5a5a').toArray());
    geo.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3)); geo.computeVertexNormals();
    mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), 0, 1.35, 0, g);
    mesh(new THREE.SphereGeometry(0.19, 12, 8), lambert('#3f8cff'), 0.75, 0.19, 0.2, g);
  } else { // pumpkins
    for (const [x, z, k] of [[0, 0, 0.32], [0.5, 0.15, 0.22], [-0.35, 0.3, 0.18]]) { mesh(new THREE.SphereGeometry(k, 8, 6), lambert('#f0801e', { flatShading: true }), x, k * 0.72, z, g).scale.y = 0.78; mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.14, 5), PALM, x, k * 1.55, z, g); }
  }
  return g;
}
const near = (x, rows) => { let m = 0, n = 0; for (let d = -1; d <= 1; d++) for (const z of rows) { m += height(Math.round(x) + d, z); n++; } return m / n; };
for (let x = -0.5, i = 0; x < N; x += 2.15, i++) { // trees grow with the blocks beside them, so they stay in view
  const t = tree(seasonAt(x), 0.95 + rnd() * 0.3 + near(x, [0, 1, 2]) * 0.3); t.position.set(x + (rnd() - 0.5) * 0.6, -0.12, -1.75 - rnd() * 0.3); world.add(t);
  const front = i % 2 ? prop(seasonAt(x)) : tree(seasonAt(x), 0.8 + rnd() * 0.2 + near(x, [4, 5, 6]) * 0.3); front.position.set(x, -0.12, 7.6 + rnd() * 0.35); world.add(front);
  if (i % 2 === 0) front.traverse(o => o.layers.set(3)); // these would cover the calendar in the aerial strip
}

// falling snow, petals and leaves; a whole number of falls per loop keeps the seam invisible
const AIR = 7.5, flakes = [];
while (flakes.length < 1500) {
  const x = -4 + rnd() * (N + 6), q = seasonAt(x); if (q === SUMMER) continue;
  flakes.push({ x, z: -4 + rnd() * 14, y: rnd(), n: 2 + Math.floor(rnd() * 2), p: rnd() * 6.28, size: q === WINTER ? 0.045 + rnd() * 0.035 : 0.06 + rnd() * 0.05, q, c: q === WINTER ? '#ffffff' : pick(FALL[q]) });
}
const air = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), flakes.length);
air.frustumCulled = false; air.layers.set(3); flakes.forEach((f, i) => air.setColorAt(i, col.set(f.c))); world.add(air);
function weather(t) {
  const w = 2 * Math.PI * t / T.end;
  flakes.forEach((f, i) => {
    dummy.position.set(f.x + Math.sin(w * 4 + f.p) * 0.35, (1 - (f.y + f.n * t / T.end) % 1) * AIR, f.z + Math.cos(w * 3 + f.p) * 0.35);
    dummy.rotation.set(w * 5 + f.p, w * 4, f.p); dummy.scale.set(f.size, f.q === WINTER ? f.size : 0.012, f.size); dummy.updateMatrix(); air.setMatrixAt(i, dummy.matrix);
  });
  air.instanceMatrix.needsUpdate = true;
}
const SKY_LO = HORIZON.clone(), SKY_HI = new THREE.Color('#3aa0e8');
function light(t, s) { // the sky follows the season while running, and is neutral from the air
  const k = smooth(T.run - 0.5, T.run, t) * (1 - smooth(T.launch, T.launch + 0.7, t));
  sky.material.uniforms.lo.value.copy(SKY_LO).lerp(skyAt(skyLo, s), k); sky.material.uniforms.hi.value.copy(SKY_HI).lerp(skyAt(skyHi, s), k);
  scene.fog.color.copy(sky.material.uniforms.lo.value);
}

// flag on the best day
const peak = cells.reduce((a, b) => (b.n > a.n ? b : a));
const flag = new THREE.Group(); flag.position.set(peak.x + 0.3, peak.h, peak.z + (at(lane, peak.x + 0.3) > peak.z ? -0.43 : 0.43)); // beside the route
world.add(flag);
mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.9, 6), lambert('#fff'), 0, 0.95, 0, flag);
const cloth = mesh(new THREE.PlaneGeometry(0.95, 0.55, 8, 1).translate(0.475, 0, 0), lambert('#ff5a3c', { side: THREE.DoubleSide }), 0.03, 1.6, 0, flag);

// clouds, kept off the line of sight to the field
const puff = new THREE.IcosahedronGeometry(1, 2), white = lambert('#ffffff', { emissive: '#9fc4d8', emissiveIntensity: 0.35 });
const clouds = new THREE.Group(); scene.add(clouds);
for (let i = 0; i < 22; i++) {
  const g = new THREE.Group(), a = (i / 22) * Math.PI * 2 + rnd() * 0.2, r = 75 + rnd() * 60;
  g.position.set(Math.cos(a) * r, 9 + rnd() * 17, Math.sin(a) * r);
  const size = 2.5 + rnd() * 3;
  for (let j = 0; j < 5; j++) {
    const q = 1 - Math.abs(j - 2) * 0.27, m = mesh(puff, white, (j - 2) * size * 0.85, q * size * 0.3, (rnd() - 0.5) * size, g);
    m.scale.set(size * q, size * q * 0.75, size * q); m.castShadow = m.receiveShadow = false;
  }
  g.rotation.y = -a + Math.PI / 2; clouds.add(g);
}

// ---------- languages are balloons, technologies are gates (layer 3: hidden from the aerial strip) ----------
await document.fonts.load('800 40px "M PLUS Rounded 1c"');
const FONT = '"M PLUS Rounded 1c", sans-serif';
function textTexture(lines, { w, h, bg, fg, radius = 0 }) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.fillStyle = bg; g.beginPath(); g.roundRect(0, 0, w, h, radius); g.fill();
  g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const { text, size, y } of lines) {
    let px = size; do g.font = `800 ${px}px ${FONT}`; while (g.measureText(text).width > w * 0.88 && --px > 10);
    g.fillText(text, w / 2, y * h);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
const pct = x => (x >= 0.1 ? Math.round(x * 100) : (x * 100).toFixed(1)) + '%';
const mainOnly = o => o.traverse(x => { x.layers.set(3); x.castShadow = x.receiveShadow = false; });

const languages = stack.languages.slice(0, 8);
const balloons = languages.map((l, i) => {
  const g = new THREE.Group(), r = 0.95 + Math.sqrt(l.share) * 1.9, side = i % 2 ? 1 : -1;
  const c = new THREE.Color(l.color), stripe = c.clone().lerp(new THREE.Color('#fff'), 0.45);
  const profile = []; for (let a = 0; a <= 16; a++) { const v = a / 16 * Math.PI; profile.push(new THREE.Vector2(Math.sin(v) * r * (v > 1.9 ? 1 - (v - 1.9) * 0.28 : 1) + (a === 16 ? r * 0.2 : 0), Math.cos(v) * r * (v > 1.57 ? 1.3 : 1))); }
  const geo = new THREE.LatheGeometry(profile.reverse(), 24).toNonIndexed(), n = geo.attributes.position.count, rgb = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) (Math.floor(Math.floor(v / (16 * 6)) / 3) % 2 ? stripe : c).toArray(rgb, v * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
  mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, emissive: c, emissiveIntensity: 0.18 }), 0, 0, 0, g);
  mesh(new THREE.BoxGeometry(0.5, 0.36, 0.5), lambert('#a8703a'), 0, -r * 1.3 - 0.75, 0, g);
  for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.7, 3), lambert('#6b4a2a'), x * 0.2, -r * 1.3 - 0.3, z * 0.2, g);
  const sign = new THREE.Sprite(new THREE.SpriteMaterial({ map: textTexture([{ text: l.name, size: 76, y: 0.36 }, { text: pct(l.share), size: 46, y: 0.77 }], { w: 384, h: 168, bg: '#fff', fg: '#0c3a54', radius: 34 }), fog: false }));
  const sw = 1.9 + r * 0.55; sign.scale.set(sw, sw * 168 / 384, 1); sign.position.set(0, 0, 0); sign.renderOrder = 2; sign.material.depthTest = true;
  g.userData = { sign, r, x: lerp(7, N + 3, languages.length > 1 ? i / (languages.length - 1) : 0), z: 3 + side * (7.2 + r), y: 3.9 + r * 0.8 + (i % 3) * 0.6, i };
  g.add(sign); mainOnly(g); world.add(g); return g;
});

const tech = stack.tech.slice(0, 9);
const GATE = ['#ff5a3c', '#1f6fd1', '#ffb020'];
tech.forEach((t, i) => {
  const s = lerp(4.5, N - 5.5, tech.length > 1 ? i / (tech.length - 1) : 0), g = new THREE.Group();
  const y = at(eyeLine, s), z = at(lane, s), color = GATE[i % 3], W2 = 1.75, top = 2.3;
  g.position.set(s, y, z); g.rotation.y = -Math.atan2(at(lane, s + 0.5) - at(lane, s - 1.5), 2);
  for (const k of [-1, 1]) mesh(new THREE.CylinderGeometry(0.07, 0.07, top + 6, 8), lambert('#fff'), 0, (top - 6) / 2, k * W2, g);
  mesh(new THREE.BoxGeometry(0.12, 0.92, W2 * 2 + 0.3), lambert(color), 0.07, top, 0, g);
  const face = mesh(new THREE.PlaneGeometry(W2 * 2 + 0.3, 0.92), new THREE.MeshBasicMaterial({ map: textTexture([{ text: t.name, size: 118, y: 0.53 }], { w: 640, h: 155, bg: color, fg: i % 3 === 2 ? '#3a2500' : '#fff' }) }), 0, top, 0, g);
  face.rotation.y = -Math.PI / 2;
  mainOnly(g); world.add(g);
});

// the runner: a small shiba. Layer 1 = seen from the air, layer 2 = own paws in first person
const TAN = lambert('#e8953c'), CREAM = lambert('#fff3dc'), DARK = lambert('#3a2a20'), RED = lambert('#e23d3d');
const dog = new THREE.Group(); world.add(dog);
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
mesh(box(0.62, 0.32, 0.32), TAN, 0, 0.42, 0, dog);
mesh(box(0.5, 0.1, 0.28), CREAM, 0, 0.25, 0, dog);
mesh(box(0.08, 0.34, 0.34), RED, 0.3, 0.5, 0, dog);
mesh(box(0.32, 0.32, 0.36), TAN, 0.45, 0.68, 0, dog);
mesh(box(0.18, 0.15, 0.2), CREAM, 0.67, 0.61, 0, dog);
mesh(box(0.05, 0.06, 0.08), DARK, 0.77, 0.67, 0, dog);
for (const s of [-1, 1]) {
  mesh(new THREE.ConeGeometry(0.09, 0.18, 4), TAN, 0.4, 0.92, s * 0.12, dog);
  mesh(box(0.03, 0.06, 0.05), DARK, 0.615, 0.74, s * 0.1, dog);
}
mesh(new THREE.TorusGeometry(0.12, 0.06, 6, 10, 4.6), TAN, -0.36, 0.66, 0, dog);
const legs = [[0.22, 1], [0.22, -1], [-0.22, 1], [-0.22, -1]].map(([x, s]) => {
  const g = new THREE.Group(); g.position.set(x, 0.3, s * 0.11); dog.add(g);
  mesh(box(0.1, 0.3, 0.1), TAN, 0, -0.14, 0, g); mesh(box(0.13, 0.08, 0.12), CREAM, 0.015, -0.27, 0, g); return g;
});
dog.scale.setScalar(1.55);
dog.traverse(o => o.layers.set(1));

const paws = new THREE.Group(); scene.add(paws);
const paw = [-1, 1].map(s => {
  const g = new THREE.Group(); paws.add(g); g.userData.s = s;
  mesh(new THREE.CapsuleGeometry(0.055, 0.34, 4, 10).rotateX(Math.PI / 2), TAN, 0, 0, 0.16, g);
  const foot = mesh(new THREE.SphereGeometry(0.082, 14, 10), CREAM, 0, 0, -0.06, g); foot.scale.set(1, 0.8, 1.25);
  for (const t of [-1, 0, 1]) mesh(new THREE.SphereGeometry(0.03, 8, 6), CREAM, t * 0.045, 0.012, -0.145, g);
  return g;
});
paws.traverse(o => { o.layers.set(2); o.castShadow = o.receiveShadow = false; });
sun.layers.enableAll(); sun.shadow.camera.layers.enable(1);

// trail drawn behind the runner (aerial only)
const pts = []; for (let i = 0; i < M; i += 3) pts.push(new THREE.Vector3(S0 + i * STEP, eyeLine[i] + 0.16, lane[i]));
const TUBE = 620, trailGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), TUBE, 0.1, 6);
const trail = new THREE.Mesh(trailGeo, new THREE.MeshBasicMaterial({ color: '#ff5a3c', transparent: true }));
trail.layers.set(1); trail.frustumCulled = false; world.add(trail);
const trailLen = (() => { const l = [0]; for (let i = 1; i < pts.length; i++) l.push(l[i - 1] + pts[i].distanceTo(pts[i - 1])); return l; })();

// ---------- cameras ----------
const cam = new THREE.PerspectiveCamera(60, W / H, 0.05, 900);
const strip = new THREE.PerspectiveCamera(10, W / STRIP, 1, 900); strip.layers.enable(1);
{
  const el = 0.72, d = (N + 7) / 2 / Math.tan(THREE.MathUtils.degToRad(5)) / (W / STRIP);
  strip.position.set(0, Math.sin(el) * d, Math.cos(el) * d + 0.2); strip.lookAt(0, 1.85, 0);
}
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const look = (from, to) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(from, to, V(0, 1, 0)));
const hermite = (a, va, b, vb, t) => {
  const t2 = t * t, t3 = t2 * t;
  return a.clone().multiplyScalar(2 * t3 - 3 * t2 + 1).addScaledVector(va, t3 - 2 * t2 + t).addScaledVector(b, -2 * t3 + 3 * t2).addScaledVector(vb, t3 - t2);
};
const progress = t => { // eased start, then steadily faster
  const u = clamp((t - T.run) / (T.launch - T.run));
  return lerp(S0, S1, lerp(u, u * u, 0.12));
};
const stride = t => progress(t) * 2.1;
function aerial(t) {
  const u = t > T.launch ? t - T.end : t; // continuous across the loop point
  const a = -0.62 + u * 0.05, r = 60;
  const pos = V(Math.sin(a) * r, 31, Math.cos(a) * r);
  return { pos, quat: look(pos, V(-1.5, -0.5, 0)), fov: 34 };
}
function runner(t) {
  const s = progress(t), y = at(eyeLine, s), z = at(lane, s);
  const pos = V(s, y + 0.74 + Math.abs(Math.sin(stride(t) * Math.PI / 2)) * 0.07, z).add(world.position);
  const a = s + 3.2, tgt = V(a, lerp(at(gaze, a), y, 0.35) + 0.25, lerp(z, at(lane, a), 0.8)).add(world.position);
  const quat = look(pos, tgt);
  const turn = at(lane, s + 0.6) - at(lane, s - 0.6);
  quat.multiply(new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), -turn * 0.16));
  return { pos, quat, fov: 92 };
}
const tilt = a => new THREE.Quaternion().setFromAxisAngle(V(1, 0, 0), a);
const vel = (f, t, d = 0.02) => f(t + d).pos.sub(f(t - d).pos).divideScalar(2 * d);
function pose(t) {
  if (t < T.dive) return aerial(t);
  if (t < T.run) {
    const d = T.run - T.dive, u = (t - T.dive) / d, a = aerial(T.dive), b = runner(T.run);
    return { pos: hermite(a.pos, vel(aerial, T.dive).multiplyScalar(d), b.pos, V(14, -5, 0), u), quat: a.quat.clone().slerp(b.quat, smooth(0.05, 0.95, u)), fov: lerp(a.fov, b.fov, smooth(0.3, 1, u)) };
  }
  if (t < T.launch) return runner(t);
  if (t < T.land) {
    const d = T.land - T.launch, u = (t - T.launch) / d, a = runner(T.launch - 1e-3), b = aerial(T.land);
    return { pos: hermite(a.pos, V(-42, 58, 10), b.pos, vel(aerial, T.land + 0.03).multiplyScalar(d), u), quat: a.quat.clone().slerp(b.quat, smooth(0, 0.6, u)).multiply(tilt(-0.55 * smooth(0, 0.16, u) * (1 - smooth(0.2, 0.75, u)))), fov: lerp(a.fov, b.fov, smooth(0.1, 1, u)) };
  }
  return aerial(t);
}

// ---------- drawing ----------
const stripAmt = t => smooth(T.run - 0.55, T.run - 0.05, t) * (1 - smooth(T.launch, T.launch + 0.4, t));
function update(t) {
  const s = progress(t), running = t >= T.run && t < T.launch;
  const fade = 1 - smooth(T.land - 0.3, T.end - 0.1, t);
  const i = (s - S0) / STEP / 3, j = clamp(Math.floor(i), 0, trailLen.length - 2);
  const len = lerp(trailLen[j], trailLen[j + 1], clamp(i - j)) / trailLen.at(-1);
  trail.visible = t > T.run && fade > 0; trail.material.opacity = fade;
  trailGeo.setDrawRange(0, Math.floor(len * TUBE) * 36);
  const ph = stride(t) * Math.PI;
  dog.visible = true;
  dog.position.set(s, at(eyeLine, s) + Math.abs(Math.sin(ph / 2)) * 0.15, at(lane, s));
  dog.rotation.set(0, -Math.atan2(at(lane, s + 0.3) - at(lane, s - 0.3), 0.6), running ? Math.atan2(at(eyeLine, s + 0.4) - at(eyeLine, s - 0.4), 1.2) : 0, 'YXZ');
  legs.forEach((g, n) => { g.rotation.z = running ? Math.sin(ph + (n < 2 ? 0 : Math.PI) + (n % 2) * 0.5) * 0.9 : 0; });
  weather(t); light(t, s);
  for (const b of balloons) { // whole number of bobs per loop, so the seam stays invisible
    const { x, y, z, i, r, sign } = b.userData;
    b.position.set(x, y + Math.sin((t / T.end * 3 + i * 0.37) * 2 * Math.PI) * 0.22, z);
    sign.position.copy(cam.position).sub(world.position).sub(b.position).normalize().multiplyScalar(r * 1.38); // float in front of the envelope
  }
  const p = cloth.geometry.attributes.position, w = 2 * Math.PI / T.end;
  for (let n = 0; n < p.count; n++) p.setZ(n, Math.sin(p.getX(n) * 6 - t * w * 20) * 0.1 * p.getX(n));
  p.needsUpdate = true; cloth.geometry.computeVertexNormals();
  return { s, running, ph };
}
function draw(t, jx, jy) {
  const p = pose(t); cam.position.copy(p.pos);
  const st = update(t), sh = Math.round(STRIP * stripAmt(t)), mh = H - sh;
  cam.quaternion.copy(p.quat); cam.fov = p.fov; cam.aspect = W / mh;
  cam.setViewOffset(W, mh, jx, jy, W, mh);
  cam.layers.set(0); cam.layers.enable(3); if (!st.running && t > T.launch + 0.1) cam.layers.enable(1); // not while the trail is still in our face
  if (t < T.run) dog.visible = false;
  sky.position.copy(p.pos); clouds.visible = true;
  renderer.setScissorTest(true);
  renderer.setViewport(0, sh, W, mh); renderer.setScissor(0, sh, W, mh);
  renderer.clear(); renderer.render(scene, cam);
  if (st.running) { // paws ride on the camera and are never clipped by blocks
    const show = smooth(T.run, T.run + 0.25, t);
    paws.position.copy(p.pos); paws.quaternion.copy(p.quat);
    paw.forEach(g => {
      const a = st.ph + (g.userData.s > 0 ? 0 : 0.9), reach = Math.sin(a);
      g.position.set(g.userData.s * 0.2, -0.47 + Math.max(0, Math.cos(a)) * 0.15 - (1 - show) * 0.4, -0.5 - reach * 0.16);
      g.rotation.set(0.35 + reach * 0.25, -g.userData.s * 0.12, 0);
    });
    cam.layers.set(2); renderer.clearDepth(); const fog = scene.fog; scene.fog = null; renderer.render(scene, cam); scene.fog = fog;
  }
  if (sh > 2) {
    dog.visible = true; clouds.visible = false; sky.position.copy(strip.position);
    strip.setViewOffset(W, STRIP, jx, jy, W, STRIP);
    renderer.setViewport(0, sh - STRIP, W, STRIP); renderer.setScissor(0, 0, W, sh);
    const fog = scene.fog; scene.fog = null; renderer.clear(); renderer.render(scene, strip); scene.fog = fog;
  }
  return sh;
}

const out = document.getElementById('out'); out.width = W; out.height = H;
const g2 = out.getContext('2d');
const gl = renderer.getContext();
const buf = new Uint8Array(W * H * 4), sum = new Uint32Array(W * H * 4), img = new ImageData(W, H);
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function label(text, x, y, size, align) {
  g2.font = `800 ${size}px "M PLUS Rounded 1c", sans-serif`; g2.textAlign = align; g2.lineJoin = 'round';
  g2.strokeStyle = 'rgba(12,58,84,.85)'; g2.lineWidth = size * 0.2; g2.strokeText(text, x, y);
  g2.fillStyle = '#fff'; g2.fillText(text, x, y);
}
function legend() {
  const top = languages.slice(0, 6), w = 372, x = W - 28 - w, y = H - 138;
  label('languages', W - 28, y - 14, 19, 'right');
  g2.fillStyle = 'rgba(12,58,84,.85)'; g2.beginPath(); g2.roundRect(x - 3, y - 3, w + 6, 20, 10); g2.fill();
  g2.save(); g2.beginPath(); g2.roundRect(x, y, w, 14, 7); g2.clip();
  g2.fillStyle = '#dfe9ee'; g2.fillRect(x, y, w, 14);
  let a = x; for (const l of stack.languages) { g2.fillStyle = l.color; g2.fillRect(a, y, l.share * w + 0.5, 14); a += l.share * w; }
  g2.restore();
  label('built with', 28, 42, 19, 'left');
  g2.font = `800 18px ${FONT}`; let tx = 28, ty = 70;
  for (const { name } of stack.tech.slice(0, 18)) {
    const tw = g2.measureText(name).width;
    if (tx + tw > 590) { tx = 28; ty += 27; }
    if (ty > 124) break; // three rows, clear of the balloons
    label(name, tx, ty, 18, 'left'); tx += tw + 20;
  }
  top.forEach((l, i) => {
    const cx = x + (i % 2) * 194, cy = y + 46 + Math.floor(i / 2) * 29;
    g2.fillStyle = '#fff'; g2.beginPath(); g2.arc(cx + 8, cy - 6, 8, 0, 7); g2.fill();
    g2.fillStyle = l.color; g2.beginPath(); g2.arc(cx + 8, cy - 6, 5.5, 0, 7); g2.fill();
    label(l.name, cx + 23, cy, 18, 'left'); label(pct(l.share), cx + 178, cy, 18, 'right');
  });
}
function hud(t, sh) {
  const s = clamp(progress(t) / (N - 1)) * N, i = Math.min(N - 1, Math.floor(s)), f = s - i;
  const ran = t < T.run ? 1 - smooth(T.dive, T.dive + 0.25, t) : 1; // total is hidden during the dive, then counts up
  const total = t < T.run ? cal.totalContributions : t >= T.launch ? cal.totalContributions : Math.round(lerp(i ? weekTotals[i - 1] : 0, weekTotals[i], f));
  g2.globalAlpha = t < T.run ? ran : smooth(T.land - 0.5, T.land, t);
  if (g2.globalAlpha) legend();
  g2.globalAlpha = ran;
  label(total.toLocaleString('en-US'), W - 28, 58, 46, 'right');
  label('contributions', W - 28, 84, 19, 'right');
  g2.globalAlpha = smooth(T.run - 0.2, T.run + 0.1, t) * (1 - smooth(T.launch, T.launch + 0.3, t));
  if (g2.globalAlpha) {
    const d = cal.weeks[i].contributionDays[0].date;
    label(MONTHS[+d.slice(5, 7) - 1], 28, 58, 46, 'left'); label(d.slice(0, 4), 28, 84, 19, 'left');
  }
  g2.globalAlpha = 1;
  if (sh > 2) { g2.fillStyle = '#fff'; g2.fillRect(0, H - sh - 2, W, 4); }
}

// Averages sub-frames over an open shutter: real motion blur plus anti-aliasing.
window.renderAt = (t, dt = 0, n = 14) => {
  sum.fill(0); let sh = 0;
  for (let i = 0; i < n; i++) {
    const ti = clamp(t + dt * 0.5 * (i / n), 0, T.end - 1e-4);
    if (i === 0) renderer.shadowMap.needsUpdate = true;
    sh = draw(ti, ((i * 0.618) % 1) - 0.5, ((i * 0.382 + 0.25) % 1) - 0.5);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    for (let j = 0; j < buf.length; j++) sum[j] += buf[j];
  }
  for (let y = 0; y < H; y++) for (let x = 0, a = (H - 1 - y) * W * 4, b = y * W * 4; x < W * 4; x++) img.data[b + x] = sum[a + x] / n;
  for (let j = 3; j < img.data.length; j += 4) img.data[j] = 255;
  g2.putImageData(img, 0, 0); hud(t, sh);
};
window.frame = (...a) => { window.renderAt(...a); return out.toDataURL('image/png').slice(22); };
window.duration = T.end;
if (new URLSearchParams(location.search).has('play')) {
  const t0 = performance.now(); (function tick() { window.renderAt(((performance.now() - t0) / 1000) % T.end, 0.02, 2); requestAnimationFrame(tick); })();
}
window.ready = true;
