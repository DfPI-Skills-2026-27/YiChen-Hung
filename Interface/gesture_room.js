/* Gesture Room — LIVE TRANSLATION / 02 in "Dancing House".
   The 3D stage is the fixed background of the whole page; each slide moves the camera (GestureRoom.goPreset).
   Pick a bedroom count and one of four whole-floor plans, then body movement reshapes it:
   YOLO pose keypoints from /api/motion/pose (wrists by default) push and pull the walls,
   floor, ceiling and furniture. Falls back to frame differencing when the pose service is offline.
   Depends on three.js r128, OrbitControls, GLTFExporter and gesture_plans.js. */
(() => {
'use strict';
const $ = id => document.getElementById(id);
if (!$('gestureRoom')) return;
const clamp = (v,a,b) => Math.max(a, Math.min(b, v));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function stageMsg(text){ const m = $('grStageMsg'); m.textContent = text || ''; m.hidden = !text; }
if (typeof THREE === 'undefined' || !THREE.OrbitControls || !window.GestureRoomPlans){
  stageMsg('THE 3D LIBRARY COULD NOT BE LOADED · CHECK YOUR CONNECTION AND RELOAD');
  return;
}
const {PLANS, planSVG, TYPES, H} = window.GestureRoomPlans;
// dark "x-ray" theme: pink markers and trails, the distance fades into charcoal
const ACC = new THREE.Color('#e8799f'), COOL = new THREE.Color('#9aa1a8'), BG = new THREE.Color('#3a3a3e');
const FOG = 0x18181a;

// COCO keypoint indices used by the Ultralytics pose model
// body parts that can be switched on and off; each joint has its own force weight
const PARTS = {head:[0], body:[5,6,7,8,11,12,13,14], hands:[9,10], feet:[15,16]};
const PART_WEIGHT = {head:0.8, body:0.45, hands:1, feet:0.9};
const EXTREMITY = new Set([0,9,10,15,16]);   // joints drawn with a marker ball
const activeParts = new Set(['head','body','hands','feet']);
// Figures: exaggerated body parts push harder (mul) and further (reach), and are drawn bigger (size)
const FIGURES = [
  {id:'standard', name:'Standard',    note:'Even weight everywhere.', mul:{}, reach:{}, size:{}},
  {id:'hands',    name:'Giant hands', note:'Hands push 2.5× harder and reach 1.6× further.', mul:{hands:2.5}, reach:{hands:1.6}, size:{hands:3.2}},
  {id:'feet',     name:'Giant feet',  note:'Feet push 2.5× harder and reach 1.6× further.', mul:{feet:2.5}, reach:{feet:1.6}, size:{feet:3.2}},
  {id:'head',     name:'Heavy head',  note:'The head pushes 3× harder and reaches 1.8× further.', mul:{head:3}, reach:{head:1.8}, size:{head:2.2}},
  {id:'body',     name:'Heavy body',  note:'Shoulders, elbows, hips and knees push 2.2× harder.', mul:{body:2.2}, reach:{body:1.3}, size:{body:2.4}}
];
let figure = FIGURES[0];
const PART_OF = {};
for (const part of Object.keys(PARTS)) for (const j of PARTS[part]) PART_OF[j] = part;
const figMul = part => figure.mul[part] || 1, figReach = part => figure.reach[part] || 1;
let activeJoints = [];
function refreshJoints(){
  activeJoints = [];
  for (const part of Object.keys(PARTS)) if (activeParts.has(part))
    for (const j of PARTS[part]) activeJoints.push({j, w:PART_WEIGHT[part]*figMul(part), reach:figReach(part)});
}
refreshJoints();
const BONES = [[5,7],[7,9],[6,8],[8,10],[5,6],[5,11],[6,12],[11,12],[11,13],[13,15],[12,14],[14,16],[0,1],[0,2],[1,3],[2,4]];

/* =====================================================================
   Steps 01–02: bedroom count and floor plan
   ===================================================================== */
let chosenBeds = 1, chosen = null, current = null;
function setStep(n){ [1,2,3,4].forEach(i => $('grS'+i).classList.toggle('on', i === n)); }

// Line icon: a house outline with one window per bedroom
function bedIcon(n){
  const win = Array.from({length:n}, (_, i) => {
    const x = n === 1 ? 12.5 : 7 + i*(16/(n-1)) - 2.5;
    return `<rect x="${x.toFixed(1)}" y="15" width="5" height="5" fill="none" stroke="currentColor" stroke-width="1.2"/>`;
  }).join('');
  return `<svg viewBox="0 0 30 30" aria-hidden="true"><path d="M3 13L15 4l12 9v13H3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>${win}</svg>`;
}
// Plan thumbnail without room names or door swings, used as a list icon
const planIcon = plan => planSVG(plan).replace(/<text[^>]*>[^<]*<\/text>/g, '').replace(/<path[^>]*stroke-width="0.035"\/>/g, '');

function renderBeds(){
  const host = $('grBeds'); host.innerHTML = '';
  [1,2,3,4].forEach(n => {
    const area = PLANS[n].map(p => p.area);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'gr-bed' + (n === chosenBeds ? ' active' : ''); b.dataset.n = n;
    b.title = `${n} ${n === 1 ? 'bedroom' : 'bedrooms'} · ${Math.round(Math.min(...area))}–${Math.round(Math.max(...area))} m²`;
    b.setAttribute('aria-label', b.title);
    b.innerHTML = `<b>${n}</b><small>${n === 1 ? 'bedroom' : 'bedrooms'}</small>`;
    b.addEventListener('click', () => { showPlans(n); if (!chosen) setStep(2); });
    host.append(b);
  });
}

function showPlans(n){
  chosenBeds = n;
  document.querySelectorAll('#grBeds .gr-bed').forEach(b => b.classList.toggle('active', +b.dataset.n === n));
  const host = $('grPlans'); host.innerHTML = '';
  PLANS[n].forEach((plan, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'gr-plan' + (plan === chosen ? ' selected' : '');
    b.innerHTML = `<span class="gr-plan-ico">${planIcon(plan)}</span><span><strong>${plan.variant.name}</strong><small>${Math.round(plan.area)} m² · ${n} bed · ${plan.baths} bath · ${plan.W.toFixed(1)} × ${plan.D.toFixed(1)} m</small></span><span class="gr-plan-desc">${plan.variant.desc}</span>`;
    b.addEventListener('mouseenter', () => { if (!chosen) buildPlan(plan); });
    b.addEventListener('focus', () => { if (!chosen) buildPlan(plan); });
    b.addEventListener('click', () => choosePlan(plan));
    host.append(b);
  });
  // preview the most compact layout until a plan is chosen
  if (!chosen) buildPlan(PLANS[n].reduce((a, b) => (b.area < a.area ? b : a)));
}

function choosePlan(plan){
  const changed = plan !== chosen;
  chosen = plan;
  buildPlan(plan);
  if (changed) resetSpace();
  controls.autoRotate = false;
  resetView();
  document.querySelectorAll('#grPlans .gr-plan').forEach((b,i) => b.classList.toggle('selected', PLANS[chosenBeds][i] === plan));
  $('grPlanName').textContent = `${plan.variant.name} · ${plan.n} bed`;
  $('grPlanMeta').textContent = `${Math.round(plan.area)} M² · ${plan.baths} BATH · ${plan.W.toFixed(1)} × ${plan.D.toFixed(1)} M`;
  stageMsg(source ? '' : 'START A MOTION SOURCE TO SHAPE THE HOME');
  setStep(source ? 4 : 3);
}

/* =====================================================================
   Three.js stage
   ===================================================================== */
const stage = $('grStage');
const renderer = new THREE.WebGLRenderer({antialias:true, alpha:true, preserveDrawingBuffer:true});
renderer.setClearColor(0x000000, 0);
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
stage.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.background = null;
const camera = new THREE.PerspectiveCamera(40, 16/10, 0.05, 200);
const controls = new THREE.OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.08;
controls.minDistance = 0.5; controls.maxDistance = 60;
controls.maxPolarAngle = Math.PI * 0.49;
controls.autoRotate = true; controls.autoRotateSpeed = 0.6;
controls.enableZoom = true;                       // the wheel zooms; pages change with the buttons
renderer.domElement.style.touchAction = 'none';   // touch drags rotate and pinch zooms the model

// camera preset state (see goPreset below); declared early because resize() uses it
let currentPreset = 'hero', tween = null, viewShift = 0;
function resize(){
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h);
  camera.aspect = w/h; applyShift();
}
if ('ResizeObserver' in window) new ResizeObserver(resize).observe(stage);
window.addEventListener('resize', resize);
resize();

let stageVisible = true;
if ('IntersectionObserver' in window) new IntersectionObserver(e => { stageVisible = e[0].isIntersecting; }).observe(stage);

const ambient = new THREE.HemisphereLight(0xffffff, 0xd9d6d0, 0.55);
scene.add(ambient);
const fillLight = new THREE.DirectionalLight(0xffffff, 0.18);
fillLight.position.set(12, 8, -10);
scene.add(fillLight);
const sun = new THREE.DirectionalLight(0xffffff, 0.42);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.02;   // keeps bent walls free of shadow stripes
sun.shadow.radius = 4;
scene.add(sun); scene.add(sun.target);
// Same sun without shadows: splitting the light between the two sets how dark shadows get
const sunSoft = new THREE.DirectionalLight(0xffffff, 0);
scene.add(sunSoft); sunSoft.target = sun.target;
const handLight = new THREE.PointLight(0xffffff, 0, 4, 2);
scene.add(handLight);
function applyLights(){
  const total = +$('grSun').value, shade = +$('grShadow').value;
  sun.intensity = total*shade;
  sunSoft.intensity = total*(1 - shade);
  fillLight.intensity = 0.43*total;
  ambient.intensity = +$('grAmb').value;
}

/* ---------- deformable parts ---------- */
let group = null, OX = 0, OZ = 0;
let slabs = [], ceiling = null, walls = [], objs = [];
const SLAB_OUT = 1.6, SLAB_IN = 1.2, WALL_MAX = 0.7, OBJ_MAX = 0.45;
// the plan's own furniture only gives a little: it moves at most 12 cm and less than half as easily as new furniture
const OBJ_MAX_ORIG = 0.12, ORIG_GIVE = 0.4;   // calmer limits: walls bulge at most 0.7 m
const fx = new THREE.Group();   // hand markers and trails (not exported)
scene.add(fx);

/* ---------- structure lines: the model's grid edges appear where the surface is being deformed ---------- */
const structGroup = new THREE.Group();   // not exported
scene.add(structGroup);
let showStruct = true, structHold = false;   // structHold: lines hidden after a finished webcam recording
const STRUCT_MAT = new THREE.ShaderMaterial({
  uniforms:{color:{value:new THREE.Color('#121416')}, opacity:{value:0.9}},
  vertexShader:'attribute float lineA; varying float vA; void main(){ vA = lineA; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); gl_Position.z -= 0.0008*gl_Position.w; }',
  fragmentShader:'uniform vec3 color; uniform float opacity; varying float vA; void main(){ if (vA < 0.02) discard; gl_FragColor = vec4(color, vA*opacity); }',
  transparent:true, depthWrite:false
});
// Line strength as a gradient of the displacement: faint lines where the surface is only touched,
// dark lines where it is pushed hard (nothing below `from`, darkest from `to`)
function lineAlpha(d, from, to){ if (d < from) return 0; const u = clamp((d - from)/(to - from), 0, 1); return 0.14 + 0.86*Math.pow(u, 0.7); }
// Edges of the subdivided mesh without the triangle diagonals, sharing the mesh's position buffer
function addStruct(rec, geo, parent){
  const pos = geo.attributes.position, n = pos.count, p = pos.array;
  const idx = geo.index ? geo.index.array : null, tri = idx ? idx.length : n;
  const seen = new Set(), edges = [];
  const d2 = (a, b) => (p[a*3]-p[b*3])**2 + (p[a*3+1]-p[b*3+1])**2 + (p[a*3+2]-p[b*3+2])**2;
  for (let i=0;i+2<tri;i+=3){
    const v = idx ? [idx[i], idx[i+1], idx[i+2]] : [i, i+1, i+2];
    const L = [d2(v[0],v[1]), d2(v[1],v[2]), d2(v[2],v[0])], skip = L.indexOf(Math.max(...L));
    for (let e=0;e<3;e++){
      if (e === skip) continue;
      const a = v[e], b = v[(e+1)%3], key = a < b ? a*n + b : b*n + a;
      if (seen.has(key)) continue; seen.add(key); edges.push(a, b);
    }
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', pos);
  rec.lineA = new Float32Array(n);
  lg.setAttribute('lineA', new THREE.BufferAttribute(rec.lineA, 1));
  lg.setIndex(edges);
  const line = new THREE.LineSegments(lg, STRUCT_MAT);
  line.frustumCulled = false;
  (parent || structGroup).add(line);
  rec.line = line; rec.lineGeo = lg;
}

/* ---------- translucent "future" furniture: tinted acrylic with a darker rim and structure lines ---------- */
// A small studio (soft gradient + three light boxes) reflected by the furniture, so the glass has highlights
let furnEnvMade = false, furnEnv = null;
function furnitureEnv(){
  if (furnEnvMade) return furnEnv;
  furnEnvMade = true;
  try {
    const pm = new THREE.PMREMGenerator(renderer), es = new THREE.Scene();
    const sg = new THREE.SphereGeometry(10, 32, 16), sp = sg.attributes.position, sc = new Float32Array(sp.count*3);
    for (let i=0;i<sp.count;i++){ const k = clamp(sp.getY(i)/10*0.5 + 0.5, 0, 1), v = 0.55 + 0.4*k; sc[i*3] = v*0.97; sc[i*3+1] = v*0.98; sc[i*3+2] = v; }
    sg.setAttribute('color', new THREE.BufferAttribute(sc, 3));
    es.add(new THREE.Mesh(sg, new THREE.MeshBasicMaterial({vertexColors:true, side:THREE.BackSide})));
    const softbox = (w, h, x, y, z, k) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({color:new THREE.Color(k, k, k), side:THREE.DoubleSide})); m.position.set(x, y, z); m.lookAt(0, 0, 0); es.add(m); };
    // long bright strips give the soft white highlight bands
    softbox(9, 2.2, 0, 8, 2, 4.2); softbox(2.2, 6, -8, 3, -2, 3.4); softbox(1.6, 5, 7, 2, -5, 2.6); softbox(6, 1.2, 0, 2, 8, 2.2);
    furnEnv = pm.fromScene(es, 0.03).texture;
    es.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    pm.dispose();
  } catch(e){ furnEnv = null; }
  return furnEnv;
}
const GLASS_OPACITY = 0.72;   // milky and fairly solid, so it reads against white walls and floors
// every piece of furniture that grows in is the same translucent blue; the plan's own furniture stays solid white
const GLASS_BLUE = new THREE.Color('#86b8ec');   // Pantone 16-4022 TCX Endless Sky   // pale periwinkle, like inflatable PVC
function glassMaterial(env){
  const m = new THREE.MeshPhysicalMaterial({vertexColors:true, color:0xffffff, roughness:0.18, metalness:0, clearcoat:0.8, clearcoatRoughness:0.05,
    emissive:new THREE.Color('#3f86d6'), emissiveIntensity:0.22,   // a faint glow of its own, so it stays vivid in shade
    transparent:true, opacity:GLASS_OPACITY, side:THREE.DoubleSide, depthWrite:false,
    envMap:env === undefined ? furnitureEnv() : env, envMapIntensity:0.75});
  // faces seen edge-on get denser and a little darker, so the middle stays clear and the rim reads like thick acrylic
  m.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>',
      `float grFres = pow(1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0), 2.4);
      gl_FragColor.a = clamp(gl_FragColor.a + grFres*0.35, 0.0, 0.95);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.80, 0.91, 1.0), grFres*0.55);   // a pale sky rim
      #include <dithering_fragment>`);
  };
  m.customProgramCacheKey = () => 'gr-glass';
  return m;
}
// Colour tones: calm walls and floors, clear luminous glass for furniture
const _hsl = {};
function tone(c, sMin, sMax, lMin, lMax){ c.getHSL(_hsl); return new THREE.Color().setHSL(_hsl.h, clamp(_hsl.s, sMin, sMax), clamp(_hsl.l, lMin, lMax)); }
const wallTone = c => tone(c, 0, 0.28, 0.74, 0.9);
const floorTone = c => tone(c, 0, 0.3, 0.6, 0.85);
function glassTint(c){ c.getHSL(_hsl); return _hsl.s < 0.08 ? tone(c, 0, 0.08, 0.72, 0.92) : new THREE.Color().setHSL(_hsl.h, clamp(_hsl.s*1.2, 0.3, 0.75), clamp(_hsl.l, 0.5, 0.75)); }
// structure lines: a strong electric blue, clear on the glass and on white walls and floors
const EDGE_BLUE = new THREE.Color('#3a7fd0');   // a deeper shade of Endless Sky
function edgeColour(){ return EDGE_BLUE.clone(); }

// Structure lines on new furniture, like a modelling wireframe: the mesh's square grid over the whole surface
// (each triangle's long diagonal is left out, so the triangles read as quads), plus every outline and crease.
// The lines share the mesh's positions, so they follow every deformation.
const furnEdges = new THREE.Group();   // not exported
scene.add(furnEdges);
const CREASE = Math.cos(25*Math.PI/180);
function addEdges(o){
  const p = o.base, n = o.n, idx = o.geo.index ? o.geo.index.array : null, tri = idx ? idx.length : n;
  const ids = new Int32Array(n), weld = new Map();
  for (let i=0;i<n;i++){
    const k = Math.round(p[i*3]*2000) + ',' + Math.round(p[i*3+1]*2000) + ',' + Math.round(p[i*3+2]*2000);
    let id = weld.get(k); if (id === undefined){ id = weld.size; weld.set(k, id); } ids[i] = id;
  }
  const edges = new Map();
  for (let t=0;t+2<tri;t+=3){
    const v = idx ? [idx[t], idx[t+1], idx[t+2]] : [t, t+1, t+2];
    const ax = p[v[1]*3]-p[v[0]*3], ay = p[v[1]*3+1]-p[v[0]*3+1], az = p[v[1]*3+2]-p[v[0]*3+2];
    const bx = p[v[2]*3]-p[v[0]*3], by = p[v[2]*3+1]-p[v[0]*3+1], bz = p[v[2]*3+2]-p[v[0]*3+2];
    let nx = ay*bz - az*by, ny = az*bx - ax*bz, nz = ax*by - ay*bx; const L = Math.hypot(nx, ny, nz);
    if (L < 1e-10) continue; nx /= L; ny /= L; nz /= L;
    const len = [0,1,2].map(e => { const a = v[e], b = v[(e+1)%3]; return (p[a*3]-p[b*3])**2 + (p[a*3+1]-p[b*3+1])**2 + (p[a*3+2]-p[b*3+2])**2; });
    const diag = len.indexOf(Math.max(...len));
    for (let e=0;e<3;e++){
      const a = v[e], b = v[(e+1)%3], wa = ids[a], wb = ids[b]; if (wa === wb) continue;
      const key = wa < wb ? wa*weld.size + wb : wb*weld.size + wa;
      let r = edges.get(key); if (!r){ r = {a, b, ns:[], grid:false}; edges.set(key, r); }
      r.ns.push(nx, ny, nz);
      if (e !== diag) r.grid = true;
    }
  }
  const out = [];
  edges.forEach(r => {
    const k = r.ns.length/3;
    if (r.grid || k !== 2 || Math.abs(r.ns[0]*r.ns[3] + r.ns[1]*r.ns[4] + r.ns[2]*r.ns[5]) < CREASE) out.push(r.a, r.b);
  });
  if (!out.length) return;
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', o.geo.attributes.position);
  lg.setIndex(out);
  const line = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({color:edgeColour(o.bc), transparent:true, opacity:0.95}));
  line.frustumCulled = false; line.renderOrder = 5;   // drawn after the glass, so the lines stay crisp
  furnEdges.add(line);
  o.edge = line;
}
function removeEdges(o){ if (!o.edge) return; furnEdges.remove(o.edge); o.edge.geometry.dispose(); o.edge.material.dispose(); o.edge = null; }

function fill(arr, c, n){ for (let i=0;i<n;i++){ arr[i*3]=c.r; arr[i*3+1]=c.g; arr[i*3+2]=c.b; } }
const segs = (v, step) => clamp(Math.ceil(v/step), 1, 160);

// Floor (dir -1: push sinks it) and ceiling (dir +1: push lifts it)
function makeSlab(plan, y, dir){
  const W = plan.W + 0.2, D = plan.D + 0.2;
  const g = new THREE.PlaneGeometry(W, D, segs(W,0.1), segs(D,0.1));
  g.rotateX(dir < 0 ? -Math.PI/2 : Math.PI/2);
  g.translate(0, y, 0);
  const n = g.attributes.position.count, p = g.attributes.position.array;
  const base = new Float32Array(n*3), col = new Float32Array(n*3);
  const out = new THREE.Color('#dfe2e5');
  for (let i=0;i<n;i++){
    const x = p[i*3] + OX, z = p[i*3+2] + OZ;
    const r = plan.rooms.find(r => x >= r.x0 - 1e-6 && x <= r.x1 + 1e-6 && z >= r.z0 - 1e-6 && z <= r.z1 + 1e-6);
    const c = r ? new THREE.Color(dir < 0 ? TYPES[r.type].floor : '#f6f5f2') : out;
    base[i*3]=c.r; base[i*3+1]=c.g; base[i*3+2]=c.b;
  }
  col.set(base);
  g.setAttribute('color', new THREE.BufferAttribute(col,3));
  g.computeVertexNormals();
  // FrontSide culling: the ceiling disappears when seen from above, so the interior stays visible
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({vertexColors:true, roughness:0.95, side:THREE.FrontSide}));
  mesh.name = dir < 0 ? 'Floor' : 'Ceiling';
  mesh.receiveShadow = dir < 0;
  group.add(mesh);
  const slab = {geo:g, mesh, n, col, baseCol:base, origCol:base.slice(), tcol:base.slice(), fading:false, base:p.slice(), amt:new Float32Array(n), dir, dirty:false, live:false};
  slabs.push(slab);
  addStruct(slab, g);
  return slab;
}

const smooth01 = v => { v = clamp(v, 0, 1); return v*v*(3 - 2*v); };
// Where a wall's end meets a wall running the other way (a corner or a T), that end is held still and the
// hold eases off over 0.8 m, so bent walls never pull apart at their joints.
function pinWallEnds(){
  const rect = w => { const pc = w.pc, t = pc.t/2 + 0.12;
    return pc.o === 'v' ? [pc.c - OX - t, pc.c - OX + t, pc.a - OZ - 0.12, pc.b - OZ + 0.12] : [pc.a - OX - 0.12, pc.b - OX + 0.12, pc.c - OZ - t, pc.c - OZ + t]; };
  const rects = walls.map(rect);
  for (const w of walls){
    const pc = w.pc, v = pc.o === 'v';
    const ends = v ? [[w.cx0, pc.a - OZ], [w.cx0, pc.b - OZ]] : [[pc.a - OX, w.cz0], [pc.b - OX, w.cz0]];
    const held = ends.map(([x, z]) => walls.some((o, k) => o !== w && o.pc.o !== pc.o && x >= rects[k][0] && x <= rects[k][1] && z >= rects[k][2] && z <= rects[k][3]));
    if (!held[0] && !held[1]) continue;
    const b = w.base;
    for (let i=0;i<w.n;i++){
      const along = v ? b[i*3+2] + OZ : b[i*3] + OX;
      if (held[0]) w.pin[i] *= smooth01((along - pc.a)/0.8);
      if (held[1]) w.pin[i] *= smooth01((pc.b - along)/0.8);
    }
  }
}
function makeWall(pc){
  const L = pc.b - pc.a, h = pc.y1 - pc.y0;
  const g = pc.o === 'v'
    ? new THREE.BoxGeometry(pc.t, h, L, 1, segs(h,0.12), segs(L,0.12))
    : new THREE.BoxGeometry(L, h, pc.t, segs(L,0.12), segs(h,0.12), 1);
  const cx = pc.o === 'v' ? pc.c : (pc.a + pc.b)/2, cz = pc.o === 'v' ? (pc.a + pc.b)/2 : pc.c;
  g.translate(cx - OX, (pc.y0 + pc.y1)/2, cz - OZ);
  const n = g.attributes.position.count;
  const bc = new THREE.Color(pc.exterior ? '#eeede9' : '#f7f6f3');
  const col = new Float32Array(n*3); fill(col, bc, n);
  g.setAttribute('color', new THREE.BufferAttribute(col,3));
  g.computeBoundingSphere();
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({vertexColors:true, roughness:0.85}));
  mesh.name = pc.exterior ? 'ExteriorWall' : 'InteriorWall';
  mesh.castShadow = true; mesh.receiveShadow = true;
  group.add(mesh);
  const bcol = new Float32Array(n*3); fill(bcol, bc, n);   // per-vertex base colour, so archive colours can be painted on
  // the six box faces, so a whole face can be painted one even colour (top and end faces stay neutral)
  const bp = g.attributes.position.array, bn = g.attributes.normal.array, faces = [];
  for (const gr of g.groups){
    let v0 = Infinity, v1 = -1;
    for (let k=gr.start;k<gr.start + gr.count;k++){ const v = g.index.array[k]; if (v < v0) v0 = v; if (v > v1) v1 = v; }
    if (v1 < 0) continue;
    let fx = 0, fz = 0; for (let v=v0;v<=v1;v++){ fx += bp[v*3]; fz += bp[v*3+2]; }
    const m = v1 - v0 + 1;
    faces.push({v0, v1, nx:bn[v0*3], ny:bn[v0*3+1], nz:bn[v0*3+2], cx:fx/m, cz:fz/m});
  }
  // amt: how far each vertex is pushed along the wall's normal (as in the first version);
  // pin: 0 where the wall must stay put (its foot on the floor, its ends where another wall meets it), 1 where it may bend fully
  const pin = new Float32Array(n);
  for (let i=0;i<n;i++) pin[i] = pc.y0 <= 0.01 ? smooth01(bp[i*3+1]/0.6) : 1;
  const w = {geo:g, n, col, bc, bcol, tcol:bcol.slice(), fading:false, faces, full:pc.y0 <= 0.01, base:bp.slice(), amt:new Float32Array(n), pin, pc,
    cx0:cx - OX, cz0:cz - OZ,
    nrm: pc.o === 'v' ? [1,0] : [0,1], center:g.boundingSphere.center.clone(), radius:g.boundingSphere.radius, dirty:false, live:false};
  walls.push(w);
  addStruct(w, g);
}

function makeObj(p, glass){
  let g;
  if (p.t === 'box'){
    const [w,h,d] = p.s, sg = v => clamp(Math.ceil(v/0.09), 2, 14);
    g = new THREE.BoxGeometry(w, h, d, sg(w), sg(h), sg(d));
  } else if (p.t === 'cyl'){
    const [rb,h,rt] = p.s;
    g = new THREE.CylinderGeometry(rt, rb, h, 20, clamp(Math.ceil(h/0.08), 2, 18));
  } else g = new THREE.SphereGeometry(p.s[0], 24, 16);
  g.translate(p.p[0] - OX, p.p[1], p.p[2] - OZ);
  const n = g.attributes.position.count, bc = new THREE.Color(p.c);
  const col = new Float32Array(n*3); fill(col, bc, n);
  g.setAttribute('color', new THREE.BufferAttribute(col,3));
  g.computeBoundingSphere();
  const mesh = new THREE.Mesh(g, glass ? glassMaterial() : new THREE.MeshStandardMaterial({vertexColors:true, roughness:0.75}));
  mesh.name = 'Furniture';
  mesh.castShadow = true; mesh.receiveShadow = !glass;
  mesh.material.wireframe = $('grWire').checked;
  group.add(mesh);
  const o = {geo:g, n, col, bc, base:g.attributes.position.array.slice(), disp:new Float32Array(n*3),
    center:g.boundingSphere.center.clone(), radius:g.boundingSphere.radius, dirty:false, live:false, mesh};
  objs.push(o);
  if (glass) addEdges(o);   // new furniture: a blue wireframe grid over the whole surface
  else addStruct(o, g);     // the plan's own furniture: grid lines only where it is pushed
}

const labelsEl = $('grLabels');
let labelItems = [];
function makeLabels(plan){
  labelsEl.innerHTML = '';
  labelItems = plan.rooms.map(r => {
    const el = document.createElement('div');
    el.innerHTML = `${esc(r.name.toLowerCase().replace(/\s+/g, '_'))}.room<span>${((r.x1-r.x0)*(r.z1-r.z0)).toFixed(2)} m² · ${(r.x0 - OX).toFixed(2)},${(r.z0 - OZ).toFixed(2)}</span>`;
    labelsEl.appendChild(el);
    return {el, pos:new THREE.Vector3((r.x0+r.x1)/2 - OX, 0.05, (r.z0+r.z1)/2 - OZ)};
  });
}

function disposeAll(){
  if (!group) return;
  group.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  scene.remove(group);
  structGroup.children.slice().forEach(l => { structGroup.remove(l); l.geometry.dispose(); });
  furnEdges.children.slice().forEach(l => { furnEdges.remove(l); l.geometry.dispose(); l.material.dispose(); });
  group = null; slabs = []; ceiling = null; walls = []; objs = [];
}

function buildPlan(plan){
  if (plan === current && group) return;
  if (typeof walk !== 'undefined' && walk.on) exitWalk();
  if (typeof person !== 'undefined' && person.placed) removePerson();
  if (typeof clearMatches === 'function') clearMatches(true);
  disposeAll();
  current = plan;
  OX = plan.W/2; OZ = plan.D/2;
  group = new THREE.Group(); group.name = 'GestureRoom'; scene.add(group);
  makeSlab(plan, 0, -1);
  ceiling = makeSlab(plan, H, 1);
  ceiling.mesh.visible = $('grCeiling').checked;
  plan.pieces.forEach(makeWall);
  pinWallEnds();
  plan.parts.forEach(part => makeObj(part, false));   // the plan's own furniture: solid white, as at the start
  makeLabels(plan);
  const m = Math.max(plan.W, plan.D);
  sun.position.set(-plan.W*0.3, m*1.6, plan.D*0.8);
  sun.target.position.set(0,0,0);
  sunSoft.position.copy(sun.position);
  makeDeco(plan);
  setWire();
  const sc = sun.shadow.camera; sc.left = -m*0.8; sc.right = m*0.8; sc.top = m*0.8; sc.bottom = -m*0.8; sc.near = 0.5; sc.far = m*5; sc.updateProjectionMatrix();
  clearTrackers();
  if (HL) setHighlight();
  if (!chosen){ if (currentPreset === 'shape') resetView(); else goPreset(currentPreset, true); }
}

/* ---------- surroundings: floor grid, soft ground shadow, ring dial, fog ---------- */
const deco = new THREE.Group();
scene.add(deco);
function makeDeco(plan){
  deco.children.slice().forEach(o => { deco.remove(o); if (o.geometry && o.geometry.dispose) o.geometry.dispose(); if (o.material && o.material.dispose) o.material.dispose(); });
  const m = Math.max(plan.W, plan.D), r = m*0.68;
  const grid = new THREE.GridHelper(m*14, Math.round(m*14/1.2), 0xecebe6, 0xecebe6);
  grid.material.transparent = true; grid.material.opacity = 0.1; grid.material.depthWrite = false;
  grid.position.y = -0.02;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(m*14, m*14), new THREE.ShadowMaterial({opacity:0.35}));
  ground.rotation.x = -Math.PI/2; ground.position.y = -0.015; ground.receiveShadow = true;
  const pts = [];
  for (let i=0;i<=160;i++){ const a = i/160*Math.PI*2; pts.push(new THREE.Vector3(Math.cos(a)*r, 0.01, Math.sin(a)*r)); }
  const ring = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({color:0xecebe6, transparent:true, opacity:0.4}));
  // the thick bar on the ring is fixed in the world, so it travels round as the camera rotates
  const arc = new THREE.Mesh(new THREE.RingGeometry(r - 0.03, r + 0.07, 48, 1, -Math.PI/2 - 0.3, 0.6), new THREE.MeshBasicMaterial({color:0xf0a6c2, side:THREE.DoubleSide}));
  arc.rotation.x = -Math.PI/2; arc.position.y = 0.012;
  deco.add(grid, ground, ring, arc);
  scene.fog = new THREE.Fog(FOG, m*1.8, m*6);
}

function setWire(){
  const on = $('grWire').checked;
  if (group) group.traverse(o => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { m.wireframe = on; }); });
}

/* ---------- camera presets, one per slide, with a smooth move between them ---------- */
const PRESETS = {
  hero:   {dir:[0.95, 0.62, 0.9],  dist:2.3,  target:[0, 0.4, 0], shift:0.2,   rotate:0.5},
  archive:{dir:[0.02, 1.35, 0.95], dist:2.0,  target:[0, 0, 0],   shift:0,     rotate:0.22},
  lab:    {dir:[-1, 0.45, 0.85],   dist:1.3,  target:[0, 0.6, 0], shift:-0.24, rotate:0.3},
  shape:  null,
  model:  {dir:[0.02, 1.9, 0.35],  dist:1.25, target:[0, 0, 0],   shift:0,     rotate:0.35}
};
function applyShift(){
  const w = stage.clientWidth, h = stage.clientHeight;
  if (w && h && Math.abs(viewShift) > 1e-4) camera.setViewOffset(w, h, -viewShift*w, 0, w, h);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
function presetPose(name){
  const m = Math.max(current.W, current.D), p = PRESETS[name];
  if (!p){
    return {pos:new THREE.Vector3(0, m*0.95, current.D/2 + m*0.75), target:new THREE.Vector3(0, 0.6, 0), shift:0, rotate:chosen ? 0 : 0.5};
  }
  const d = new THREE.Vector3(...p.dir).normalize().multiplyScalar(m*p.dist);
  const target = new THREE.Vector3(...p.target);
  return {pos:target.clone().add(d), target, shift:p.shift, rotate:p.rotate};
}
function goPreset(name, instant){
  if (!Object.prototype.hasOwnProperty.call(PRESETS, name) || !current) return;
  const keep = name === 'shape' && currentPreset === 'shape' && !instant;
  currentPreset = name;
  if (keep) return;
  const p = presetPose(name);
  if (instant){
    tween = null;
    camera.position.copy(p.pos); controls.target.copy(p.target); viewShift = p.shift; applyShift();
    controls.autoRotate = p.rotate > 0; controls.autoRotateSpeed = p.rotate;
    controls.update();
    return;
  }
  controls.autoRotate = false;
  tween = {t:0, fromPos:camera.position.clone(), fromTarget:controls.target.clone(), fromShift:viewShift, ...p};
}
function stepTween(dt){
  if (!tween) return;
  tween.t = Math.min(1, tween.t + dt/1.4);
  const k = tween.t < 0.5 ? 4*tween.t**3 : 1 - Math.pow(-2*tween.t + 2, 3)/2;
  camera.position.lerpVectors(tween.fromPos, tween.pos, k);
  controls.target.lerpVectors(tween.fromTarget, tween.target, k);
  viewShift = tween.fromShift + (tween.shift - tween.fromShift)*k; applyShift();
  if (tween.t >= 1){ controls.autoRotate = tween.rotate > 0; controls.autoRotateSpeed = tween.rotate; tween = null; }
}
controls.addEventListener('start', () => { tween = null; });   // dragging takes over from a camera move
window.GestureRoom = {goPreset, formPreview:(...a) => formPreview(...a), formThumb:url => formThumb(url)};

function settleView(){ tween = null; if (viewShift){ viewShift = 0; applyShift(); } }
function resetView(){
  settleView();
  const m = Math.max(current.W, current.D);
  camera.position.set(0, m*0.95, current.D/2 + m*0.75);
  controls.target.set(0, 0.6, 0);
  controls.update();
}
function topView(){
  settleView();
  const m = Math.max(current.W, current.D*1.4);
  camera.position.set(0, m*1.35, 0.01);
  controls.target.set(0, 0, 0);
  controls.update();
}
function eyeView(){
  settleView();
  // Stand in the living room at eye height, looking across the flat
  const r = current.rooms.find(r => r.type === 'living') || current.rooms[0];
  const cx = (r.x0 + r.x1)/2 - OX, cz = (r.z0 + r.z1)/2 - OZ;
  camera.position.set(cx, 1.6, Math.min(cz + (r.z1 - r.z0)*0.35, r.z1 - OZ - 0.4));
  controls.target.set(cx, 1.4, cz - 1.5);
  controls.update();
}

/* ---------- deformation ---------- */
const _v = new THREE.Vector3();
function applyForce(P, vel, str, R, dt, sign){
  const R2 = R*R, lim = 9*R2, step = str*dt;
  const px = P.x, py = P.y, pz = P.z;
  for (const sl of slabs){
    if (!sl.mesh.visible || sl.dir < 0) continue;   // the floor never moves
    const b = sl.base, a = sl.amt; let hit = false;
    for (let i=0;i<sl.n;i++){
      const dx=b[i*3]-px, dy=b[i*3+1]-py, dz=b[i*3+2]-pz;
      const d2 = dx*dx+dy*dy+dz*dz;
      if (d2 > lim) continue;
      a[i] = clamp(a[i] + sign*step*Math.exp(-d2/R2), -SLAB_IN, SLAB_OUT);
      hit = true;
    }
    if (hit){ sl.dirty = true; sl.live = true; }
  }
  // walls move along their normal, away from (push) or towards (pull) the hand, with the first version's strength.
  // The push is read on the wall's centre line, so both faces of a wall move together and never cross.
  for (const w of walls){
    _v.set(px,py,pz);
    if (_v.distanceTo(w.center) > w.radius + 3*R) continue;
    const side = Math.sign((px - w.center.x)*w.nrm[0] + (pz - w.center.z)*w.nrm[1]) || 1;
    const dir = -side*sign;
    const b = w.base, a = w.amt, vx = w.nrm[0] !== 0, vz = w.nrm[1] !== 0; let hit = false;
    for (let i=0;i<w.n;i++){
      const dx = (vx ? w.cx0 : b[i*3]) - px, dy = b[i*3+1] - py, dz = (vz ? w.cz0 : b[i*3+2]) - pz;
      const d2 = dx*dx+dy*dy+dz*dz;
      if (d2 > lim) continue;
      a[i] = clamp(a[i] + dir*step*Math.exp(-d2/R2), -WALL_MAX, WALL_MAX);
      hit = true;
    }
    if (hit){ w.dirty = true; w.live = true; }
  }
  // furniture: radial push/pull plus drag along the motion
  const sp = vel.length();
  const vx = sp>1e-5 ? vel.x/sp : 0, vy = sp>1e-5 ? vel.y/sp : 0, vz = sp>1e-5 ? vel.z/sp : 0;
  const ostep = step*0.55;
  for (const o of objs){
    _v.set(px,py,pz);
    if (_v.distanceTo(o.center) > o.radius + 3*R) continue;
    const b = o.base, dp = o.disp, cap = o.grown ? OBJ_MAX : OBJ_MAX_ORIG, give = o.grown ? 1 : ORIG_GIVE; let hit = false;
    for (let i=0;i<o.n;i++){
      const dx=b[i*3]-px, dy=b[i*3+1]-py, dz=b[i*3+2]-pz;
      const d2 = dx*dx+dy*dy+dz*dz;
      if (d2 > lim) continue;
      const d = Math.sqrt(d2) || 1e-4, wgt = Math.exp(-d2/R2)*ostep*give;
      let ex = dp[i*3]   + (sign*dx/d*0.65 + vx*0.5)*wgt;
      let ey = dp[i*3+1] + (sign*dy/d*0.65 + vy*0.5)*wgt;
      let ez = dp[i*3+2] + (sign*dz/d*0.65 + vz*0.5)*wgt;
      const len = Math.sqrt(ex*ex+ey*ey+ez*ez);
      if (len > cap){ const k = cap/len; ex*=k; ey*=k; ez*=k; }
      if (b[i*3+1] + ey < 0) ey = -b[i*3+1];
      dp[i*3]=ex; dp[i*3+1]=ey; dp[i*3+2]=ez;
      hit = true;
    }
    if (hit){ o.dirty = true; o.live = true; }
  }
}

function decay(arr, k){ let any = false; for (let i=0;i<arr.length;i++){ let v = arr[i]*k; if (Math.abs(v) < 1e-4) v = 0; else any = true; arr[i] = v; } return any; }
function relax(rate, dt){
  if (rate <= 0) return;
  const k = Math.exp(-rate*dt);
  for (const sl of slabs) if (sl.live){ sl.live = decay(sl.amt, k); sl.dirty = true; }
  for (const w of walls) if (w.live){ w.live = decay(w.amt, k); w.dirty = true; }
  for (const o of objs) if (o.live){ o.live = decay(o.disp, k); o.dirty = true; }
}

let maxWall = 0, maxSlab = 0, maxObj = 0, HL = 0;   // HL: 1 = tint deformed areas, 0 = plain white model
function commit(){
  maxWall = 0; maxSlab = 0; maxObj = 0;
  for (const sl of slabs){
    const a = sl.amt;
    if (sl.live) for (let i=0;i<sl.n;i++){ const v = Math.abs(a[i]); if (v > maxSlab) maxSlab = v; }
    if (!sl.dirty) continue;
    const p = sl.geo.attributes.position.array, b = sl.base, c = sl.col, bc = sl.baseCol;
    for (let i=0;i<sl.n;i++){
      const v = a[i];
      p[i*3+1] = b[i*3+1] + sl.dir*v;
      if (sl.lineA) sl.lineA[i] = lineAlpha(Math.abs(v), 0.015, 0.4);
      const k = HL*Math.min(1, Math.abs(v)/0.9), tc = v >= 0 ? ACC : COOL;
      c[i*3]   = bc[i*3]   + (tc.r - bc[i*3])*k;
      c[i*3+1] = bc[i*3+1] + (tc.g - bc[i*3+1])*k;
      c[i*3+2] = bc[i*3+2] + (tc.b - bc[i*3+2])*k;
    }
    sl.geo.attributes.position.needsUpdate = true;
    sl.geo.attributes.color.needsUpdate = true;
    if (sl.lineA) sl.lineGeo.attributes.lineA.needsUpdate = true;
    sl.geo.computeVertexNormals();
    sl.dirty = false;
  }
  for (const w of walls){
    const a = w.amt;
    const pn = w.pin;
    if (w.live) for (let i=0;i<w.n;i++){ const v = Math.abs(a[i]*pn[i]); if (v > maxWall) maxWall = v; }
    if (!w.dirty) continue;
    const p = w.geo.attributes.position.array, b = w.base, c = w.col, bc = w.bcol, la = w.lineA, nx = w.nrm[0], nz = w.nrm[1];
    for (let i=0;i<w.n;i++){
      const s0 = a[i]*pn[i], v = Math.abs(s0);   // held at the floor and at the joints, free in between
      p[i*3] = b[i*3] + nx*s0; p[i*3+2] = b[i*3+2] + nz*s0;
      if (la) la[i] = lineAlpha(v, 0.015, 0.4);
      const k = HL*Math.min(1, Math.abs(v)/0.9);
      for (let q=0;q<3;q++){ const j = i*3+q, t0 = q === 0 ? ACC.r : q === 1 ? ACC.g : ACC.b; c[j] = bc[j] + (t0 - bc[j])*k; }
    }
    w.geo.attributes.position.needsUpdate = true;
    w.geo.attributes.color.needsUpdate = true;
    if (la) w.lineGeo.attributes.lineA.needsUpdate = true;
    w.geo.computeVertexNormals();
    w.dirty = false;
  }
  for (const o of objs){
    if (!o.dirty && !o.live) continue;
    const d = o.disp, p = o.geo.attributes.position.array, b = o.base, c = o.col, bc = o.bc;
    for (let i=0;i<o.n;i++){
      const dx=d[i*3], dy=d[i*3+1], dz=d[i*3+2];
      const L = Math.sqrt(dx*dx+dy*dy+dz*dz); if (L > maxObj) maxObj = L;
      if (!o.dirty) continue;
      p[i*3]=b[i*3]+dx; p[i*3+1]=b[i*3+1]+dy; p[i*3+2]=b[i*3+2]+dz;
      if (o.lineA) o.lineA[i] = lineAlpha(L, 0.01, 0.25);
      const k = HL*Math.min(1, L/0.45);
      c[i*3]=bc.r+(ACC.r-bc.r)*k; c[i*3+1]=bc.g+(ACC.g-bc.g)*k; c[i*3+2]=bc.b+(ACC.b-bc.b)*k;
    }
    if (o.dirty){
      if (o.edge) o.edge.material.color.copy(edgeColour(o.bc));
      o.geo.attributes.position.needsUpdate = true;
      o.geo.attributes.color.needsUpdate = true;
      if (o.lineA) o.lineGeo.attributes.lineA.needsUpdate = true;
      o.geo.computeVertexNormals();
      o.dirty = false;
    }
  }
}

function resetSpace(){
  for (const sl of slabs){ sl.amt.fill(0); sl.dirty = true; sl.live = false; }
  for (const w of walls){ w.amt.fill(0); w.dirty = true; w.live = false; }
  for (const o of objs){ o.disp.fill(0); o.dirty = true; o.live = false; }
  trackers.forEach(t => { t.trail.length = 0; });
}

/* ---------- trackers: one per tracked joint (marker, reach sphere, 3D trail) ---------- */
const TRAIL_N = 240;
const DOT_GEO = new THREE.SphereGeometry(0.045, 18, 12), DOT_MAT = new THREE.MeshBasicMaterial({color:ACC});
const BALL_GEO = new THREE.SphereGeometry(1, 32, 20), BALL_MAT = new THREE.MeshBasicMaterial({color:ACC, transparent:true, opacity:0.08, depthWrite:false});
const trackers = new Map();

function getTracker(key, hand){
  let t = trackers.get(key);
  if (t) return t;
  const geo = new THREE.BufferGeometry();
  const posArr = new Float32Array(TRAIL_N*3), colArr = new Float32Array(TRAIL_N*3);
  geo.setAttribute('position', new THREE.BufferAttribute(posArr,3));
  geo.setAttribute('color', new THREE.BufferAttribute(colArr,3));
  const line = new THREE.Line(geo, new THREE.LineBasicMaterial({vertexColors:true}));
  line.frustumCulled = false;
  const dot = new THREE.Mesh(DOT_GEO, DOT_MAT);
  const ball = hand ? new THREE.Mesh(BALL_GEO, BALL_MAT) : null;
  fx.add(line, dot); if (ball) fx.add(ball);
  t = {key, hand, pos:new THREE.Vector3(), prev:new THREE.Vector3(), vel:new THREE.Vector3(), alpha:0, lastSeen:-1e9, trail:[], t2d:[], geo, posArr, colArr, line, dot, ball};
  trackers.set(key, t);
  return t;
}
function clearTrackers(){
  trackers.forEach(t => { fx.remove(t.line, t.dot); if (t.ball) fx.remove(t.ball); t.geo.dispose(); t.line.material.dispose(); });
  trackers.clear();
}
function updateTrail(t){
  const n = t.trail.length;
  for (let i=0;i<TRAIL_N;i++){
    const p = t.trail[Math.min(i, n-1)] || t.pos;
    t.posArr[i*3]=p.x; t.posArr[i*3+1]=p.y; t.posArr[i*3+2]=p.z;
    const k = n > 1 ? Math.min(i, n-1)/(n-1) : 1;
    t.colArr[i*3]=BG.r+(ACC.r-BG.r)*k; t.colArr[i*3+1]=BG.g+(ACC.g-BG.g)*k; t.colArr[i*3+2]=BG.b+(ACC.b-BG.b)*k;
  }
  t.geo.setDrawRange(0, Math.min(n, TRAIL_N));
  t.geo.attributes.position.needsUpdate = true;
  t.geo.attributes.color.needsUpdate = true;
}

/* =====================================================================
   Step 03: motion source (webcam / uploaded video / simulation)
   ===================================================================== */
const video = $('grVideo');
const pv = $('grPreview'), pvx = pv.getContext('2d');
let source = null, stream = null, mirror = false, simT = 0;
// an uploaded video and the part of it that is used (start / end in seconds)
const trim = {url:null, name:'', dur:0, start:0, end:0, active:false, previewing:false, run:null};
let poseOnline = false, poseBusy = false, latestPose = null, poseTimer = null, prevPose = null, poseFails = 0, poseFps = 0;
const grab = document.createElement('canvas'); grab.width = 320; grab.height = 240;   // small frames keep the round trip short
const grabCtx = grab.getContext('2d');

function notice(msg){ const n = $('grNotice'); n.textContent = msg || ''; n.hidden = !msg; }

async function checkPose(){
  try {
    const r = await fetch('/api/motion/status', {signal:AbortSignal.timeout(2500)});
    const s = await r.json();
    poseOnline = s.model === 'ready'; if (poseOnline) poseFails = 0;
  } catch(e){ poseOnline = false; }
}

// Sends frames to the local YOLO pose service as fast as it answers
async function poseLoop(){
  clearTimeout(poseTimer);
  if (!source || source === 'sim') return;
  if (poseOnline && video.videoWidth && !poseBusy){
    poseBusy = true;
    try {
      grabCtx.drawImage(video, 0, 0, grab.width, grab.height);
      const sent = performance.now();
      const r = await fetch('/api/motion/pose', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({image:grab.toDataURL('image/jpeg', 0.55)}), signal:AbortSignal.timeout(4000)});
      const d = await r.json();
      if (r.ok && !d.error){
        const now = performance.now();
        // the frame was taken when it was sent; half the round trip is a fair estimate of its age
        const pose = {...d, time:now, taken:(sent + now)/2};
        if (latestPose && latestPose.detected) prevPose = latestPose;
        latestPose = pose; poseFails = 0;
        poseFps += ((1000/Math.max(16, now - sent)) - poseFps)*0.2;
      } else if (++poseFails >= 3) poseOnline = false;
    } catch(e){ if (++poseFails >= 3) poseOnline = false; }   // one slow or failed frame does not stop the tracking
    finally { poseBusy = false; }
  }
  poseTimer = setTimeout(poseLoop, poseOnline ? 0 : 400);
}
setInterval(() => { if (source && source !== 'sim' && !poseOnline) checkPose(); }, 3000);

/* ---------- webcam runs: 3 s countdown, 5 s recording, then the home stops changing ---------- */
const CAM_COUNT = 3000, CAM_REC = 5000;
let camRun = null;
const countEl = document.createElement('div'); countEl.className = 'gr-count'; countEl.hidden = true;
$('grStageMsg').parentNode.appendChild(countEl);
function camGate(now, samples){
  if (source !== 'cam' || !camRun) return samples;
  const el = now - camRun.t0;
  if (el < CAM_COUNT){
    camRun.phase = 'count';
    countEl.hidden = false; countEl.className = 'gr-count';
    countEl.textContent = String(Math.ceil((CAM_COUNT - el)/1000));
    stageMsg('GET READY · STAND IN FRONT OF THE CAMERA');
    return [];                                   // tracked but not applied yet
  }
  if (el < CAM_COUNT + CAM_REC){
    if (camRun.phase !== 'rec'){ camRun.phase = 'rec'; clearTrackers(); }
    const left = (CAM_COUNT + CAM_REC - el)/1000;
    countEl.hidden = false; countEl.className = 'gr-count rec';
    countEl.innerHTML = `<i></i>REC ${left.toFixed(1)} S`;
    stageMsg('');
    return samples;
  }
  // done: analyse the 5 s, stop the camera and keep the home as it is
  camRun = null;
  countEl.hidden = true;
  flushWindow();
  stopSource();
  structHold = true;   // show the finished result clean, without structure lines
  stageMsg('RECORDING FINISHED · PRESS WEBCAM TO RECORD AGAIN');
  return [];
}

function setSourceUI(){
  document.querySelectorAll('#grSource [data-src]').forEach(b => b.classList.toggle('on', b.dataset.src === source));
  $('grPreviewEmpty').hidden = !!source || trim.active;
  $('grStop').hidden = !source;
  if (!source) pvx.clearRect(0, 0, pv.width, pv.height);
}
async function onSourceStarted(){
  structHold = false;
  setSourceUI();
  latestPose = null; hasPrev = false;
  clearTrackers();
  if (source !== 'sim'){ await checkPose(); poseLoop(); }
  stageMsg(chosen ? '' : 'CHOOSE A FLOOR PLAN · YOUR MOVEMENT IS TRACKED BUT NOT YET APPLIED');
  if (chosen) setStep(4);
}
function stopSource(){
  const wasVideo = source === 'video';
  trim.run = null;
  clearTimeout(poseTimer);
  if (stream){ stream.getTracks().forEach(t => t.stop()); stream = null; }
  try { video.pause(); } catch(e){}
  if (video.src && video.src.startsWith('blob:') && video.src !== trim.url) URL.revokeObjectURL(video.src);   // the uploaded file is kept for trimming again
  video.removeAttribute('src'); video.srcObject = null;
  try { video.load(); } catch(e){}
  source = null; latestPose = null; prevPose = null; poseFails = 0; hasPrev = false;
  camRun = null; countEl.hidden = true;
  setSourceUI();
  if (chosen){ setStep(3); stageMsg('START A MOTION SOURCE TO SHAPE THE HOME'); }
  // after a video run the trim panel comes back, so the part can be changed and used again
  if (wasVideo && trim.url) openTrim().then(() => stageMsg('ADJUST THE PART OR PRESS “USE THIS PART” TO RUN IT AGAIN')).catch(() => {});
}

$('grCam').addEventListener('click', async () => {
  notice(''); closeTrim();
  if (source === 'cam'){ stopSource(); return; }
  stopSource();
  try {
    stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:'user'}, audio:false});
    video.srcObject = stream; video.loop = false; mirror = true;
    await video.play();
    source = 'cam'; await onSourceStarted();
    camRun = {t0:performance.now(), phase:'count'};
  } catch(e){ stream = null; notice('Webcam unavailable: ' + e.message); }
});
/* ---------- uploaded video: choose the part that is used ---------- */
const PART = 10;   // seconds: an uploaded video is used as one 10-second movement, analysed once
const fmtT = t => { t = Math.max(0, t || 0); return `${Math.floor(t/60)}:${(t % 60).toFixed(1).padStart(4, '0')}`; };
function trimPaint(){
  const d = trim.dur || 1;
  $('grTrimSel').style.left = (trim.start/d*100) + '%';
  $('grTrimSel').style.width = ((trim.end - trim.start)/d*100) + '%';
  $('grTrimStart').value = trim.start;
  $('grTrimFrom').textContent = fmtT(trim.start); $('grTrimTo').textContent = fmtT(trim.end);
  $('grTrimLen').textContent = trim.dur <= PART ? `whole video · ${trim.dur.toFixed(1)} s` : `${PART} s of ${fmtT(trim.dur)}`;
  $('grTrimHead').style.left = (clamp(video.currentTime || 0, 0, d)/d*100) + '%';
}
function seekTo(t){ return new Promise(ok => { const h = () => { video.removeEventListener('seeked', h); ok(); }; video.addEventListener('seeked', h); video.currentTime = t; setTimeout(ok, 1500); }); }
async function openTrim(){
  if (!trim.url) return;
  if (video.src !== trim.url){ video.srcObject = null; video.src = trim.url; }
  video.loop = false; mirror = false;
  if (video.readyState < 1) await new Promise((ok, bad) => {
    video.onloadedmetadata = ok; video.onerror = () => bad(Error('This video could not be played. Try an MP4 (H.264) or WebM file.'));
    setTimeout(() => bad(Error('The video took too long to load.')), 20000);
  }).finally(() => { video.onloadedmetadata = null; video.onerror = null; });
  if (!isFinite(video.duration) || video.duration <= 0) throw Error('Could not read the length of that video.');
  trim.dur = video.duration;
  // the part is always 10 seconds (or the whole video when it is shorter); only its start moves
  trim.start = clamp(trim.start, 0, Math.max(0, trim.dur - PART)); trim.end = Math.min(trim.dur, trim.start + PART);
  $('grTrimStart').max = Math.max(0, trim.dur - PART).toFixed(2); $('grTrimStart').disabled = trim.dur <= PART;
  video.pause(); await seekTo(trim.start);
  trim.active = true; trim.previewing = false;
  $('grTrimName').textContent = trim.name; $('grTrimName').title = trim.name;
  $('grTrim').hidden = false; setSourceUI();
  trimPaint();
}
function closeTrim(){
  trim.active = false; trim.previewing = false; trim.run = null;
  $('grTrim').hidden = true;
  if (trim.url){ if (video.src === trim.url && !source){ video.pause(); video.removeAttribute('src'); try { video.load(); } catch(e){} } URL.revokeObjectURL(trim.url); trim.url = null; }
  setSourceUI();
}
$('grFile').addEventListener('change', async e => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  notice(''); closeTrim(); stopSource();
  trim.url = URL.createObjectURL(f); trim.name = f.name; trim.start = 0; trim.end = 0;
  try {
    await openTrim();
    stageMsg(chosen ? 'DRAG THE HANDLES TO CHOOSE THE PART OF THE VIDEO, THEN PRESS “USE THIS PART”' : 'CHOOSE A FLOOR PLAN, THEN THE PART OF THE VIDEO TO USE');
  } catch(err){ closeTrim(); notice(err.message); }
});
function setPartStart(t){
  trim.start = clamp(t, 0, Math.max(0, trim.dur - PART)); trim.end = Math.min(trim.dur, trim.start + PART);
  trim.previewing = false; video.pause(); $('grTrimPreview').textContent = 'Preview ▶';
}
$('grTrimStart').addEventListener('input', e => { setPartStart(+e.target.value); video.currentTime = trim.start; trimPaint(); });   // the start frame shows in the preview
$('grTrimSetIn').addEventListener('click', () => { setPartStart(video.currentTime); trimPaint(); });
// the black block is dragged along the bar; a click elsewhere centres the block there
(() => {
  const track = $('grTrimSel').parentElement;
  let grab = null;
  const timeAt = e => { const r = track.getBoundingClientRect(); return clamp((e.clientX - r.left)/r.width, 0, 1)*trim.dur; };
  track.addEventListener('pointerdown', e => {
    if (!trim.active || trim.dur <= PART) return;
    const t = timeAt(e);
    grab = t >= trim.start && t <= trim.end ? t - trim.start : PART/2;
    track.setPointerCapture(e.pointerId);
    setPartStart(t - grab); video.currentTime = trim.start; trimPaint();
  });
  track.addEventListener('pointermove', e => { if (grab === null) return; setPartStart(timeAt(e) - grab); video.currentTime = trim.start; trimPaint(); });
  const end = () => { grab = null; };
  track.addEventListener('pointerup', end); track.addEventListener('pointercancel', end);
})();
$('grTrimPreview').addEventListener('click', async () => {
  if (!trim.active) return;
  if (trim.previewing){ trim.previewing = false; video.pause(); $('grTrimPreview').textContent = 'Preview ▶'; return; }
  await seekTo(trim.start); trim.previewing = true; $('grTrimPreview').textContent = 'Pause ❚❚';
  video.play().catch(() => { trim.previewing = false; $('grTrimPreview').textContent = 'Preview ▶'; });
});
$('grTrimUse').addEventListener('click', async () => {
  if (!trim.url) return;
  notice('');
  if (source) stopSource();
  try { if (!trim.active) await openTrim(); } catch(err){ notice(err.message); return; }
  trim.active = false; trim.previewing = false; $('grTrimPreview').textContent = 'Preview ▶';
  $('grTrim').hidden = true;
  await seekTo(trim.start);
  try { await video.play(); }
  catch(err){ notice('This video could not be played. Try an MP4 (H.264) or WebM file.'); openTrim().catch(() => {}); return; }
  trim.run = {start:trim.start, end:trim.end};
  source = 'video'; onSourceStarted();
});
$('grTrimCancel').addEventListener('click', () => { closeTrim(); stageMsg(chosen ? 'START A MOTION SOURCE TO SHAPE THE HOME' : ''); });
// every frame: keeps playback inside the chosen part and draws the video while it is being trimmed
function stepVideo(){
  if (trim.previewing && (video.currentTime >= trim.end - 0.03 || video.ended)){
    trim.previewing = false; video.pause(); video.currentTime = trim.start; $('grTrimPreview').textContent = 'Preview ▶';
  }
  if (source === 'video' && trim.run && (video.currentTime >= trim.run.end - 0.03 || video.ended)){
    trim.run = null; flushWindow(); stopSource();   // the whole 10 seconds are analysed once, as one result
  }
  if (trim.active && !source){
    if (video.readyState >= 2){ pvx.drawImage(video, 0, 0, pv.width, pv.height); }
    trimPaint();
  }
}
$('grSim').addEventListener('click', () => {
  notice(''); closeTrim();
  if (source === 'sim'){ stopSource(); return; }
  stopSource(); simT = 0; source = 'sim'; onSourceStarted();
});
$('grStop').addEventListener('click', stopSource);

/* ---------- fallback tracker: frame differencing (used only when the pose service is offline) ---------- */
const PW = 96, PH = 72;
const proc = document.createElement('canvas'); proc.width = PW; proc.height = PH;
const pctx = proc.getContext('2d', {willReadFrequently:true});
let prevG = new Float32Array(PW*PH), curG = new Float32Array(PW*PH), hasPrev = false, lastDiff = null;
const mask = new Uint8Array(PW*PH);
function trackDiff(){
  pctx.save();
  if (mirror){ pctx.translate(PW,0); pctx.scale(-1,1); }
  pctx.drawImage(video, 0, 0, PW, PH);
  pctx.restore();
  const d = pctx.getImageData(0,0,PW,PH).data;
  for (let i=0;i<PW*PH;i++) curG[i] = d[i*4]*0.3 + d[i*4+1]*0.59 + d[i*4+2]*0.11;
  let cnt=0, sx=0, sy=0, sw=0;
  if (hasPrev){
    for (let y=0;y<PH;y++) for (let x=0;x<PW;x++){
      const i = y*PW+x, df = Math.abs(curG[i]-prevG[i]);
      if (df > 34){ mask[i]=1; cnt++; const w=df*df; sx+=x*w; sy+=y*w; sw+=w; } else mask[i]=0;
    }
  }
  const t = prevG; prevG = curG; curG = t; hasPrev = true;
  const area = cnt/(PW*PH);
  if (cnt > PW*PH*0.004 && area < 0.55 && sw > 0) return {active:true, cx:sx/sw/(PW-1), cy:sy/sw/(PH-1), area};
  return {active:false, area:0};
}

function simulate(dt){
  simT += dt;
  const t = simT, depthT = 0.45 + 0.35*Math.sin(t*0.37);
  const l = {key:'j9',  cx:clamp(0.32 + 0.34*Math.sin(t*1.4 + 0.5), -0.05, 1.05), cy:clamp(0.5 + 0.36*Math.sin(t*1.05), 0, 1)};
  const r = {key:'j10', cx:clamp(0.68 + 0.34*Math.sin(t*1.25 + 2.0), -0.05, 1.05), cy:clamp(0.5 + 0.36*Math.sin(t*0.95 + 1.3), 0, 1)};
  return [l, r].map(s => ({...s, depthT, weight:figMul('hands'), reach:figReach('hands'), hand:true}));
}

// Current motion samples: normalised image positions of the tracked joints
// Between two pose results the joints keep moving at their last speed (for at most 120 ms),
// so the deformation follows the body every frame instead of jumping at each result
function livePose(now){
  const p = latestPose;
  if (!p || !p.detected || !p.points || now - p.time > 700) return null;
  const q = prevPose;
  if (!q || !q.points || p.taken - q.taken < 15 || p.taken - q.taken > 400) return p;
  const ahead = Math.min(0.12, (now - p.time)/1000), span = (p.taken - q.taken)/1000;
  const points = p.points.map((a, i) => {
    const b = q.points[i];
    if (!a || !b) return a;
    return {...a, x:clamp(a.x + (a.x - b.x)/span*ahead, 0, 1), y:clamp(a.y + (a.y - b.y)/span*ahead, 0, 1)};
  });
  return {...p, points};
}
function gatherSamples(now, dt){
  if (person.placed && source){
    const mirrorX = source === 'cam';
    let pose = null;
    if (source === 'sim') pose = simPose(dt);
    else if (poseOnline) pose = livePose(now);
    if (pose) return personSamples(pose, dt, source === 'sim' ? false : mirrorX);
    relaxPerson(dt);
    if (source === 'sim' || poseOnline || !video.videoWidth) return [];
    // no skeleton yet (pose service starting or offline): the moving part of the frame acts as one hand
    // around the placed person, never mapped across the whole home
    const m = lastDiff = trackDiff();
    if (!m.active) return [];
    const local = new THREE.Vector3((m.cx - 0.5)*1.6, clamp(1.8 - m.cy*1.7, 0.05, 2.1), 0.3);
    return [{key:'motion', world:person.group.localToWorld(local), weight:figMul('hands'), reach:figReach('hands'), hand:true}];
  }
  if (source === 'sim'){ simPoseLast = null; return simulate(dt); }
  if (!source || !video.videoWidth) return [];
  if (poseOnline){
    lastDiff = null;
    const p = livePose(now);
    if (!p) return [];
    const box = p.box || [0,0,1,1], depthT = clamp(((box[3] - box[1]) - 0.3)/0.6, 0, 1);
    const out = [];
    for (const {j, w, reach} of activeJoints){
      const q = p.points[j];
      if (!q || (q.confidence ?? 1) < 0.3) continue;
      out.push({key:'j'+j, cx: mirror ? 1 - q.x : q.x, cy:q.y, depthT, weight:w, reach, hand:EXTREMITY.has(j)});
    }
    return out;
  }
  const m = lastDiff = trackDiff();
  if (!m.active) return [];
  return [{key:'motion', cx:m.cx, cy:m.cy, depthT:clamp((m.area - 0.004)/0.1, 0, 1), weight:1, hand:true}];
}

function drawSkeleton2d(p, mirrorX, w, h){
  const X = q => (mirrorX ? 1 - q.x : q.x)*w, Y = q => q.y*h, active = new Set(activeJoints.map(a => a.j));
  pvx.lineCap = 'round'; pvx.lineWidth = 2.2; pvx.strokeStyle = '#fffdf8';
  for (const [a,b] of BONES){ const q = p.points[a], r = p.points[b]; if (!q || !r) continue; pvx.beginPath(); pvx.moveTo(X(q),Y(q)); pvx.lineTo(X(r),Y(r)); pvx.stroke(); }
  p.points.forEach((q,i) => { if (!q) return; pvx.beginPath(); pvx.arc(X(q), Y(q), active.has(i) ? 5 : 2.6, 0, Math.PI*2); pvx.fillStyle = active.has(i) ? '#121416' : '#7a8087'; pvx.fill(); });
}

function drawPreview(now){
  const w = pv.width, h = pv.height;
  if (source === 'sim'){
    const sp = simPoseLast && now - simPoseLast.time < 300 ? simPoseLast : null;
    pvx.fillStyle = '#e3e6e9'; pvx.fillRect(0,0,w,h);
    pvx.strokeStyle = '#cfd3d8'; pvx.lineWidth = 1;
    for (let x=0;x<=w;x+=40){ pvx.beginPath(); pvx.moveTo(x,0); pvx.lineTo(x,h); pvx.stroke(); }
    for (let y=0;y<=h;y+=40){ pvx.beginPath(); pvx.moveTo(0,y); pvx.lineTo(w,y); pvx.stroke(); }
    if (sp) drawSkeleton2d(sp, false, w, h);
  } else if (video.videoWidth){
    pvx.save();
    if (mirror){ pvx.translate(w,0); pvx.scale(-1,1); }
    pvx.drawImage(video, 0, 0, w, h);
    pvx.restore();
    pvx.fillStyle = 'rgba(236,238,241,.25)'; pvx.fillRect(0,0,w,h);
    const p = latestPose;
    if (poseOnline && p && p.detected && p.points && now - p.time < 700){
      drawSkeleton2d(p, mirror, w, h);
    } else if (lastDiff){
      pvx.fillStyle = 'rgba(18,20,22,.45)';
      const cw = w/PW, ch = h/PH;
      for (let i=0;i<PW*PH;i++) if (mask[i]) pvx.fillRect((i%PW)*cw, Math.floor(i/PW)*ch, cw+0.5, ch+0.5);
    }
  }
  pvx.strokeStyle = '#121416'; pvx.lineWidth = 2;
  trackers.forEach(t => {
    if (t.t2d.length < 2 || now - t.lastSeen > 600) return;
    pvx.beginPath();
    t.t2d.forEach((q,i) => { i ? pvx.lineTo(q[0]*w, q[1]*h) : pvx.moveTo(q[0]*w, q[1]*h); });
    pvx.stroke();
  });
}

function trackerLabel(count){
  let text, cls = '';
  if (!source) text = 'NO MOTION SOURCE';
  else if (source === 'sim'){ text = person.placed ? 'SIMULATED PERSON' : 'SIMULATED HANDS'; cls = 'ready'; }
  else if (poseOnline){
    const p = latestPose;
    if (p && p.detected){ text = `YOLO POSE · ${count} JOINT${count === 1 ? '' : 'S'} · ${Math.round(poseFps)} FPS`; cls = 'ready'; }
    else text = 'YOLO POSE · LOOKING FOR A PERSON';
  } else { text = 'MOTION DIFFERENCE · POSE SERVICE OFFLINE'; cls = 'error'; }
  const el = $('grTracker');
  if (el.dataset.text !== text){ el.dataset.text = text; el.className = 'pose-state' + (cls ? ' ' + cls : ''); el.lastChild.textContent = ' ' + text; }
}

/* =====================================================================
   Person: a figure standing at a chosen spot, driven by the pose skeleton.
   Its hands (or arms / whole body) become the force points, so the space is
   pushed at body scale from where the person stands.
   ===================================================================== */
const UP = new THREE.Vector3(0, 1, 0), _d = new THREE.Vector3();
const raycaster = new THREE.Raycaster(), FLOOR_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const POSE_ASPECT = 384/288;   // frames sent to the pose service are 384 × 288
// Standing pose in metres (x to the viewer's right, y up), COCO keypoint order
const REST = [[0,1.6],null,null,null,null,[-0.2,1.42],[0.2,1.42],[-0.25,1.14],[0.25,1.14],[-0.27,0.87],[0.27,0.87],[-0.12,0.95],[0.12,0.95],[-0.13,0.5],[0.13,0.5],[-0.13,0.07],[0.13,0.07]];
const PERSON_JOINTS = [0,5,6,7,8,9,10,11,12,13,14,15,16];
const PERSON_BONES = [[5,7],[7,9],[6,8],[8,10],[5,6],[11,12],[5,11],[6,12],[11,13],[13,15],[12,14],[14,16]];
const person = {placed:false, spot:new THREE.Vector3(), right:new THREE.Vector3(1,0,0), offset:0, hip0:null, room:null,
  group:new THREE.Group(), joints:[], bones:[], cur:[]};
person.group.visible = false;
scene.add(person.group);
(function buildPerson(){
  const mat = new THREE.MeshStandardMaterial({color:0x121416, roughness:0.6});
  // real-life proportions: a 1.6 m figure with a 20 cm head and slim limbs
  const jointGeo = new THREE.SphereGeometry(0.028, 12, 8), headGeo = new THREE.SphereGeometry(0.1, 18, 12);
  const boneGeo = new THREE.CylinderGeometry(0.02, 0.02, 1, 10);
  boneGeo.translate(0, 0.5, 0);   // a unit bone grows from its base along +Y
  for (let i=0;i<17;i++) person.cur.push(REST[i] ? new THREE.Vector3(REST[i][0], REST[i][1], 0) : null);
  PERSON_JOINTS.forEach(i => { const m = new THREE.Mesh(i === 0 ? headGeo : jointGeo, mat); m.castShadow = true; person.group.add(m); person.joints[i] = m; });
  PERSON_BONES.forEach(([a,b]) => { const m = new THREE.Mesh(boneGeo, mat); m.castShadow = true; person.group.add(m); person.bones.push({a, b, m}); });
})();

function layoutPerson(){
  person.group.position.copy(person.spot).addScaledVector(person.right, person.offset);
  person.group.updateMatrixWorld(true);
  PERSON_JOINTS.forEach(i => { person.joints[i].position.copy(person.cur[i]); person.joints[i].scale.setScalar(figure.size[PART_OF[i]] || 1); });
  for (const b of person.bones){
    const p = person.cur[b.a], q = person.cur[b.b];
    _d.subVectors(q, p);
    const len = _d.length() || 1e-3;
    b.m.position.copy(p);
    b.m.quaternion.setFromUnitVectors(UP, _d.divideScalar(len));
    const th = PART_OF[b.a] === 'body' && PART_OF[b.b] === 'body' ? (figure.size.body || 1) : 1;
    b.m.scale.set(th, len, th);
  }
}

// Image keypoints → metres around the hips, scaled so the body is 1.7 m tall
function poseToLocal(pose, mirrorX){
  const box = pose.box || [0,0,1,1];
  const P = i => { const q = pose.points[i]; return q && (q.confidence ?? 1) >= 0.3 ? [(mirrorX ? 1 - q.x : q.x)*POSE_ASPECT, q.y] : null; };
  const hl = P(11), hr = P(12);
  let cx, cy;
  if (hl && hr){ cx = (hl[0] + hr[0])/2; cy = (hl[1] + hr[1])/2; }
  else { const bx = (box[0] + box[2])/2; cx = (mirrorX ? 1 - bx : bx)*POSE_ASPECT; cy = box[1] + (box[3] - box[1])*0.55; }
  const s = 1.7/Math.max(0.15, box[3] - box[1]);
  const pts = [];
  for (const i of PERSON_JOINTS){ const p = P(i); pts[i] = p ? [(p[0] - cx)*s, 0.95 + (cy - p[1])*s] : null; }
  return {pts, hipX:cx*s};
}

function personSamples(pose, dt, mirrorX){
  const {pts, hipX} = poseToLocal(pose, mirrorX);
  if (person.hip0 === null) person.hip0 = hipX;
  const a = 1 - Math.exp(-22*dt);
  for (const i of PERSON_JOINTS){
    const tgt = pts[i] || REST[i], c = person.cur[i];
    c.x += (tgt[0] - c.x)*a; c.y += (tgt[1] - c.y)*a;
  }
  // stepping sideways in front of the camera walks the person across the room
  person.offset += (clamp(hipX - person.hip0, -2.2, 2.2) - person.offset)*a;
  layoutPerson();
  const out = [];
  for (const {j, w, reach} of activeJoints){
    if (!pts[j]) continue;
    out.push({key:'j'+j, world:person.group.localToWorld(person.cur[j].clone()), weight:w, reach, hand:EXTREMITY.has(j)});
  }
  return out;
}
function relaxPerson(dt){
  const a = 1 - Math.exp(-4*dt);
  for (const i of PERSON_JOINTS){ const c = person.cur[i]; c.x += (REST[i][0] - c.x)*a; c.y += (REST[i][1] - c.y)*a; }
  layoutPerson();
}

// A simulated skeleton (image coordinates) for Simulate mode: both arms sweep in wide arcs
let simPoseLast = null;
function simPose(dt){
  simT += dt;
  const t = simT, sway = 0.08*Math.sin(t*0.35), pts = [];
  const set = (i, x, y) => { pts[i] = {x:x + sway, y, confidence:1}; };
  set(0,0.5,0.22); set(5,0.44,0.36); set(6,0.56,0.36); set(11,0.46,0.6); set(12,0.54,0.6);
  set(13,0.46,0.76); set(14,0.54,0.76); set(15,0.46,0.92); set(16,0.54,0.92);
  const arm = (si, ei, wi, side, ph) => {
    const dir = a => [side*Math.sin(a)*0.75, Math.cos(a)];      // a = 0 hangs down, a = PI points up
    const a1 = 0.3 + 2.3*(0.5 + 0.5*Math.sin(t*1.4 + ph)), a2 = a1 + 0.5*Math.sin(t*2.1 + ph);
    const sh = pts[si], d1 = dir(a1), d2 = dir(a2);
    pts[ei] = {x:sh.x + 0.13*d1[0], y:sh.y + 0.13*d1[1], confidence:1};
    pts[wi] = {x:pts[ei].x + 0.12*d2[0], y:pts[ei].y + 0.12*d2[1], confidence:1};
  };
  arm(5, 7, 9, -1, 0); arm(6, 8, 10, 1, 1.9);
  simPoseLast = {detected:true, points:pts, box:[0.36 + sway, 0.14, 0.64 + sway, 0.95], time:performance.now()};
  return simPoseLast;
}

function roomAt(x, z){ return current ? current.rooms.find(r => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) : null; }
let placing = false;
function setPlacing(on){
  placing = on;
  $('grPlace').classList.toggle('on', on);
  renderer.domElement.style.cursor = on ? 'crosshair' : '';
  if (on) stageMsg('CLICK ON THE FLOOR TO PLACE THE PERSON');
  else stageMsg(chosen && !source ? 'START A MOTION SOURCE TO SHAPE THE HOME' : '');
}
function placePerson(hit, room){
  person.spot.set(hit.x, 0, hit.z);
  // face the viewer: the person's right-hand side (local +x) is the viewer's right
  const f = new THREE.Vector3(camera.position.x - hit.x, 0, camera.position.z - hit.z);
  if (f.lengthSq() < 1e-6) f.set(0, 0, 1);
  f.normalize();
  person.group.rotation.y = Math.atan2(f.x, f.z);
  person.right.set(f.z, 0, -f.x);
  person.offset = 0; person.hip0 = null; person.room = room; person.placed = true;
  for (const i of PERSON_JOINTS) person.cur[i].set(REST[i][0], REST[i][1], 0);
  person.group.visible = true;
  layoutPerson();
  clearTrackers();
  setPlacing(false);
  $('grPlace').textContent = 'Move the person';
  $('grUnplace').hidden = false;
  $('grPlaceHelp').textContent = `Standing in ${room.name} (${((room.x1-room.x0)*(room.z1-room.z0)).toFixed(1)} m²). Start a motion source and move your arms; step sideways to walk.`;
}
function removePerson(){
  person.placed = false; person.group.visible = false;
  clearTrackers();
  $('grPlace').textContent = 'Choose a spot';
  $('grUnplace').hidden = true;
  $('grPlaceHelp').textContent = 'Click on the floor in the 3D view to stand a person there. Your movement then drives its arms, and its hands push the space.';
}
$('grPlace').addEventListener('click', () => {
  if (!chosen){ notice('Choose a floor plan first, then pick a spot for the person.'); return; }
  notice(''); setPlacing(!placing);
});
$('grUnplace').addEventListener('click', removePerson);
let downXY = null;
stage.addEventListener('pointerdown', e => { downXY = [e.clientX, e.clientY]; });
stage.addEventListener('pointerup', e => {
  if (!placing || !downXY || Math.hypot(e.clientX - downXY[0], e.clientY - downXY[1]) > 6) return;
  const r = stage.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - r.left)/r.width)*2 - 1, -((e.clientY - r.top)/r.height)*2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(FLOOR_PLANE, hit)) return;
  const room = roomAt(hit.x + OX, hit.z + OZ);
  if (!room){ stageMsg('PICK A SPOT INSIDE THE FLAT'); return; }
  placePerson(hit, room);
});

/* =====================================================================
   Archive match: the movement (pose + video frames) is compared with the
   archive's motion clips every few seconds. The matched photo's colour is
   painted onto the room around the spot, and its linked GLB furniture is
   placed there as a deformable white model.
   ===================================================================== */
const KIN_KEYS = ['avg_velocity','avg_elevation','avg_hand_span','vertical_ratio'];
const MATCH_WINDOW = 4000, MATCH_MAX = 12;
const ROOM_PATTERNS = {living:/LIVING|LOUNGE/, kitchen:/KITCHEN|DINING/, bed:/BED/, bath:/BATH/, hall:/HALL|ENTR/,
  corridor:/HALL|CORRIDOR|ENTR/, study:/STUDY|OFFICE|WORK/, utility:/LAUNDRY|UTILITY/};
const archive = {on:true, motions:null, rooms:[], loading:false, offline:false, rows:[], winStart:0, busy:false,
  used:new Set(), recent:[], items:[], ghost:null, prevGray:null, prevC:null, lastRow:0, n:0,
  traj:{img:{}, plan:{}, skel:null, pose:null}, lastTraj:0, lastError:'', grown:{}, roomPal:{}};
const kinCanvas = document.createElement('canvas'); kinCanvas.width = 64; kinCanvas.height = 48;
const kinCtx = kinCanvas.getContext('2d', {willReadFrequently:true});
const assetUrl = p => '/asset/ikea/' + String(p || '').split('/').map(encodeURIComponent).join('/');
const tagsEl = $('grTags');
let tagItems = [];
const pulses = [];

async function getJSON(url){ const r = await fetch(url, {signal:AbortSignal.timeout(5000)}); if (!r.ok) throw Error(url + ' ' + r.status); return r.json(); }
async function postJSON(url, body){
  const r = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body), signal:AbortSignal.timeout(15000)});
  const d = await r.json(); if (!r.ok || d.error) throw Error(d.error || url + ' ' + r.status); return d;
}
async function loadArchive(){
  if (archive.motions || archive.loading) return;
  archive.loading = true;
  try {
    const [cat, sum] = await Promise.all([getJSON('/api/motion/catalog'), getJSON('/api/summary').catch(() => ({}))]);
    archive.motions = (cat.items || []).filter(m => m.signature);
    archive.rooms = Object.keys(sum.room_counts || {});
    archive.offline = !archive.motions.length;
  } catch(e){ archive.offline = true; }
  finally { archive.loading = false; }
}

// One kinematic row, measured the same way as the archive's own clips (frame difference, 64 x 48)
function kinFromVideo(){
  if (!video.videoWidth) return null;
  kinCtx.drawImage(video, 0, 0, 64, 48);
  const d = kinCtx.getImageData(0, 0, 64, 48).data, gray = new Uint8Array(64*48);
  for (let p=0,j=0;p<d.length;p+=4,j++) gray[j] = Math.round(0.299*d[p] + 0.587*d[p+1] + 0.114*d[p+2]);
  const prev = archive.prevGray; archive.prevGray = gray; if (!prev) return null;
  let wsum=0, dsum=0, minX=64, maxX=-1, wx=0, wy=0, cnt=0;
  for (let y=0;y<48;y++) for (let x=0;x<64;x++){
    const i = y*64+x, df = Math.abs(gray[i]-prev[i]); if (df < 24) continue;
    const w = df-23; wsum+=w; dsum+=df; wx+=x*w; wy+=y*w; cnt++; minX=Math.min(minX,x); maxX=Math.max(maxX,x);
  }
  if (cnt < 7){ archive.prevC = null; return null; }
  const c = [wx/wsum/63, wy/wsum/47], pc = archive.prevC; archive.prevC = c;
  const dx = pc ? Math.abs(c[0]-pc[0]) : 0, dy = pc ? Math.abs(c[1]-pc[1]) : 0;
  return {avg_velocity:clamp((cnt/(64*48))*(dsum/cnt/255)*14, 0, 1), avg_elevation:clamp(0.55 - c[1]*1.1, -0.55, 0.55),
    avg_hand_span:0.30 + clamp((maxX-minX)/63, 0, 1)*1.15, vertical_ratio:dx+dy > 0.002 ? dy/(dx+dy) : 0.5};
}
// Simulation has no video, so the row is measured from the simulated hands
// Same measures as the motion catalogue builder (YOLO pose, wrists relative to the shoulders,
// everything divided by the shoulder width, speed per 0.2 s), so live movement and archive clips are comparable
function kinFromPose(p, now){
  if (!p || !p.points) return null;
  const P = i => { const q = p.points[i]; return q && (q.confidence ?? 1) >= 0.25 ? [q.x*POSE_ASPECT, q.y] : null; };
  const ls = P(5), rs = P(6), lw = P(9), rw = P(10);
  if (!ls || !rs) return null;
  const bs = Math.max(0.02, Math.hypot(ls[0] - rs[0], ls[1] - rs[1])), refY = (ls[1] + rs[1])/2;
  const ws = [lw, rw].filter(Boolean);
  if (!ws.length) return null;
  const row = {avg_elevation:(refY - ws.reduce((a, w) => a + w[1], 0)/ws.length)/bs};
  let cur;
  if (ws.length === 2){
    row.avg_hand_span = Math.hypot(lw[0] - rw[0], lw[1] - rw[1])/bs;
    row.symmetry_score = 1 - Math.min(1, Math.abs(lw[1] - rw[1])/bs);
    cur = [(lw[0] + rw[0])/2, (lw[1] + rw[1])/2];
  } else cur = ws[0];
  const prev = archive.prevW;
  archive.prevW = {p:cur, t:now};
  if (prev && now - prev.t < 1000){
    const dx = Math.abs(cur[0] - prev.p[0]), dy = Math.abs(cur[1] - prev.p[1]);
    row.avg_velocity = Math.hypot(dx, dy)/bs*(200/Math.max(50, now - prev.t));
    row.vertical_ratio = dy/(dx + dy + 1e-5);
  }
  return row;
}
// averages rows where some measures may be missing (as the builder does, with its defaults)
function averageRows(rows){
  const def = {avg_elevation:0, avg_hand_span:0.65, avg_velocity:0.12, vertical_ratio:0.5, symmetry_score:0.6}, sig = {};
  for (const k of Object.keys(def)){
    const v = rows.map(r => r[k]).filter(x => Number.isFinite(x));
    sig[k] = v.length ? v.reduce((a, b) => a + b, 0)/v.length : def[k];
  }
  return sig;
}
function kinFromHands(samples){
  let hs;
  if (simPoseLast && simPoseLast.points) hs = [simPoseLast.points[9], simPoseLast.points[10]].filter(Boolean).map(q => ({cx:q.x, cy:q.y}));
  else hs = samples.filter(s => s.cx !== undefined);
  if (!hs.length) return null;
  const c = [hs.reduce((a,s) => a + s.cx, 0)/hs.length, hs.reduce((a,s) => a + s.cy, 0)/hs.length];
  const pc = archive.prevC; archive.prevC = c;
  const dx = pc ? Math.abs(c[0]-pc[0]) : 0, dy = pc ? Math.abs(c[1]-pc[1]) : 0;
  const span = hs.length > 1 ? Math.abs(hs[0].cx - hs[1].cx) : 0.2;
  return {avg_velocity:clamp((dx+dy)*6, 0, 1), avg_elevation:clamp(0.55 - c[1]*1.1, -0.55, 0.55),
    avg_hand_span:0.30 + clamp(span, 0, 1)*1.15, vertical_ratio:dx+dy > 0.002 ? dy/(dx+dy) : 0.5};
}

function nearestMotion(sig){
  const ms = archive.motions, ranges = {};
  for (const k of KIN_KEYS){
    const vals = ms.map(m => Number(m.signature[k])).filter(Number.isFinite);
    ranges[k] = {min:Math.min(...vals, sig[k]), max:Math.max(...vals, sig[k])};
  }
  const norm = (v, k) => { const r = ranges[k], s = r.max - r.min; return s < 1e-9 ? 0 : clamp((Number(v) - r.min)/s, 0, 1); };
  let best = null;
  for (const m of ms){
    let sum = 0;
    for (const k of KIN_KEYS){ const dd = norm(sig[k], k) - norm(m.signature[k] ?? 0, k); sum += dd*dd; }
    const dist = Math.sqrt(sum) + (archive.recent.includes(m.id) ? 0.22 : 0);
    if (!best || dist < best.distance) best = {motion:m, distance:dist};
  }
  best.similarity = clamp(100*Math.exp(-best.distance), 0, 100);
  return best;
}
function catalogueRoom(room, motion){
  const re = room && ROOM_PATTERNS[room.type];
  const hit = re && archive.rooms.find(r => re.test(String(r).toUpperCase()));
  return hit || motion.matched_room || motion.room || '';
}

// Where the match lands: the most active hand, else the person, else the middle of the living room (plan coords)
function matchSpot(){
  let p = null, best = 0;
  trackers.forEach(t => { if (t.hand && t.alpha > 0.3 && t.alpha > best){ best = t.alpha; p = t.pos; } });
  let x, z;
  if (p){ x = p.x + OX; z = p.z + OZ; }
  else if (person.placed){ x = person.group.position.x + OX; z = person.group.position.z + OZ; }
  else { const r = current.rooms.find(r => r.type === 'living') || current.rooms[0]; x = (r.x0+r.x1)/2; z = (r.z0+r.z1)/2; }
  let room = roomAt(x, z);
  if (!room){
    let bd = Infinity;
    for (const r of current.rooms){ const cx = clamp(x, r.x0, r.x1), cz = clamp(z, r.z0, r.z1), d = (cx-x)**2 + (cz-z)**2; if (d < bd){ bd = d; room = r; } }
  }
  const m = 0.4, fit = (v, a, b) => a + m > b - m ? (a+b)/2 : clamp(v, a + m, b - m);
  x = fit(x, room.x0, room.x1); z = fit(z, room.z0, room.z1);
  // step aside from earlier matches in the same spot
  for (let k=0;k<8 && archive.items.some(it => (it.x-x)**2 + (it.z-z)**2 < 0.64);k++){
    const a = k*2.4; x = fit(x + Math.cos(a)*0.8, room.x0, room.x1); z = fit(z + Math.sin(a)*0.8, room.z0, room.z1);
  }
  return {x, z, room};
}

function loadImage(url){ return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; }); }

function unpaintAll(){
  if (slabs[0]){ slabs[0].tcol.set(slabs[0].origCol); slabs[0].fading = true; }
  for (const w of walls){ fill(w.tcol, w.bc, w.n); w.fading = true; }
}
// colours glide to their new value over about a second instead of jumping
function stepPaint(dt){
  const k = 1 - Math.exp(-3.2*dt);
  const step = (rec, cur) => {
    if (!rec.fading) return;
    const t = rec.tcol; let far = false;
    for (let i=0;i<cur.length;i++){ const d = t[i] - cur[i]; if (Math.abs(d) > 0.002){ cur[i] += d*k; far = true; } else cur[i] = t[i]; }
    rec.fading = far; rec.dirty = true;
  };
  if (slabs[0]) step(slabs[0], slabs[0].baseCol);
  for (const w of walls) step(w, w.bcol);
}

const gltfLoader = THREE.GLTFLoader ? new THREE.GLTFLoader() : null;
/* ---------- furniture transformation ----------
   After each movement the white furniture nearest the spot changes shape:
   the matched photo's furniture gives the form (an envelope sampled from its GLB) and the colour,
   and the mood read from the pose shapes it further (relaxed: soft and puffy, energetic: sharp,
   reaching up: tall, open arms: wide and low). */
const MOODS = {
  relaxed:  {label:'Relaxed',     effect:'soft and puffy'},
  energetic:{label:'Energetic',   effect:'sharp and angular'},
  reaching: {label:'Reaching up', effect:'tall and slender'},
  open:     {label:'Open arms',   effect:'wide and low'},
  calm:     {label:'Calm',        effect:"the photo's form"}
};
function normSig(sig, k){
  const ms = archive.motions;
  if (ms && ms.length){
    const vals = ms.map(m => Number(m.signature[k])).filter(Number.isFinite), lo = Math.min(...vals), hi = Math.max(...vals);
    return hi - lo < 1e-9 ? 0.5 : clamp((sig[k] - lo)/(hi - lo), 0, 1);
  }
  const R = {avg_velocity:[0, 0.4], avg_elevation:[-0.55, 0.55], avg_hand_span:[0.3, 1.45], vertical_ratio:[0, 1]}[k];
  return clamp((sig[k] - R[0])/(R[1] - R[0]), 0, 1);
}
// Reads the mood from the movement energy and the pose over the window
function readMood(sig, tr){
  const e = normSig(sig, 'avg_velocity'), ps = tr.pose;
  const up = ps && ps.n ? ps.elev/ps.n > 0.12 : normSig(sig, 'avg_elevation') > 0.65;
  const open = ps && ps.n ? ps.spread/ps.n > 2.3 : normSig(sig, 'avg_hand_span') > 0.7;
  const slump = ps && ps.n ? ps.slump/ps.n < 0.1 : false;
  if ((e < 0.35 && !up) || slump) return 'relaxed';
  if (e > 0.65) return 'energetic';
  if (up) return 'reaching';
  if (open) return 'open';
  return 'calm';
}
function accumulatePose(tr, pts){
  const P = i => pts[i];
  if (!P(5) || !P(6)) return;
  const sy = (P(5).y + P(6).y)/2, sw = Math.max(0.02, Math.abs(P(5).x - P(6).x));
  const hy = P(11) && P(12) ? (P(11).y + P(12).y)/2 : sy + 0.3, bh = Math.max(0.08, hy - sy);
  const ps = tr.pose = tr.pose || {n:0, elev:0, spread:0, slump:0};
  const ws = [P(9), P(10)].filter(Boolean);
  if (!ws.length) return;
  ps.n++;
  ps.elev += ws.reduce((a, w) => a + (sy - w.y)/bh, 0)/ws.length;
  ps.spread += ws.length === 2 ? Math.abs(ws[0].x - ws[1].x)/sw : 1;
  ps.slump += P(0) ? (sy - P(0).y)/bh : 0.3;
}

// Envelope of a GLB: the largest normalised radius in each direction (24 x 12 bins)
const ENV_AZ = 24, ENV_EL = 12;
function loadEnvelope(url){
  return new Promise(resolve => {
    if (!gltfLoader) return resolve(null);
    gltfLoader.load(url, gltf => {
      const root = gltf.scene; root.updateMatrixWorld(true);
      const pts = [];
      root.traverse(o => {
        if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
        const a = o.geometry.attributes.position.array, n = a.length/3, step = Math.max(1, Math.floor(n/6000));
        const e = o.matrixWorld && o.matrixWorld.elements;
        for (let i=0;i<n;i+=step){
          const x = a[i*3], y = a[i*3+1], z = a[i*3+2];
          pts.push(e ? [e[0]*x + e[4]*y + e[8]*z + e[12], e[1]*x + e[5]*y + e[9]*z + e[13], e[2]*x + e[6]*y + e[10]*z + e[14]] : [x, y, z]);
        }
      });
      if (pts.length < 8) return resolve(null);
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (const p of pts) for (let k=0;k<3;k++){ mn[k] = Math.min(mn[k], p[k]); mx[k] = Math.max(mx[k], p[k]); }
      const c = mn.map((v,k) => (v + mx[k])/2), half = mn.map((v,k) => Math.max(1e-3, (mx[k] - v)/2));
      const bins = new Float32Array(ENV_AZ*ENV_EL);
      for (const p of pts){
        const q = [0,1,2].map(k => (p[k] - c[k])/half[k]), L = Math.hypot(...q);
        if (L < 1e-6) continue;
        const b = envBin(q[0]/L, q[1]/L, q[2]/L); if (L > bins[b]) bins[b] = L;
      }
      for (let pass=0;pass<4;pass++) for (let i=0;i<bins.length;i++) if (!bins[i]){
        const a = i % ENV_AZ, el = Math.floor(i/ENV_AZ), nb = [];
        for (const [da, de] of [[1,0],[-1,0],[0,1],[0,-1]]){ const e2 = el + de; if (e2 < 0 || e2 >= ENV_EL) continue; const v = bins[e2*ENV_AZ + (a + da + ENV_AZ) % ENV_AZ]; if (v) nb.push(v); }
        if (nb.length) bins[i] = nb.reduce((s,v) => s + v, 0)/nb.length;
      }
      for (let i=0;i<bins.length;i++) if (!bins[i]) bins[i] = 1;
      resolve({half, bins});
    }, undefined, () => resolve(null));
  });
}
function envBin(dx, dy, dz){
  const az = Math.floor(((Math.atan2(dz, dx) + Math.PI)/(2*Math.PI))*ENV_AZ) % ENV_AZ;
  const el = clamp(Math.floor(((Math.asin(clamp(dy, -1, 1)) + Math.PI/2)/Math.PI)*ENV_EL), 0, ENV_EL - 1);
  return el*ENV_AZ + az;
}

function objBox(arr, n){
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i=0;i<n;i++) for (let k=0;k<3;k++){ const v = arr[i*3+k]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
  return {mn, mx};
}
// The furniture piece nearest the spot plus the parts touching it (a sofa is several boxes)
function furnitureCluster(gx, gz){
  const cand = objs.filter(o => !o.archive).map(o => { const bb = objBox(o.base, o.n); return {o, bb, thin:bb.mx[1] - bb.mn[1] < 0.03}; }).filter(c => !c.thin);
  if (!cand.length) return [];
  const dist = c => Math.hypot((c.bb.mn[0] + c.bb.mx[0])/2 - gx, (c.bb.mn[2] + c.bb.mx[2])/2 - gz);
  const fresh = cand.filter(c => !c.o.morphed);
  let seed = (fresh.length ? fresh : cand).reduce((a, b) => dist(a) < dist(b) ? a : b);
  if (dist(seed) > 3) seed = cand.reduce((a, b) => dist(a) < dist(b) ? a : b);
  const touch = (a, b) => a.bb.mn[0] - 0.05 <= b.bb.mx[0] && b.bb.mn[0] - 0.05 <= a.bb.mx[0] && a.bb.mn[2] - 0.05 <= b.bb.mx[2] && b.bb.mn[2] - 0.05 <= a.bb.mx[2] && a.bb.mn[1] - 0.05 <= b.bb.mx[1] && b.bb.mn[1] - 0.05 <= a.bb.mx[1];
  const out = [seed], left = cand.filter(c => c !== seed);
  for (let i=0;i<out.length;i++) for (let j=left.length-1;j>=0;j--) if (touch(out[i], left[j]) && out.length < 12){ out.push(left[j]); left.splice(j, 1); }
  return out;
}

const morphs = [];
// Computes each part's target shape and starts a smooth transformation towards it
function transformFurniture(gx, gz, env, mood, colour){
  const cl = furnitureCluster(gx, gz);
  if (!cl.length) return null;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const c of cl) for (let k=0;k<3;k++){ mn[k] = Math.min(mn[k], c.bb.mn[k]); mx[k] = Math.max(mx[k], c.bb.mx[k]); }
  const c0 = mn.map((v,k) => (v + mx[k])/2), h = mn.map((v,k) => Math.max(0.05, (mx[k] - v)/2)), onFloor = mn[1] < 0.03;
  let ht = h.slice();
  if (env){ const s = Math.max(h[0], h[2])/Math.max(env.half[0], env.half[2]); ht = env.half.map(v => v*s); }
  const sc = {relaxed:[1.1, 0.9, 1.12], energetic:[1.04, 1.04, 1.04], reaching:[0.85, 1.25, 0.85], open:[1.2, 0.8, 1.2], calm:[1, 1, 1]}[mood];
  // the new form stays within 1.3x the original piece's size, so the photo's furniture cannot swallow the room
  ht = ht.map((v,k) => Math.min(v*sc[k], h[k]*1.3));
  const ct = [c0[0], onFloor ? ht[1] : c0[1], c0[2]];
  const recs = [];
  // the plan's own furniture keeps its form: it only grows or shrinks a little with the mood (at most about 10 %)
  const mild = sc.map(v => 1 + clamp((v - 1)*0.4, -0.1, 0.1));
  for (const {o} of cl){
    const b = o.base, to = new Float32Array(o.n*3);
    if (!o.grown){
      const src = o.orig || b;   // always measured from the original shape, so repeated movements do not add up
      const lo = onFloor ? mn[1] : c0[1];
      for (let i=0;i<o.n;i++){
        to[i*3]   = c0[0] + (src[i*3]   - c0[0])*mild[0];
        to[i*3+1] = lo    + (src[i*3+1] - lo)*mild[1];
        to[i*3+2] = c0[2] + (src[i*3+2] - c0[2])*mild[2];
      }
      if (!o.orig) o.orig = o.base.slice();
      if (!o.origBc) o.origBc = o.bc.clone();
      recs.push({o, from:o.base.slice(), to, bc0:o.bc.clone(), bc1:o.bc.clone()});
      o.morphed = true;
      continue;
    }
    // stage 1: the cluster takes the photo furniture's envelope (or keeps its own shape) at the new size
    for (let i=0;i<o.n;i++){
      const q = [0,1,2].map(k => (b[i*3+k] - c0[k])/h[k]);
      let p = q;
      if (env){ const L = Math.hypot(...q) || 1e-6, d = q.map(v => v/L), r = env.bins[envBin(d[0], d[1], d[2])]; p = d.map(v => v*r); }
      for (let k=0;k<3;k++) to[i*3+k] = ct[k] + p[k]*ht[k];
    }
    // stage 2: the mood shapes every part about its own centre
    if (mood === 'relaxed' || mood === 'energetic'){
      const bb = objBox(to, o.n), pc = bb.mn.map((v,k) => (v + bb.mx[k])/2), ph = bb.mn.map((v,k) => Math.max(0.01, (bb.mx[k] - v)/2));
      for (let i=0;i<o.n;i++){
        const q = [0,1,2].map(k => (to[i*3+k] - pc[k])/ph[k]);
        let p;
        if (mood === 'relaxed'){
          // box -> cushion: round the corners off and swell the middle
          const L2 = Math.hypot(...q) || 1e-6, Li = Math.max(...q.map(Math.abs)), rd = q.map(v => v*Li/L2*1.12);
          const bulge = 1 + 0.08*(1 - Math.min(1, Math.abs(q[1])));
          p = q.map((v,k) => (v + (rd[k] - v)*0.8)*(k === 1 ? 1 : bulge));
        } else {
          // corners pulled out and a ring of spikes
          const az = Math.atan2(q[2], q[0]), spike = 1 + 0.15*Math.pow(Math.max(0, Math.cos(6*az)), 6);
          p = q.map((v,k) => Math.sign(v)*Math.pow(Math.abs(v), 0.55)*(k === 1 ? 1 : spike));
        }
        for (let k=0;k<3;k++) to[i*3+k] = pc[k] + p[k]*ph[k];
      }
    }
    if (onFloor){ let lo = Infinity; for (let i=0;i<o.n;i++) lo = Math.min(lo, to[i*3+1]); if (lo < 0) for (let i=0;i<o.n;i++) to[i*3+1] -= lo; }
    if (!o.orig) o.orig = o.base.slice();
    if (!o.origBc) o.origBc = o.bc.clone();
    const bc1 = o.bc.clone();   // furniture keeps its colour: the plan's own stays white, new pieces stay blue
    recs.push({o, from:o.base.slice(), to, bc0:o.bc.clone(), bc1});
    o.morphed = true;
  }
  morphs.push({recs, t:0, dur:1.4});
  return {x:c0[0] + OX, z:c0[2] + OZ, parts:cl.length};
}
function stepMorphs(dt){
  for (let m=morphs.length-1;m>=0;m--){
    const mo = morphs[m]; mo.t += dt;
    const u = Math.min(1, mo.t/mo.dur), k = u*u*(3 - 2*u);
    for (const r of mo.recs){
      const b = r.o.base;
      if (r.to) for (let i=0;i<b.length;i++) b[i] = r.from[i] + (r.to[i] - r.from[i])*k;
      r.o.bc.copy(r.bc0).lerp(r.bc1, k);
      r.o.dirty = true;
      if (u >= 1 && r.o.target === r.to) r.o.target = null;
      if (u >= 1 && r.to){ r.o.geo.computeBoundingSphere(); r.o.center = r.o.geo.boundingSphere.center.clone(); r.o.radius = r.o.geo.boundingSphere.radius + 0.3; }
    }
    if (u >= 1) morphs.splice(m, 1);
  }
}
function restoreFurniture(){
  morphs.length = 0;
  for (const o of objs) if (o.orig){
    o.base.set(o.orig); if (o.origBc) o.bc.copy(o.origBc); o.morphed = false; o.dirty = true;
    o.orig = null; o.origBc = null;
  }
  removeGrown();
}

/* ---------- photo palette: wall, floor and furniture colours read from separate parts of the photo ---------- */
// labels from yolo_object_analysis.json, folded into one name per furniture type
const LABEL_ALIAS = {sofa:'couch', couch:'couch', armchair:'armchair', 'arm chair':'armchair', chair:'chair', stool:'stool', bench:'bench',
  bed:'bed', 'dining table':'dining table', desk:'dining table', table:'table', 'coffee table':'table', 'side table':'table',
  nightstand:'nightstand', 'bedside table':'nightstand', cabinet:'cabinet', sideboard:'cabinet', dresser:'cabinet', drawer:'cabinet',
  shelf:'shelf', bookshelf:'shelf', bookcase:'shelf', book:'shelf', wardrobe:'wardrobe', closet:'wardrobe',
  carpet:'carpet', rug:'carpet', lamp:'lamp', 'floor lamp':'lamp', 'potted plant':'potted plant', plant:'potted plant',
  tv:'tv', television:'tv', 'tv monitor':'tv', toilet:'toilet', sink:'sink', refrigerator:'refrigerator', fridge:'refrigerator',
  oven:'oven', stove:'oven', microwave:'microwave'};
const canon = s => LABEL_ALIAS[String(s || '').toLowerCase().trim()] || null;
function detBox(d, iw, ih){
  // bbox_norm in yolo_object_analysis.json is [centre x, centre y, width, height], normalised
  let a = d.bbox_norm || d.box || d.bbox || d.xyxy || d.xyxyn || d.xywh || d.xywhn;
  if (!Array.isArray(a) || a.length !== 4) return null;
  a = a.map(Number);
  if (d.bbox_norm || d.xywh || d.xywhn) a = [a[0] - a[2]/2, a[1] - a[3]/2, a[0] + a[2]/2, a[1] + a[3]/2];
  if (Math.max(...a) > 1.01) a = [a[0]/iw, a[1]/ih, a[2]/iw, a[3]/ih];
  return a.map(v => clamp(v, 0, 1));
}
function photoPalette(img, detections){
  const S = 64, c = document.createElement('canvas'); c.width = S; c.height = S;
  const x = c.getContext('2d', {willReadFrequently:true}); x.drawImage(img, 0, 0, S, S);
  const d = x.getImageData(0, 0, S, S).data;
  // the most common colour in a region; sat > 0 favours saturated colours, avoid pushes away from given colours
  const mode = (x0, y0, x1, y1, sat, avoid) => {
    const bins = new Map();
    for (let y=Math.floor(y0*S);y<Math.ceil(y1*S);y++) for (let xx=Math.floor(x0*S);xx<Math.ceil(x1*S);xx++){
      const i = (y*S + xx)*4, r = d[i], g = d[i+1], b = d[i+2], mx = Math.max(r,g,b), mn = Math.min(r,g,b);
      if (mx < 30) continue;
      let w = 1 + sat*(mx - mn)/mx;
      if (avoid) for (const a of avoid) if (Math.abs(r/255 - a.r) + Math.abs(g/255 - a.g) + Math.abs(b/255 - a.b) < 0.25) w *= 0.15;
      const key = (r>>5)<<6 | (g>>5)<<3 | (b>>5), e = bins.get(key) || {w:0, r:0, g:0, b:0};
      e.w += w; e.r += r*w; e.g += g*w; e.b += b*w; bins.set(key, e);
    }
    let top = null; bins.forEach(e => { if (!top || e.w > top.w) top = e; });
    return top ? new THREE.Color(top.r/top.w/255, top.g/top.w/255, top.b/top.w/255) : null;
  };
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const rgba = det => Array.isArray(det.color_rgba) && det.color_rgba.length >= 3 ? new THREE.Color(+det.color_rgba[0], +det.color_rgba[1], +det.color_rgba[2]) : null;
  const named = name => (detections || []).find(dd => String(dd.label || '').toLowerCase() === name);
  const wall = (named('wall') && rgba(named('wall'))) || mode(0, 0, 1, 0.42, 0, null) || new THREE.Color('#ecebe7');
  const floor = (named('floor') && rgba(named('floor'))) || mode(0, 0.84, 1, 1, 0, null) || new THREE.Color('#d9d2c6');
  // one colour per furniture type: sampled inside its box (sharper than the stored average), else color_rgba
  const byLabel = {}, area = {};
  for (const det of detections || []){
    const lab = canon(det.label || det.name); if (!lab || byLabel[lab]) continue;
    const bx = detBox(det, iw, ih);
    let col = null;
    if (bx){ const mx = (bx[2] - bx[0])*0.2, my = (bx[3] - bx[1])*0.2; col = mode(bx[0] + mx, bx[1] + my, bx[2] - mx, bx[3] - my, 1.5, [wall, floor]); }
    col = col || rgba(det);
    if (!col) continue;
    byLabel[lab] = col; area[lab] = bx ? (bx[2] - bx[0])*(bx[3] - bx[1]) : 0;
  }
  // the room's main furniture colour comes from the largest piece of furniture in the photo
  const main = Object.keys(byLabel).filter(k => k !== 'carpet').sort((a, b) => area[b] - area[a])[0];
  const furniture = (main && byLabel[main]) || mode(0.15, 0.45, 0.85, 0.85, 1.5, [wall, floor]) || new THREE.Color('#b9b2a6');
  // calm walls and floors, clear luminous furniture glass
  for (const k of Object.keys(byLabel)) byLabel[k] = glassTint(byLabel[k]);
  return {wall:wallTone(wall), floor:floorTone(floor), furniture:glassTint(furniture), byLabel};
}

// Walls, floor and furniture of one room each take their own colour from the photo
function paintRoom(room, pal){
  const inR = (x, z, m) => x >= room.x0 - OX - m && x <= room.x1 - OX + m && z >= room.z0 - OZ - m && z <= room.z1 - OZ + m;
  const set = (arr, i, c, f) => { arr[i*3] += (c.r - arr[i*3])*f; arr[i*3+1] += (c.g - arr[i*3+1])*f; arr[i*3+2] += (c.b - arr[i*3+2])*f; };
  const floor = slabs[0];
  if (floor){ const b = floor.base; for (let i=0;i<floor.n;i++) if (inR(b[i*3], b[i*3+2], 0.001)) set(floor.tcol, i, pal.floor, 1); floor.fading = true; }
  // whole wall faces that look into the room take one even colour; top and end faces stay neutral,
  // so there are no half-painted stripes or blotches where two colours meet
  for (const w of walls){
    let hit = false;
    for (const f of w.faces){
      if (Math.abs(f.ny) > 0.5 || Math.abs(f.nx*w.nrm[0] + f.nz*w.nrm[1]) < 0.5) continue;
      if (!inR(f.cx + f.nx*0.06, f.cz + f.nz*0.06, 0)) continue;
      for (let v=f.v0;v<=f.v1;v++) set(w.tcol, v, pal.wall, 1);
      hit = true;
    }
    if (hit) w.fading = true;
  }
  // furniture is not repainted: the plan's own pieces stay solid white
}
function recolour(o, colour){
  if (!o.origBc){ o.origBc = o.bc.clone(); }
  if (!o.orig) o.orig = o.base.slice();
  const lum = c => 0.299*c.r + 0.587*c.g + 0.114*c.b;
  // darker white-model parts (legs, frames) stay a little darker than the main colour
  const t = colour.clone().multiplyScalar(clamp(0.8 + (lum(o.origBc) - 0.86)*2.5, 0.7, 1.05));
  morphs.push({recs:[{o, from:null, to:null, bc0:o.bc.clone(), bc1:t}], t:0, dur:1.2});
}

/* ---------- furniture that appears in the photo but not in the room grows in ---------- */
const ROOM_HAS = {
  living:['couch','armchair','tv','cabinet','potted plant','table','carpet','lamp'], kitchen:['refrigerator','cabinet','dining table','chair'],
  bed:['bed','nightstand','wardrobe','carpet','lamp'], bath:['toilet','sink','cabinet'], study:['dining table','chair','shelf','potted plant'],
  utility:['cabinet','shelf'], hall:['bench','lamp'], corridor:['carpet']
};
// Local recipes: u runs across the front, v points away from the back; y is the bottom of each part
function recipe(label, c){
  const b = (w,h,d,u,y,v) => ({t:'box', s:[w,h,d], p:[u, y + h/2, v], c});
  const cy = (rb,h,u,y,v,rt) => ({t:'cyl', s:[rb,h,rt ?? rb], p:[u, y + h/2, v], c});
  const sp = (r,u,y,v) => ({t:'sph', s:[r], p:[u, y + r, v], c});
  switch (label){
    case 'couch': return {W:1.9, D:0.9, parts:[b(1.9,0.42,0.9,0,0,0), b(1.9,0.45,0.2,0,0.42,-0.35), b(0.2,0.62,0.9,-0.85,0,0), b(0.2,0.62,0.9,0.85,0,0)]};
    case 'chair': return {W:0.5, D:0.5, parts:[b(0.46,0.05,0.46,0,0.43,0), b(0.46,0.45,0.05,0,0.48,-0.2), ...[[-0.2,-0.2],[0.2,-0.2],[-0.2,0.2],[0.2,0.2]].map(([u,v]) => b(0.04,0.43,0.04,u,0,v))]};
    case 'bed': return {W:1.5, D:2.05, parts:[b(1.4,0.3,2,0,0,0), b(1.3,0.22,1.9,0,0.3,0.02), b(1.5,0.95,0.08,0,0,-1.0)]};
    case 'dining table': return {W:1.4, D:0.8, parts:[b(1.4,0.04,0.8,0,0.72,0), ...[[-0.62,-0.32],[0.62,-0.32],[-0.62,0.32],[0.62,0.32]].map(([u,v]) => b(0.05,0.72,0.05,u,0,v))]};
    case 'table': return {W:0.9, D:0.9, parts:[cy(0.06,0.38,0,0,0), cy(0.45,0.05,0,0.38,0)]};
    case 'potted plant': return {W:0.5, D:0.5, parts:[cy(0.18,0.4,0,0,0,0.22), sp(0.3,0,0.4,0)]};
    case 'tv': return {W:1.6, D:0.4, parts:[b(1.6,0.5,0.4,0,0,0), b(1.3,0.72,0.05,0,0.55,-0.05)]};
    case 'toilet': return {W:0.4, D:0.6, parts:[b(0.38,0.4,0.55,0,0,0.03), b(0.4,0.38,0.18,0,0.4,-0.2)]};
    case 'sink': return {W:0.6, D:0.46, parts:[b(0.6,0.82,0.46,0,0,0), b(0.5,0.05,0.38,0,0.82,0)]};
    case 'refrigerator': return {W:0.7, D:0.66, parts:[b(0.7,1.95,0.66,0,0,0)]};
    case 'oven': return {W:0.6, D:0.6, parts:[b(0.6,0.88,0.6,0,0,0), b(0.5,0.02,0.02,0,0.7,0.31)]};
    case 'microwave': return {W:0.5, D:0.4, parts:[b(0.6,0.75,0.45,0,0,0), b(0.5,0.3,0.38,0,0.75,0)]};
    case 'bench': return {W:1.2, D:0.4, parts:[b(1.2,0.45,0.38,0,0,0)]};
    case 'vase': return {W:0.4, D:0.4, parts:[b(0.4,0.6,0.4,0,0,0), cy(0.09,0.3,0,0.6,0,0.06)]};
    case 'shelf': return {W:0.9, D:0.35, parts:[b(0.9,1.8,0.35,0,0,0), ...[0.45,0.9,1.35].map(y => b(0.86,0.02,0.33,0,y,0.01))]};
    case 'armchair': return {W:0.85, D:0.85, parts:[b(0.85,0.4,0.85,0,0,0), b(0.85,0.45,0.18,0,0.4,-0.33), b(0.16,0.6,0.85,-0.345,0,0), b(0.16,0.6,0.85,0.345,0,0)]};
    case 'stool': return {W:0.4, D:0.4, parts:[cy(0.18,0.05,0,0.42,0), cy(0.03,0.42,0,0,0,0.03), cy(0.16,0.02,0,0,0)]};
    case 'nightstand': return {W:0.45, D:0.4, parts:[b(0.45,0.5,0.4,0,0,0), b(0.4,0.02,0.02,0,0.32,0.2)]};
    case 'cabinet': return {W:1.2, D:0.45, parts:[b(1.2,0.8,0.45,0,0,0), b(0.02,0.7,0.02,0,0.05,0.23)]};
    case 'wardrobe': return {W:1.2, D:0.6, parts:[b(1.2,2.0,0.6,0,0,0), b(0.02,1.9,0.02,0,0.05,0.31)]};
    case 'lamp': return {W:0.4, D:0.4, parts:[cy(0.16,0.03,0,0,0), cy(0.015,1.45,0,0.03,0), cy(0.22,0.3,0,1.45,0,0.15)]};
    case 'carpet': return {W:1.8, D:1.2, rug:true, parts:[b(1.8,0.012,1.2,0,0,0)]};
  }
  return null;
}
function grownLabels(room){ return (archive.grown[room.name] = archive.grown[room.name] || new Set()); }
// Finds free floor near the spot, facing the middle of the room
function findPlace(room, gx, gz, W, D, rug){
  // furniture that is still growing is measured at its finished size, so two new pieces never land on one spot
  const boxes = objs.map(o => objBox(o.target || o.base, o.n)).filter(bb => bb.mx[1] - bb.mn[1] > 0.03);
  const rcx = (room.x0 + room.x1)/2 - OX, rcz = (room.z0 + room.z1)/2 - OZ;
  for (let k=0;k<220;k++){
    const a = k*2.39996, rr = 0.24*Math.sqrt(k);
    const x = gx + Math.cos(a)*rr, z = gz + Math.sin(a)*rr;
    const dx = rcx - x, dz = rcz - z;
    const rot = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 1 : 3) : (dz > 0 ? 0 : 2);
    const w = rot % 2 ? D : W, d = rot % 2 ? W : D, m = 0.12;
    if (x - w/2 < room.x0 - OX + m || x + w/2 > room.x1 - OX - m || z - d/2 < room.z0 - OZ + m || z + d/2 > room.z1 - OZ - m) continue;
    const hit = !rug && boxes.some(bb => x - w/2 < bb.mx[0] + 0.08 && x + w/2 > bb.mn[0] - 0.08 && z - d/2 < bb.mx[2] + 0.08 && z + d/2 > bb.mn[2] - 0.08);
    if (person.placed){ const pp = person.group.position; if (Math.abs(pp.x - x) < w/2 + 0.35 && Math.abs(pp.z - z) < d/2 + 0.35) continue; }
    if (!hit) return {x, z, rot};
  }
  return null;
}
// Loads a furniture object GLB (built by blender_furniture.py) and bakes it into the plan as deformable parts
function growFromGLB(url, at, colour){
  return new Promise(resolve => {
    if (!gltfLoader) return resolve(false);
    gltfLoader.load(url, gltf => {
      if (!group) return resolve(false);
      const root = gltf.scene; root.updateMatrixWorld(true);
      const m = new THREE.Matrix4().makeTranslation(at.x, 0, at.z).multiply(new THREE.Matrix4().makeRotationY(at.rot*Math.PI/2));
      const made = [];
      root.traverse(o => {
        if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
        const g0 = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone());
        g0.applyMatrix4(new THREE.Matrix4().multiplyMatrices(m, o.matrixWorld));
        const g = tessellate(g0, 0.09, 20000); g0.dispose();
        const n = g.attributes.position.count, col = new Float32Array(n*3); fill(col, colour, n);
        g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.computeBoundingSphere();
        const mesh = new THREE.Mesh(g, glassMaterial());
        mesh.name = 'Furniture'; mesh.castShadow = true; mesh.receiveShadow = false; mesh.material.wireframe = $('grWire').checked;
        group.add(mesh);
        const ob = {geo:g, n, col, bc:colour.clone(), base:g.attributes.position.array.slice(), disp:new Float32Array(n*3),
          center:g.boundingSphere.center.clone(), radius:g.boundingSphere.radius, dirty:false, live:false, grown:true, mesh};
        objs.push(ob); addEdges(ob);
        const to = ob.base.slice(), from = ob.base.slice(); ob.target = to;
        for (let i=0;i<n;i++){ from[i*3] = at.x + (to[i*3] - at.x)*0.2; from[i*3+1] = 0; from[i*3+2] = at.z + (to[i*3+2] - at.z)*0.2; }
        ob.base.set(from); ob.dirty = true;
        morphs.push({recs:[{o:ob, from, to, bc0:ob.bc.clone(), bc1:ob.bc.clone()}], t:0, dur:1.6});
        made.push(ob);
      });
      resolve(made.length ? made : false);
    }, undefined, () => resolve(false));
  });
}
// objects: furniture GLBs built from this photo ({label, path, dims}); without one, a simple recipe is used
async function growFurniture(room, labels, gx, gz, pal, objects){
  const have = new Set([...(ROOM_HAS[room.type] || []), ...grownLabels(room)]);
  const grown = [];
  for (const raw of labels){
    const label = canon(raw);
    if (!label || have.has(label) || grown.length >= 2) continue;
    const colour = GLASS_BLUE;
    const obj = (objects || []).find(o => canon(o.label) === label && o.path);
    if (obj){
      const dims = obj.dims || [0.9, 0.8, 0.6];
      const at = findPlace(room, gx, gz, dims[0], dims[2], label === 'carpet');
      if (!at){ console.info('[grow] no free floor for', label, 'in', room.name); continue; }
      have.add(label); grownLabels(room).add(label);
      const made = await growFromGLB(assetUrl(obj.path), at, colour);
      if (made){ grown.push({label, path:obj.path, hex:'#' + colour.getHexString(), room:room.name, pieces:made}); continue; }
    }
    const rc = recipe(label, '#' + colour.getHexString());
    if (!rc) continue;
    const at = findPlace(room, gx, gz, rc.W, rc.D, rc.rug);
    if (!at){ console.info('[grow] no free floor for', label, 'in', room.name); continue; }
    have.add(label); grownLabels(room).add(label);
    const cs = [1, 0, -1, 0][at.rot], sn = [0, 1, 0, -1][at.rot], pieces = [];
    for (const p of rc.parts){
      const [u, y, v] = p.p, s = p.s.slice();
      if (p.t === 'box' && at.rot % 2) [s[0], s[2]] = [s[2], s[0]];
      // local (u, v) rotated into plan coords; v points from the back towards the room's middle
      const px = at.x + u*cs + v*sn + OX, pz = at.z - u*sn + v*cs + OZ;
      makeObj({t:p.t, s, p:[px, y, pz], c:p.c}, true);
      const o = objs[objs.length - 1];
      o.grown = true; o.mesh = group.children[group.children.length - 1]; pieces.push(o);
      // grows up from its footprint
      const to = o.base.slice(), from = o.base.slice(); o.target = to;
      for (let i=0;i<o.n;i++){ from[i*3] = at.x + (to[i*3] - at.x)*0.2; from[i*3+1] = 0; from[i*3+2] = at.z + (to[i*3+2] - at.z)*0.2; }
      o.base.set(from); o.dirty = true;
      morphs.push({recs:[{o, from, to, bc0:o.bc.clone(), bc1:o.bc.clone()}], t:0, dur:1.6});
    }
    grown.push({label, path:null, hex:'#' + colour.getHexString(), room:room.name, pieces});
  }
  return grown;
}
function removeGrown(){
  for (const o of objs) if (o.grown){ group && group.remove(o.mesh); o.geo.dispose(); o.mesh.material.dispose(); if (o.line){ structGroup.remove(o.line); o.line.geometry.dispose(); } removeEdges(o); }
  objs = objs.filter(o => !o.grown);
  archive.grown = {};
}

function addPulse(x, z){
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 48), new THREE.MeshBasicMaterial({color:ACC, transparent:true, opacity:0.8, side:THREE.DoubleSide, depthWrite:false}));
  ring.rotation.x = -Math.PI/2; ring.position.set(x, 0.02, z);
  fx.add(ring); pulses.push({ring, t:0});
}
function stepPulses(dt){
  for (let i=pulses.length-1;i>=0;i--){
    const p = pulses[i]; p.t += dt;
    const k = p.t/1.4; p.ring.scale.setScalar(0.2 + k*1.3); p.ring.material.opacity = 0.8*(1-k);
    if (k >= 1){ fx.remove(p.ring); p.ring.geometry.dispose(); p.ring.material.dispose(); pulses.splice(i, 1); }
  }
}

function matchState(text){ $('grMatchState').textContent = text; }
async function runMatch(sig, mood){
  matchState('MATCHING YOUR MOVEMENT WITH THE ARCHIVE…');
  try {
    const near = nearestMotion(sig), spot = matchSpot();
    const res = await postJSON('/api/motion/match', {motion_id:near.motion.id, similarity:near.similarity, distance:near.distance,
      kinematics:sig, room_fallback:catalogueRoom(spot.room, near.motion), exclude_image_ids:[...archive.used]});
    const best = (res.matches || [])[0];
    if (!best || !best.image) throw Error('No unused photo is linked to this motion.');
    if (!String(best.image.path || '').startsWith('Images_Valid/')) throw Error('The matched photo is not from Images_Valid.');
    if (!current) return;
    archive.recent.push(near.motion.id); archive.recent = archive.recent.slice(-3);
    archive.used.add(best.image.id);
    const n = ++archive.n, gx = spot.x - OX, gz = spot.z - OZ;
    let img = null, pal = null;
    try { img = await loadImage(assetUrl(best.image.path)); pal = photoPalette(img, best.image.detections); } catch(e){}
    if (!pal) pal = {wall:new THREE.Color('#ecebe7'), floor:new THREE.Color('#d9d2c6'), furniture:glassTint(new THREE.Color('#9cc8e8')), byLabel:{}};
    const colour = pal.furniture;
    if (img) archive.shownPhoto = {img, t0:performance.now()};
    markClip(`Matched “${near.motion.title || 'motion clip'}” · ${Math.round(near.similarity)}%`);
    if ($('grMatchColour').checked){ paintRoom(spot.room, pal); archive.roomPal[spot.room.name] = pal; markClip('The room takes the photo\'s colours'); }
    // the matched clip's pose overlay (Motion_Overlays), else its thumbnail
    const tpath = String(near.motion.thumbnail || '');
    const clipThumb = tpath ? assetUrl(tpath) : '', clipOverlay = /Motion_Thumbnails\//.test(tpath) ? assetUrl(tpath.replace('Motion_Thumbnails/', 'Motion_Overlays/').replace(/\.[A-Za-z0-9]+$/, '.png')) : '';
    let tf = null, env = null, formName = '';
    if ($('grMatchFurniture').checked){
      // the form comes from the photo's largest furniture object; the older room models are not used as forms
      const objs0 = (best.objects || []).filter(o => o.path && canon(o.label) !== 'carpet');
      const area = o => Array.isArray(o.bbox_norm) ? o.bbox_norm[2]*o.bbox_norm[3] : 0;
      const formObj = objs0.sort((a, b) => area(b) - area(a))[0] || (best.model && best.model.kind === 'object' ? best.model : null);
      if (formObj) env = await loadEnvelope(assetUrl(formObj.path));
      formName = formObj ? (formObj.label || formObj.title) : '';
      if (!current) return;
      tf = transformFurniture(gx, gz, env, mood, colour);
      if (tf) markClip(`Furniture reshaped · ${MOODS[mood].label}`);
    }
    const fx0 = tf ? tf.x - OX : gx, fz0 = tf ? tf.z - OZ : gz;
    const dets = (best.image.detections || []).slice().sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
    const labels = [...new Set([...dets.map(dd => dd.label || dd.name), ...(best.image.objects || best.image.unique_objects || [])].filter(Boolean).map(s => String(s).toLowerCase()))];
    const grown = $('grMatchGrow').checked ? await growFurniture(spot.room, labels, gx, gz, pal, best.objects) : [];
    if (grown.length) markClip('New furniture grows: ' + grown.map(g => g.label).join(', '));
    addPulse(fx0, fz0);
    const moodText = `${MOODS[mood].label} → ${MOODS[mood].effect}`;
    const growText = grown.length ? ' · new: ' + grown.map(g => g.label + (g.path ? ' (photo model)' : '')).join(', ') : '';
    const furnText = (tf ? `Furniture: ${moodText}${env ? ' · form of the photo ' + (formName || 'furniture') : ''}` : 'Furniture unchanged') + growText;
    const hex = '#' + colour.getHexString(), label = String(n).padStart(2, '0');
    const tag = document.createElement('div');
    tag.innerHTML = `<i style="background:${hex}"></i>${label} · ${esc(best.image.title || 'Archive photo')}`;
    tagsEl.appendChild(tag);
    tagItems.push({el:tag, pos:new THREE.Vector3(fx0, 1.15, fz0)});
    const card = document.createElement('div'); card.className = 'gr-match';
    card.innerHTML = `${img ? `<img src="${img.src}" alt="">` : '<span class="gr-match-noimg"></span>'}<div><b>${label} · ${esc(best.image.title || 'Archive photo')}</b>` +
      `<small>${esc(spot.room.name)} · ${Math.round(near.similarity)}% · ${esc(near.motion.title || 'motion clip')}</small>` +
      `<small>${esc(furnText)}</small></div><i style="background:${hex}"></i>`;
    $('grMatches').prepend(card);
    $('grMatchClear').hidden = false;
    archive.items.push({x:spot.x, z:spot.z, hex:$('grMatchColour').checked ? hex : null, parts:[], tag, card});
    if (img) archive.ghost = {img, t0:performance.now()};
    matchState(`MATCH ${label} · ${spot.room.name.toUpperCase()} · ${Math.round(near.similarity)}% · ${MOODS[mood].label.toUpperCase()}`);
    return {x:tf ? tf.x : spot.x, z:tf ? tf.z : spot.z, hex, img:img ? img.src : null, title:best.image.title || 'Archive photo', similarity:near.similarity,
      motion:near.motion.title || 'motion clip', room:spot.room.name, mood, clipOverlay, clipThumb, grown,
      clipDrawing:near.motion.drawing || null, seed:Number(near.motion.source_id) || 0, moodText, transformed:!!tf,
      pal:{wall:'#' + pal.wall.getHexString(), floor:'#' + pal.floor.getHexString(), furniture:'#' + pal.furniture.getHexString()}, furniture:furnText.replace(/^Furniture: /, '')};
  } catch(e){
    archive.lastError = e.message;
    matchState('MATCH FAILED · ' + e.message);
    return null;
  }
}

/* ---------- replay: each result is filmed as it is made ----------
   One 1280 × 720 picture is composed every frame: the 3D home, the camera preview with the skeleton,
   the matched photo and the current step. A recorder films it from the start of the movement until the
   new furniture has finished growing, so the history can play back how the result was made. */
const clips = new Set();
const comp = {canvas:null, ctx:null, stream:null};
function ensureComp(){
  if (comp.canvas) return true;
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
  if (!c.captureStream) return false;
  comp.canvas = c; comp.ctx = c.getContext('2d'); comp.stream = c.captureStream(30);
  return true;
}
function clipMime(){
  for (const t of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) return t;
  return '';
}
function startClip(){
  if (typeof MediaRecorder === 'undefined' || !ensureComp()) return null;
  const chunks = []; let rec;
  try { const mt = clipMime(); rec = new MediaRecorder(comp.stream, mt ? {mimeType:mt, videoBitsPerSecond:2500000} : {videoBitsPerSecond:2500000}); }
  catch(e){ return null; }
  rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
  rec.start(1000);
  const clip = {t0:performance.now(), marks:[], rec,
    mark(label){ this.marks.push({t:Math.round((performance.now() - this.t0)/100)/10, label}); },
    stop(){
      clips.delete(clip);
      return new Promise(res => {
        const done = () => res(chunks.length ? new Blob(chunks, {type:'video/webm'}) : null);
        if (rec.state === 'inactive') return done();
        rec.onstop = done; try { rec.stop(); } catch(e){ done(); }
      });
    },
    cancel(){ clips.delete(clip); try { if (rec.state !== 'inactive') rec.stop(); } catch(e){} }};
  clips.add(clip);
  clip.mark('Movement is recorded');
  return clip;
}
function clipFrame(now){
  if (!clips.size || !comp.canvas) return;
  for (const c of clips) if (now - c.t0 > 45000) c.cancel();   // a safety stop if a result never finishes
  const x = comp.ctx, W = 1280, Hc = 720, src = renderer.domElement;
  const g = x.createLinearGradient(0, 0, 0, Hc); g.addColorStop(0, '#f1f2f4'); g.addColorStop(0.6, '#dfe2e6'); g.addColorStop(1, '#c4c9ce');
  x.fillStyle = g; x.fillRect(0, 0, W, Hc);
  // the 3D view, filling the frame (centre crop)
  const s = Math.max(W/src.width, Hc/src.height), dw = src.width*s, dh = src.height*s;
  x.drawImage(src, (W - dw)/2, (Hc - dh)/2, dw, dh);
  // camera preview with the skeleton
  if (source){
    const pw = 300, ph = 225, px = 24, py = Hc - ph - 24;
    x.fillStyle = '#fff'; x.fillRect(px - 3, py - 3, pw + 6, ph + 6); x.drawImage(pv, px, py, pw, ph);
    x.fillStyle = '#121416'; x.fillRect(px - 3, py - 25, 96, 22); x.fillStyle = '#fff'; x.font = '500 11px Inter, sans-serif'; x.fillText('YOUR MOVEMENT', px + 4, py - 10);
  }
  // the matched archive photo
  const ph0 = archive.shownPhoto;
  if (ph0 && now - ph0.t0 < 9000){
    const a = Math.min(1, (now - ph0.t0)/500), iw = 260, ih = 195, ix = W - iw - 24, iy = Hc - ih - 24, im = ph0.img, k = Math.max(iw/im.width, ih/im.height);
    x.save(); x.globalAlpha = a;
    x.fillStyle = '#fff'; x.fillRect(ix - 3, iy - 3, iw + 6, ih + 6);
    x.beginPath(); x.rect(ix, iy, iw, ih); x.clip(); x.drawImage(im, ix + (iw - im.width*k)/2, iy + (ih - im.height*k)/2, im.width*k, im.height*k); x.restore();
    x.save(); x.globalAlpha = a; x.fillStyle = '#121416'; x.fillRect(ix - 3, iy - 25, 112, 22); x.fillStyle = '#fff'; x.font = '500 11px Inter, sans-serif'; x.fillText('ARCHIVE MATCH', ix + 4, iy - 10); x.restore();
  }
  // the current step
  const step = $('grMatchState').textContent || '';
  x.font = '500 13px Inter, sans-serif';
  const tw = Math.min(W - 48, x.measureText(step).width + 28);
  x.fillStyle = 'rgba(245,246,247,.92)'; x.fillRect(24, 24, tw, 34);
  x.fillStyle = '#121416'; x.fillText(step, 38, 46, W - 76);
  x.font = '600 11px Inter, sans-serif'; x.fillStyle = '#121416';
  x.fillText('DANCING HOUSE', 24, 82);
}
function markClip(label){ if (archive.clip) archive.clip.mark(label); else if (archive.matchClip) archive.matchClip.mark(label); }

function archiveTick(now, samples){
  const on = chosen && current && source;
  if (!on){ archive.rows = []; archive.winStart = 0; if (archive.clip){ archive.clip.cancel(); archive.clip = null; } $('grMatchBar').style.width = '0%'; return; }
  if (archive.on && !archive.motions && !archive.loading && !archive.offline) loadArchive();
  if (archive.busy) return;
  // a webcam run records only during its 5 s and is analysed once, when it ends
  const camMode = source === 'cam' && camRun;
  const vidMode = source === 'video' && trim.run;
  if (camMode && camRun.phase !== 'rec'){ archive.winStart = 0; if (archive.clip){ archive.clip.cancel(); archive.clip = null; } $('grMatchBar').style.width = '0%'; matchState('GET READY · RECORDING STARTS AFTER THE COUNTDOWN'); return; }
  const WIN = camMode ? CAM_REC : vidMode ? (trim.run.end - trim.run.start)*1000 : MATCH_WINDOW;
  if (!archive.winStart){ if (archive.clip) archive.clip.cancel(); archive.clip = startClip(); archive.winStart = now; archive.rows = []; archive.prevC = null; archive.prevW = null; archive.traj = {img:{}, plan:{}, skel:null, pose:null}; }
  if (now - archive.lastRow > 300){
    archive.lastRow = now;
    const pose = source === 'sim' ? simPoseLast : (poseOnline ? livePose(now) : null);
    const row = kinFromPose(pose, now) || (source === 'sim' ? kinFromHands(samples) : kinFromVideo());
    if (row) archive.rows.push(row);
  }
  recordTraj(now, samples);
  const el = vidMode ? (video.currentTime - trim.run.start)*1000 : now - archive.winStart;
  $('grMatchBar').style.width = clamp(el/WIN*100, 0, 100).toFixed(1) + '%';
  if (el < WIN || camMode || vidMode){ matchState(`RECORDING · ${(Math.min(el, WIN)/1000).toFixed(1)} / ${(WIN/1000).toFixed(0)} S · ${archive.rows.length} FRAMES`); return; }
  flushWindow();
}
// analyses the open window: kinematic signature, then match, colour, furniture and the result record
function flushWindow(){
  if (!archive.winStart || archive.busy) return;
  const rows = archive.rows, tr = archive.traj, clip = archive.clip; archive.winStart = 0; archive.clip = null;
  if (rows.length < 5){ matchState('NOT ENOUGH MOVEMENT · KEEP MOVING'); if (clip) clip.cancel(); return; }
  const sig = averageRows(rows);
  finishWindow(tr, sig, clip);
}
async function finishWindow(tr, sig, clip){
  archive.busy = true; archive.matchClip = clip || null;
  if (clip) clip.mark('The movement is measured');
  try {
    let m = null;
    const mood = readMood(sig, tr);
    if (!archive.on) archive.lastError = 'Archive matching is off';
    else if (archive.offline || !archive.motions){ archive.lastError = 'Archive offline'; matchState('ARCHIVE OFFLINE · RESULT RECORDED WITHOUT A MATCH'); }
    else if (archive.items.length >= MATCH_MAX){ archive.lastError = `${MATCH_MAX} matches placed`; matchState(`${MATCH_MAX} MATCHES PLACED · CLEAR TO CONTINUE`); }
    else m = await runMatch(sig, mood);
    // without a photo the mood alone still reshapes the furniture where you are
    let tfOnly = null;
    if (!m && current && $('grMatchFurniture').checked){
      const sp = matchSpot(); tfOnly = transformFurniture(sp.x - OX, sp.z - OZ, null, mood, null);
      if (tfOnly) addPulse(tfOnly.x - OX, tfOnly.z - OZ);
    }
    if (current) addResult(tr, sig, m, mood, tfOnly, clip);
    else if (clip) clip.cancel();
  } finally { archive.busy = false; archive.matchClip = null; }
}

// Briefly lays the matched photo over the preview, so the overlay of person and photo is visible
function drawGhost(now){
  const g = archive.ghost; if (!g) return;
  const age = (now - g.t0)/1800; if (age >= 1){ archive.ghost = null; return; }
  const w = pv.width, h = pv.height, s = Math.max(w/g.img.width, h/g.img.height);
  pvx.save(); pvx.globalAlpha = 0.55*(1 - age);
  pvx.drawImage(g.img, (w - g.img.width*s)/2, (h - g.img.height*s)/2, g.img.width*s, g.img.height*s);
  pvx.restore();
}

function clearMatches(keepCards){
  for (const it of archive.items){
    for (const r of it.parts){ group && group.remove(r.mesh); r.geo.dispose(); (Array.isArray(r.mesh.material) ? r.mesh.material : [r.mesh.material]).forEach(mt => mt.dispose && mt.dispose()); if (r.line){ structGroup.remove(r.line); r.line.geometry.dispose(); } }
  }
  objs = objs.filter(o => !o.archive);
  if (!keepCards){ unpaintAll(); restoreFurniture(); }
  archive.items = []; archive.used.clear(); archive.n = 0; archive.roomPal = {}; archive.grown = {}; archive.rows = []; archive.winStart = 0;
  if (archive.clip){ archive.clip.cancel(); archive.clip = null; }
  tagsEl.innerHTML = ''; tagItems = [];
  $('grMatches').innerHTML = ''; $('grMatchClear').hidden = true;
  if (archive.motions) matchState(archive.on ? 'START MOVING · A MATCH IS MADE EVERY 4 SECONDS' : 'MATCHING IS OFF');
}
$('grMatchOn').addEventListener('change', () => { archive.on = $('grMatchOn').checked; if (!archive.on) matchState('MATCHING IS OFF'); });
$('grMatchClear').addEventListener('click', () => clearMatches(false));


/* =====================================================================
   Results: one record per movement window — the movement trajectory, the
   matched archive photo, and the original and resulting floor plans
   ===================================================================== */
const results = [];
const PART_INK = {hands:'#121416', feet:'#3c4248', head:'#6b7178', body:'#a7acb2'};
const PART_W = {hands:2.4, feet:2, head:1.8, body:1.1};

// Collects image-space joint paths and plan-space trails while a window is open
function recordTraj(now, samples){
  if (now - archive.lastTraj < 60) return;
  archive.lastTraj = now;
  const tr = archive.traj;
  let pts = null;
  if (source === 'sim' && simPoseLast && simPoseLast.points) pts = simPoseLast.points;
  else if (source !== 'sim' && poseOnline && latestPose && latestPose.detected && latestPose.points)
    pts = latestPose.points.map(q => q && (q.confidence ?? 1) >= 0.3 ? {x:mirror ? 1 - q.x : q.x, y:q.y} : null);
  if (pts){
    for (const {j} of activeJoints){ const q = pts[j]; if (!q) continue; (tr.img[j] = tr.img[j] || []).push([q.x, q.y]); }
    tr.skel = pts.map(q => q ? [q.x, q.y] : null);
    // whole skeleton per frame, for the chronophotographic drawing (about 8 frames a second)
    if (!tr.frames) tr.frames = [];
    if (!tr.lastFrame || now - tr.lastFrame > 120){ tr.lastFrame = now; tr.frames.push(tr.skel); }
    accumulatePose(tr, pts);
  } else {
    for (const s of samples) if (s.cx !== undefined){ const k = s.key; (tr.img[k] = tr.img[k] || []).push([s.cx, s.cy]); }
  }
  trackers.forEach(t => {
    if (now - t.lastSeen > 300) return;
    (tr.plan[t.key] = tr.plan[t.key] || []).push([t.pos.x + OX, t.pos.z + OZ]);
  });
}

// Chronophotographic drawing of the movement (after the A1 anatomical choreography exercise):
// head = dot with a halo ring, torso = square turned with the spine, limbs = lines with small joint nodes.
// Earlier frames are light and faint, later frames dark.
const A1_LIMBS = [[5,7],[7,9],[6,8],[8,10],[11,13],[13,15],[12,14],[14,16]];
function trajImage(tr){
  const c = document.createElement('canvas'), W = 480, Hh = 360; c.width = W; c.height = Hh;
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, Hh);
  const frames = (tr.frames || []).filter(f => f && f.some(Boolean));
  if (frames.length){
    // fit every recorded point into the canvas, keeping the camera's proportions
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const f of frames) for (const p of f) if (p){ x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    const ax = POSE_ASPECT, bw = Math.max(0.05, (x1 - x0)*ax), bh = Math.max(0.05, y1 - y0);
    const s = Math.min(W*0.84/bw, Hh*0.84/bh), ox = W/2 - ((x0 + x1)/2)*ax*s, oy = Hh/2 - ((y0 + y1)/2)*s;
    const P = p => [p[0]*ax*s + ox, p[1]*s + oy];
    const unit = s/360;   // marks scale with the zoom, like pixel sizes in the original drawing
    const n = frames.length;
    x.lineCap = 'round';
    frames.forEach((f, i) => {
      const prog = n > 1 ? i/(n - 1) : 1, alpha = 0.2 + 0.65*prog, g = Math.round((0.7 - 0.55*prog)*255);
      const col = `rgb(${g},${g},${g})`;
      // A. head: dot and halo
      const hp = [0,1,2,3,4].map(k => f[k]).filter(Boolean);
      if (hp.length){
        const [hx, hy] = P([hp.reduce((a, p) => a + p[0], 0)/hp.length, hp.reduce((a, p) => a + p[1], 0)/hp.length]);
        const hs = figure.size.head || 1;
        x.globalAlpha = alpha; x.fillStyle = col;
        x.beginPath(); x.arc(hx, hy, 4.5*unit*hs, 0, Math.PI*2); x.fill();
        x.globalAlpha = alpha*0.7; x.strokeStyle = col; x.lineWidth = 0.9;
        x.beginPath(); x.arc(hx, hy, 9*unit*hs, 0, Math.PI*2); x.stroke();
      }
      // B. torso: square sized by the body and turned with the spine
      if (f[5] && f[6] && f[11] && f[12]){
        const sh = P([(f[5][0] + f[6][0])/2, (f[5][1] + f[6][1])/2]), hi = P([(f[11][0] + f[12][0])/2, (f[11][1] + f[12][1])/2]);
        const l5 = P(f[5]), l6 = P(f[6]);
        const tw = Math.hypot(l5[0] - l6[0], l5[1] - l6[1])*0.8, th = Math.hypot(sh[0] - hi[0], sh[1] - hi[1]);
        const size = (tw + th)/3*(figure.size.body || 1);
        const ang = Math.atan2(hi[1] - sh[1], hi[0] - sh[0]) - Math.PI/2;
        x.save(); x.translate((sh[0] + hi[0])/2, (sh[1] + hi[1])/2); x.rotate(ang);
        x.globalAlpha = alpha*0.45; x.fillStyle = col; x.fillRect(-size/2, -size/2, size, size);
        x.globalAlpha = alpha; x.strokeStyle = col; x.lineWidth = 1; x.strokeRect(-size/2, -size/2, size, size);
        x.restore();
      }
      // C. limbs: lines, arms heavier than legs, with a node at the outer joint
      for (const [a, b] of A1_LIMBS){
        if (!f[a] || !f[b]) continue;
        const [xa, ya] = P(f[a]), [xb, yb] = P(f[b]);
        x.globalAlpha = alpha; x.strokeStyle = col; x.lineWidth = [5,6,7,8].includes(a) ? 1.8 : 1.2;
        x.beginPath(); x.moveTo(xa, ya); x.lineTo(xb, yb); x.stroke();
        const part = PART_OF[b], ns = (b === 9 || b === 10 || b === 15 || b === 16) ? (figure.size[part] || 1) : 1;
        x.fillStyle = col; x.beginPath(); x.arc(xb, yb, 1.4*unit*ns + 0.6, 0, Math.PI*2); x.fill();
      }
    });
    x.globalAlpha = 1;
    x.fillStyle = '#7a8087'; x.font = '500 10px Inter, sans-serif';
    x.fillText(`${n} FRAMES · LIGHT = EARLY, DARK = LATE`, 12, Hh - 12);
    return c.toDataURL('image/png');
  }
  // no pose frames (pose service offline): joint paths from the motion tracker
  for (const k of Object.keys(tr.img)){
    const path = tr.img[k]; if (path.length < 2) continue;
    const jj = Number(String(k).replace('j','')), part = PART_OF[jj] || 'hands';
    x.lineJoin = 'round'; x.lineCap = 'round';
    for (let i=1;i<path.length;i++){
      x.strokeStyle = PART_INK[part]; x.globalAlpha = 0.15 + 0.85*i/path.length;
      x.lineWidth = PART_W[part]*(figure.size[part] ? 1.5 : 1)*1.5;
      x.beginPath(); x.moveTo(path[i-1][0]*W, path[i-1][1]*Hh); x.lineTo(path[i][0]*W, path[i][1]*Hh); x.stroke();
    }
  }
  x.globalAlpha = 1;
  return c.toDataURL('image/png');
}

function hull2(pts){
  pts = pts.slice().sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  const cr = (o,a,b) => (a[0]-o[0])*(b[1]-o[1]) - (a[1]-o[1])*(b[0]-o[0]);
  const lo = [], up = [];
  for (const p of pts){ while (lo.length > 1 && cr(lo[lo.length-2], lo[lo.length-1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i=pts.length-1;i>=0;i--){ const p = pts[i]; while (up.length > 1 && cr(up[up.length-2], up[up.length-1], p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0,-1).concat(up.slice(0,-1));
}
const f2 = v => (Math.round(v*1000)/1000).toString();
const polyPts = ps => ps.map(p => f2(p[0]) + ',' + f2(p[1])).join(' ');

// Plan cut at 1.1 m through the walls, with furniture footprints; base = the undeformed home
function planCutSVG(useBase, extra){
  const plan = current, pad = 1.2, CUT = 1.1;
  let s = `<svg viewBox="${-pad} ${-pad} ${f2(plan.W + pad*2)} ${f2(plan.D + pad*2)}" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">`;
  for (const r of plan.rooms) s += `<rect x="${f2(r.x0)}" y="${f2(r.z0)}" width="${f2(r.x1-r.x0)}" height="${f2(r.z1-r.z0)}" fill="#f6f5f2"/>`;
  if (extra && extra.fills) for (const r of plan.rooms){ const h = extra.fills[r.name]; if (h) s += `<rect x="${f2(r.x0)}" y="${f2(r.z0)}" width="${f2(r.x1-r.x0)}" height="${f2(r.z1-r.z0)}" fill="${h}" fill-opacity=".8"/>`; }
  for (const o of objs){
    const a = useBase ? (o.orig || o.base) : o.geo.attributes.position.array, step = Math.max(1, Math.floor(o.n/300)), ps = [];
    if (useBase && o.grown) continue;   // grown furniture did not exist in the original plan
    for (let i=0;i<o.n;i+=step) ps.push([a[i*3] + OX, a[i*3+2] + OZ]);
    if (ps.length > 2) s += `<polygon points="${polyPts(hull2(ps))}" fill="${useBase ? '#ffffff' : '#' + o.bc.getHexString()}" stroke="#121416" stroke-width="${o.grown && !useBase ? 0.045 : 0.02}"/>`;
  }
  for (const w of walls){
    if (!w.full) continue;
    const b = w.base, a = useBase ? b : w.geo.attributes.position.array, nx = w.nrm[0], nz = w.nrm[1];
    let yc = 0, bd = Infinity;
    for (let i=0;i<w.n;i++){ const d = Math.abs(b[i*3+1] - CUT); if (d < bd){ bd = d; yc = b[i*3+1]; } }
    const plus = new Map(), minus = new Map();
    for (let i=0;i<w.n;i++){
      if (Math.abs(b[i*3+1] - yc) > 1e-3) continue;
      const side = (b[i*3] - w.center.x)*nx + (b[i*3+2] - w.center.z)*nz;
      const along = nx ? b[i*3+2] : b[i*3], key = Math.round(along*1000);
      (side > 0 ? plus : minus).set(key, [a[i*3] + OX, a[i*3+2] + OZ, along]);
    }
    const P = [...plus.values()].sort((p,q) => p[2]-q[2]), M = [...minus.values()].sort((p,q) => q[2]-p[2]);
    if (P.length && M.length) s += `<polygon points="${polyPts(P.concat(M))}" fill="#121416"/>`;
  }
  if (extra && extra.trails) for (const k of Object.keys(extra.trails)){
    const tr = extra.trails[k]; if (tr.length < 2) continue;
    s += `<polyline points="${polyPts(tr)}" fill="none" stroke="#121416" stroke-opacity=".55" stroke-width="0.035" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  if (extra && extra.spot) s += `<circle cx="${f2(extra.spot.x)}" cy="${f2(extra.spot.z)}" r="0.16" fill="${extra.spot.hex}" stroke="#121416" stroke-width="0.03"/>`;
  if (extra && extra.person) s += `<circle cx="${f2(extra.person.x)}" cy="${f2(extra.person.z)}" r="0.12" fill="#121416"/>`;
  for (const r of plan.rooms){
    const fs = clamp(Math.min(r.x1-r.x0, r.z1-r.z0)/5.2, 0.22, 0.38);
    s += `<text x="${f2((r.x0+r.x1)/2)}" y="${f2((r.z0+r.z1)/2 + fs*0.35)}" font-size="${f2(fs)}" text-anchor="middle" font-family="Inter, sans-serif" font-weight="500" fill="#9aa1a8">${esc(r.name.replace('Bedroom','Bed').replace('Bathroom','Bath'))}</text>`;
  }
  return s + '</svg>';
}

// Same drawing-machine translation as build_catalog.py's motion_drawing(): pose statistics -> a Lissajous path
function motionDrawing(sig, seed){
  const span = clamp(+sig.avg_hand_span || 0.75, 0.15, 1.8), vel = clamp(+sig.avg_velocity || 0.2, 0.02, 1);
  const sym = clamp(sig.symmetry_score ?? 0.6, 0, 1), elev = clamp(+sig.avg_elevation || 0, -1, 1), vert = clamp(sig.vertical_ratio ?? 0.5, 0, 1);
  const fx = 2 + seed % 4, fy = 3 + Math.round((1 - sym)*3) + seed % 2, ph = seed*0.37;
  const rx = Math.min(0.46, 0.19 + span*0.19), ry = Math.min(0.43, 0.17 + vel*0.18 + vert*0.06), pts = [];
  for (let i=0;i<96;i++){
    const tt = 2*Math.PI*i/95;
    pts.push([clamp(0.5 + rx*Math.sin(fx*tt + ph)*(0.82 + sym*0.18), 0.02, 0.98), clamp(0.5 + elev*0.13 + ry*Math.sin(fy*tt)*(1 - vert*0.16), 0.02, 0.98)]);
  }
  return pts;
}
function drawingSVG(mine, clip){
  const line = (p, stroke, w, o) => p && p.length ? `<polyline points="${p.map(q => (q[0]*400).toFixed(1) + ',' + (q[1]*300).toFixed(1)).join(' ')}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-opacity="${o}" stroke-linejoin="round"/>` : '';
  return `<svg viewBox="0 0 400 300" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet"><rect width="400" height="300" fill="#f6f5f1"/>` +
    `<path d="M200 0V300M0 150H400" stroke="#dcdad3" stroke-width="1"/>${line(clip, '#9aa1a8', 2.2, 0.9)}${line(mine, '#121416', 2.2, 1)}</svg>`;
}

function addResult(tr, sig, m, mood, tfOnly, clip){
  if (clip) clip.mark('Result');
  const n = results.length + 1, label = String(n).padStart(2, '0');
  const fills = {}; for (const k of Object.keys(archive.roomPal)) fills[k] = '#' + archive.roomPal[k].floor.getHexString();
  const pp = person.placed ? {x:person.group.position.x + OX, z:person.group.position.z + OZ} : null;
  const seed = m ? m.seed : 0;
  const rec = {n, time:new Date(), figure:figure.name, plan:`${current.variant.name} · ${current.n} bed`, traj:trajImage(tr),
    original:planCutSVG(true), result:null, extra:{fills, trails:tr.plan, spot:m ? {x:m.x, z:m.z, hex:m.hex} : (tfOnly ? {x:tfOnly.x, z:tfOnly.z, hex:'#ffffff'} : null), person:pp},
    drawing:drawingSVG(motionDrawing(sig, seed), m && m.clipDrawing), wall:maxWall, slab:maxSlab, obj:maxObj, m, sig, grown:(m && m.grown) || []};
  results.push(rec);
  const fig = (cls, media, title, sub) => `<figure class="res-fig ${cls}"><div class="res-media" title="Click to enlarge">${media}</div><figcaption><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</figcaption></figure>`;
  const clipMedia = m && (m.clipOverlay || m.clipThumb)
    ? `<img src="${m.clipOverlay || m.clipThumb}" alt="" onerror="if(this.dataset.f!=='1'&&'${m.clipThumb}'){this.dataset.f='1';this.src='${m.clipThumb}'}else{this.remove()}">` : '<span class="res-noimg"></span>';
  const photoSub = m
    ? `<span class="res-pal"><i style="background:${m.pal.wall}"></i>Wall <i style="background:${m.pal.floor}"></i>Floor <i style="background:${m.pal.furniture}"></i>Furniture</span>`
    : esc(archive.lastError || 'Matching is off or offline');
  const changed = m ? (m.transformed ? esc(m.moodText) : 'No furniture changed') : (tfOnly ? esc(MOODS[mood].label + ' → ' + MOODS[mood].effect) : 'No furniture changed');
  const row = document.createElement('article'); row.className = 'res-card';
  row.innerHTML =
    `<header class="res-card-head"><b>${label}</b><span>${rec.time.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', second:'2-digit'})}</span>` +
    `<span>${esc(rec.figure)}</span><span>${esc(rec.plan)}</span><span>${m ? esc(m.room) : ''}</span><span class="res-mood">Mood: ${esc(MOODS[mood].label)}</span>` +
    `<span class="res-stat">Walls <b>${rec.wall.toFixed(2)} m</b></span><span class="res-stat">Furniture <b>${rec.obj.toFixed(2)} m</b></span><span class="res-saved">Saving to history…</span></header>` +
    `<div class="res-grid">` +
      fig('res-traj', `<img src="${rec.traj}" alt="">`, 'Movement trajectory', 'Head, torso and limbs per frame · light = early, dark = late') +
      fig('res-clip', clipMedia, m ? esc(m.motion) : 'No matched clip', m ? `Matched video overlay · ${Math.round(m.similarity)}% similar movement` : 'Matched video overlay') +
      fig('res-draw', rec.drawing, 'Motion drawing', 'Your movement (black) and the matched clip (grey), drawn from their pose statistics') +
      fig('res-photo', m && m.img ? `<img src="${m.img}" alt="">` : '<span class="res-noimg"></span>', m ? esc(m.title) : 'No archive match', photoSub) +
      fig('res-plan', rec.original, 'Original plan', 'Before this movement') +
      fig('res-plan res-final', '', 'Result plan', 'Cut at 1.1 m · trails, colour and new furniture') +
      fig('res-3d', '<span class="res-noimg"></span>', 'Result in 3D', 'The deformed home without structure lines, from the current view') +
    `</div>` +
    `<div class="res-furn"><div class="res-furn-label">Furniture · ${changed}</div><div class="res-furn-list">${
      rec.grown.length ? rec.grown.map(g => `<div class="res-furn-item" data-glb="${g.path ? esc(assetUrl(g.path)) : ''}"><span class="res-furn-thumb" style="--c:${g.hex}"></span><b>${esc(g.label)}</b><small>${g.path ? 'Photo model' : 'Simple model'} · ${esc(g.room)}</small></div>`).join('')
      : '<span class="res-furn-none">No new furniture grew in this movement.</span>'}</div></div>`;
  $('grResults').append(row);   // oldest first: 01 stays at the top
  // the result plan, the 3D view and the furniture pictures are taken once the furniture has finished growing
  rec.furnThumbs = [];
  const drawResult = () => {
    if (!current) return false;
    rec.result = planCutSVG(false, rec.extra); row.querySelector('.res-final .res-media').innerHTML = rec.result;
    rec.view = snapshotHome(); if (rec.view) row.querySelector('.res-3d .res-media').innerHTML = `<img src="${rec.view}" alt="">`;
    row.querySelectorAll('.res-furn-item').forEach((el, i) => {
      const g = rec.grown[i], slot = el.querySelector('.res-furn-thumb');
      let url = null;
      try { url = g && g.pieces ? piecesThumb(g.pieces) : null; } catch(e){}
      rec.furnThumbs[i] = url;
      if (url && slot) slot.innerHTML = `<img src="${url}" alt="">`;
    });
    return true;
  };
  // once the furniture has finished growing, the finished result is kept in the history (generated/history)
  const saved = row.querySelector('.res-saved');
  // the deformed home as a binary glTF (walls, floor, furniture and the new furniture's structure lines)
  const exportModel = () => new Promise(resolve => {
    if (!group || !THREE.GLTFExporter) return resolve(null);
    try {
      exportGLB([group, furnEdges], glb => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result); fr.onerror = () => resolve(null);
        fr.readAsDataURL(new Blob([glb], {type:'model/gltf-binary'}));
      });
    } catch(e){ console.warn('[history] model export failed', e); resolve(null); }
  });
  const blobUrl = b => new Promise(resolve => { if (!b) return resolve(null); const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = () => resolve(null); fr.readAsDataURL(b); });
  const persist = async () => {
    saved.textContent = 'Saving to history…';
    const model = await exportModel();
    const video = clip ? await blobUrl(await clip.stop()) : null;
    if (!window.ResultsHistory){ saved.textContent = 'History unavailable'; return; }
    const abs = u => { try { return u ? new URL(u, location.href).pathname : null; } catch(e){ return null; } };
    const images = {traj:rec.traj, view:rec.view};
    rec.furnThumbs.forEach((u, i) => { if (u) images['furn_' + i] = u; });
    window.ResultsHistory.save({
      record:{label, n, time:rec.time.toISOString(), figure:rec.figure, plan:rec.plan, room:m ? m.room : '', mood, moodLabel:MOODS[mood].label,
        moodText:MOODS[mood].effect, similarity:m ? Math.round(m.similarity) : null, motion:m ? m.motion : null,
        photoTitle:m ? m.title : null, photoUrl:m ? abs(m.img) : null, clipOverlay:m ? m.clipOverlay || null : null, clipThumb:m ? m.clipThumb || null : null,
        pal:m ? m.pal : null, furniture:changed.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"),
        grown:rec.grown.map(g => ({label:g.label, room:g.room, hex:g.hex, photoModel:!!g.path})),
        wall:rec.wall, obj:rec.obj, error:m ? null : (archive.lastError || null), modelLinear:true},
      images, model, video, marks:clip ? clip.marks : [], svgs:{original:rec.original, result:rec.result, drawing:rec.drawing}
    }).then(h => {
      rec.historyId = h.id; saved.textContent = 'Saved to history ✓';
      // the 3D picture becomes the saved model, which can be rotated
      const mv = h.files && h.files.model && window.ResultsHistory.viewerTag ? window.ResultsHistory.viewerTag(h.files.model, h.files.view, true) : '';
      if (mv){ const slot = row.querySelector('.res-3d .res-media'); slot.classList.add('res-mv'); slot.removeAttribute('title'); slot.innerHTML = mv; row.querySelector('.res-3d figcaption b').textContent = 'Result in 3D · drag to rotate'; }
    })
      .catch(e => { saved.textContent = 'Not saved · ' + e.message; saved.classList.add('err'); });
  };
  drawResult(); setTimeout(() => { if (drawResult()) persist(); else { saved.textContent = 'Not saved · plan closed'; if (clip) clip.cancel(); } }, 1600);
  $('grResEmpty').hidden = true;
  $('grResMeta').textContent = `${results.length} movement${results.length === 1 ? '' : 's'} recorded`;
  $('grResCount').textContent = results.length;
  $('grResLink').hidden = false;
}
// renders the home as it stands, without structure lines, trails or hand markers
function snapshotHome(){
  if (!group) return null;
  const sv = structGroup.visible, fv = fx.visible, lv = labelsEl.style.visibility;
  structGroup.visible = false; fx.visible = false;
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL('image/png');
  structGroup.visible = sv; fx.visible = fv;
  return url;
}
// click any result picture to see it large
const lightbox = document.createElement('div'); lightbox.className = 'res-lightbox'; lightbox.hidden = true;
lightbox.innerHTML = '<div class="res-lightbox-body"></div><p class="res-lightbox-cap"></p><button type="button" aria-label="Close">✕</button>';
document.body.appendChild(lightbox);
const closeLightbox = () => { lightbox.hidden = true; lightbox.querySelector('.res-lightbox-body').innerHTML = ''; };
lightbox.addEventListener('click', closeLightbox);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !lightbox.hidden) closeLightbox(); });
$('grResults').addEventListener('click', e => {
  const media = e.target.closest('.res-media'); if (!media || media.classList.contains('res-mv')) return;
  const figEl = media.closest('.res-fig');
  lightbox.querySelector('.res-lightbox-body').innerHTML = media.innerHTML;
  lightbox.querySelector('.res-lightbox-cap').textContent = figEl ? figEl.querySelector('figcaption').innerText.replace(/\n/g, ' · ') : '';
  lightbox.hidden = false;
});
$('grResClear').addEventListener('click', () => {
  results.length = 0; $('grResults').innerHTML = ''; $('grResEmpty').hidden = false;
  $('grResMeta').textContent = 'No movements recorded yet.'; $('grResLink').hidden = true;
});

/* ---------- figure picker ---------- */
function figureSVG(f){
  const s = f.size, hd = 3.2*(s.head || 1), hn = 1.5*(s.hands || 1), ft = 1.6*(s.feet || 1), bw = 1.3*(s.body || 1);
  return `<svg viewBox="0 0 40 44" aria-hidden="true"><g stroke="currentColor" stroke-linecap="round" fill="none">` +
    `<path d="M20 ${12 + hd - 3.2}V27M13 15l7-2 7 2M13 15l-4 8M27 15l4 8M15 27h10M15 27l-1 9M25 27l1 9" stroke-width="${bw}"/></g>` +
    `<g fill="currentColor"><circle cx="20" cy="${9 + (hd - 3.2)/2}" r="${hd}"/><circle cx="9" cy="23" r="${hn}"/><circle cx="31" cy="23" r="${hn}"/>` +
    `<ellipse cx="${14 - ft*0.5}" cy="37.5" rx="${ft*1.3}" ry="${ft*0.7}"/><ellipse cx="${26 + ft*0.5}" cy="37.5" rx="${ft*1.3}" ry="${ft*0.7}"/></g></svg>`;
}
function renderFigures(){
  const host = $('grFigures'); host.innerHTML = '';
  for (const f of FIGURES){
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'gr-fig' + (f === figure ? ' active' : ''); b.title = f.note;
    b.innerHTML = figureSVG(f) + `<small>${f.name}</small>`;
    b.addEventListener('click', () => {
      figure = f; refreshJoints(); renderFigures();
      $('grFigureHelp').textContent = f.note;
      if (person.placed) layoutPerson();
    });
    host.append(b);
  }
  $('grFigureHelp').textContent = figure.note;
}
renderFigures();

/* =====================================================================
   Form preview (archive drawer): a looping clip of a figure pushing the
   selected GLB as a white model, with the same figures, weights and
   reach as the gesture room. Below it the figure can be changed.
   ===================================================================== */
let activePreview = null;
// Splits long triangle edges so coarse models still bend smoothly
function tessellate(geo, maxEdge, cap){
  let p = Array.from(geo.attributes.position.array);
  for (let pass=0;pass<4;pass++){
    if (p.length/3 > cap) break;
    const out = []; let split = false;
    for (let i=0;i<p.length;i+=9){
      const a = p.slice(i, i+3), b = p.slice(i+3, i+6), c = p.slice(i+6, i+9);
      const d = (u, v) => Math.hypot(u[0]-v[0], u[1]-v[1], u[2]-v[2]);
      if (Math.max(d(a,b), d(b,c), d(c,a)) > maxEdge && out.length/3 + (p.length - i)/3*4 < cap){
        const m = (u, v) => [(u[0]+v[0])/2, (u[1]+v[1])/2, (u[2]+v[2])/2], ab = m(a,b), bc = m(b,c), ca = m(c,a);
        out.push(...a, ...ab, ...ca, ...ab, ...b, ...bc, ...ca, ...bc, ...c, ...ab, ...bc, ...ca); split = true;
      } else out.push(...a, ...b, ...c);
    }
    p = out; if (!split) break;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 3));
  g.computeVertexNormals();
  return g;
}
// The looping gesture: reach, kick, head lean and body lean, about 5 s in all (figure faces +x)
function previewPose(t, side){
  const L = 5, u = (t % L)/L, seg = (a, b) => clamp((u - a)/(b - a), 0, 1), wave = s => Math.sin(Math.PI*s);
  const reach = wave(seg(0, 0.28)), kick = wave(seg(0.28, 0.5)), head = wave(seg(0.5, 0.72)), lean = wave(seg(0.72, 0.95));
  const sweep = seg(0, 0.28);
  const fx = lean*0.32, P = {};
  P[0] = [0.02 + fx*1.2 + head*0.38, 1.62 - head*0.12 - lean*0.08, 0];
  P[5] = [fx, 1.42 - lean*0.05, 0.2]; P[6] = [fx, 1.42 - lean*0.05, -0.2];
  P[11] = [fx*0.35, 0.95, 0.12]; P[12] = [fx*0.35, 0.95, -0.12];
  // right arm sweeps forward and across, left arm hangs with a small swing
  const ang = -1.3 + reach*1.35, ac = Math.cos(ang), as = Math.sin(ang), az = (sweep - 0.5)*0.9*reach;
  P[8] = [P[6][0] + 0.3*ac*0.95, P[6][1] + 0.3*as, P[6][2] - 0.05 + az*0.4];
  P[10] = [P[6][0] + 0.62*ac, P[6][1] + 0.62*as, P[6][2] - 0.08 + az];
  P[7] = [P[5][0] + 0.04, P[5][1] - 0.29, P[5][2] + 0.04]; P[9] = [P[5][0] + 0.08 + lean*0.2, P[5][1] - 0.58, P[5][2] + 0.06];
  // right leg kicks forward
  P[14] = [P[12][0] + kick*0.3, 0.5 + kick*0.18, -0.12]; P[16] = [P[12][0] + kick*0.62, 0.06 + kick*0.32, -0.12];
  P[13] = [P[11][0], 0.5, 0.12]; P[15] = [P[11][0], 0.06, 0.12];
  for (const k in P) P[k][2] *= side;
  return P;
}
function formPreview(host, url, title){
  if (activePreview) activePreview.stop();
  host.innerHTML = `<div class="fp-stage"><div class="fp-msg">LOADING THE MODEL…</div></div>
    <div class="fp-bar"><div class="fp-figs"></div><p class="fp-note"></p>
    <div class="fp-actions"><button type="button" class="fp-rec">Save loop ↓</button><span class="fp-meta"></span></div></div>`;
  const stageEl = host.querySelector('.fp-stage'), msg = host.querySelector('.fp-msg');
  const W = () => stageEl.clientWidth || 360, Hh = () => stageEl.clientHeight || 270;
  const r = new THREE.WebGLRenderer({antialias:true, alpha:true, preserveDrawingBuffer:true});
  r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); r.setSize(W(), Hh());
  r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
  stageEl.appendChild(r.domElement);
  const sc = new THREE.Scene();
  sc.add(new THREE.HemisphereLight(0xffffff, 0xd9d6d0, 0.7));
  const key = new THREE.DirectionalLight(0xffffff, 0.45); key.position.set(2.5, 4, 3); key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024); Object.assign(key.shadow.camera, {left:-2, right:2, top:2, bottom:-2, near:0.5, far:12});
  sc.add(key);
  const grid = new THREE.GridHelper(6, 24, 0xc9cdd2, 0xdde0e4); sc.add(grid);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.ShadowMaterial({opacity:0.12}));
  ground.rotation.x = -Math.PI/2; ground.receiveShadow = true; sc.add(ground);
  const cam = new THREE.PerspectiveCamera(32, W()/Hh(), 0.05, 40);
  cam.position.set(Math.sin(0.7)*3.6 - 0.3, 1.55, Math.cos(0.7)*3.6);
  // drag to rotate, wheel to zoom; the slow orbit stops while the viewer is handling the model
  let ctl = null, idle = null;
  if (THREE.OrbitControls){
    ctl = new THREE.OrbitControls(cam, r.domElement);
    ctl.target.set(-0.3, 0.6, 0);
    ctl.enableDamping = true; ctl.dampingFactor = 0.08; ctl.enablePan = false;
    ctl.minDistance = 1.4; ctl.maxDistance = 8; ctl.maxPolarAngle = Math.PI*0.49;
    ctl.autoRotate = true; ctl.autoRotateSpeed = 0.7;
    ctl.addEventListener('start', () => { ctl.autoRotate = false; clearTimeout(idle); });
    ctl.addEventListener('end', () => { clearTimeout(idle); idle = setTimeout(() => { ctl.autoRotate = true; }, 5000); });
    r.domElement.style.cursor = 'grab';
    r.domElement.addEventListener('pointerdown', () => { r.domElement.style.cursor = 'grabbing'; });
    window.addEventListener('pointerup', () => { r.domElement.style.cursor = 'grab'; });
    ctl.update();
  }
  const st = {fig:figure, recs:[], t:0, raf:0, last:performance.now(), stopped:false, prev:{}, side:1, ang:0.7};
  // figure
  const fg = new THREE.Group(), mat = new THREE.MeshStandardMaterial({color:ACC, roughness:0.6});
  const joints = {}, bones = [];
  for (const j of PERSON_JOINTS){ const m = new THREE.Mesh(new THREE.SphereGeometry(j === 0 ? 0.09 : 0.024, 16, 12), mat); m.castShadow = true; fg.add(m); joints[j] = m; }
  for (const [a, b] of PERSON_BONES){ const g = new THREE.CylinderGeometry(0.013, 0.013, 1, 8); g.translate(0, 0.5, 0); const m = new THREE.Mesh(g, mat); m.castShadow = true; fg.add(m); bones.push({a, b, m}); }
  sc.add(fg);
  const lines = new THREE.Group(); sc.add(lines);

  const figs = host.querySelector('.fp-figs');
  const renderFigs = () => {
    figs.innerHTML = '';
    for (const f of FIGURES){
      const b = document.createElement('button'); b.type = 'button'; b.className = 'gr-fig' + (f === st.fig ? ' active' : ''); b.title = f.note;
      b.innerHTML = figureSVG(f) + `<small>${f.name}</small>`;
      b.addEventListener('click', () => { st.fig = f; st.t = 0; for (const rc of st.recs){ rc.disp.fill(0); rc.dirty = true; } renderFigs(); });
      figs.append(b);
    }
    host.querySelector('.fp-note').textContent = st.fig.note + ' The loop shows a reach, a kick, a head lean and a body lean. Drag to rotate, scroll to zoom.';
  };
  renderFigs();

  // white model, normalised to about 1.1 m, standing on the floor
  let frame = null;
  const load = () => {
    if (!gltfLoader){ msg.textContent = 'GLTF LOADER UNAVAILABLE'; return; }
    gltfLoader.load(url, gltf => {
      if (st.stopped) return;
      const root = gltf.scene; root.updateMatrixWorld(true);
      const parts = [];
      root.traverse(o => { if (o.isMesh && o.geometry && o.geometry.attributes.position){ const g = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone()); g.applyMatrix4(o.matrixWorld); parts.push(g); } });
      if (!parts.length){ msg.textContent = 'NO MESH IN THIS GLB'; return; }
      const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
      for (const g of parts){ const a = g.attributes.position.array; for (let i=0;i<a.length;i+=3) for (let k=0;k<3;k++){ mn[k] = Math.min(mn[k], a[i+k]); mx[k] = Math.max(mx[k], a[i+k]); } }
      // the archive's GLBs are in metres: keep their real size so the 1.6 m figure is in proportion;
      // only models with an implausible size are fitted to about 1.1 m
      const size = Math.max(mx[0]-mn[0], mx[1]-mn[1], mx[2]-mn[2], 1e-3), s = size >= 0.15 && size <= 3.5 ? 1 : 1.1/size;
      let total = 0;
      const budget = 60000/parts.length;
      for (const g0 of parts){
        g0.translate(-(mn[0]+mx[0])/2, -mn[1], -(mn[2]+mx[2])/2); g0.scale(s, s, s);
        const g = tessellate(g0, 0.07, Math.max(3000, budget));
        const n = g.attributes.position.count; total += n;
        const col = new Float32Array(n*3); fill(col, new THREE.Color('#f5f4f0'), n);
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({vertexColors:true, roughness:0.75}));
        m.castShadow = true; m.receiveShadow = true; sc.add(m);
        const rc = {geo:g, n, col, bc:new THREE.Color('#f5f4f0'), base:g.attributes.position.array.slice(), disp:new Float32Array(n*3), dirty:false, mesh:m};
        addStruct(rc, g, lines);
        st.recs.push(rc);
      }
      frame = {w:(mx[0]-mn[0])*s, d:(mx[2]-mn[2])*s, h:(mx[1]-mn[1])*s};
      fg.position.set(-(frame.w/2 + 0.45), 0, 0);
      // frame the figure and the model together
      const span = Math.max(1.9, frame.w + 1.2, frame.h*1.3), mid = -0.25, ty = Math.max(0.55, Math.min(1, frame.h*0.55));
      if (ctl){ ctl.target.set(mid, ty, 0); ctl.maxDistance = span*4; }
      cam.position.set(mid + Math.sin(0.7)*span*1.7, ty + span*0.55, Math.cos(0.7)*span*1.7);
      if (ctl) ctl.update();
      msg.remove();
      host.querySelector('.fp-meta').textContent = `${total.toLocaleString()} vertices · white model`;
    }, undefined, () => { msg.textContent = 'COULD NOT LOAD THIS GLB'; });
  };
  load();

  const tmp = new THREE.Vector3();
  function push(P, V, w, R, dt){
    const R2 = R*R, lim = 9*R2, sp = Math.hypot(V[0], V[1], V[2]); if (sp < 0.05) return;
    const k = clamp(sp/3, 0.15, 1.5)*w*1.6*dt;
    for (const rc of st.recs){
      const b = rc.base, d = rc.disp; let hit = false;
      for (let i=0;i<rc.n;i++){
        const x = b[i*3] + d[i*3], y = b[i*3+1] + d[i*3+1], z = b[i*3+2] + d[i*3+2];
        const dx = x - P[0], dy = y - P[1], dz = z - P[2], q = dx*dx + dy*dy + dz*dz; if (q > lim) continue;
        const f = Math.exp(-q/R2)*k, L = Math.sqrt(q) || 1;
        d[i*3] += (dx/L*0.6 + V[0]/sp*0.4)*f; d[i*3+1] += (dy/L*0.6 + V[1]/sp*0.4)*f*0.8; d[i*3+2] += (dz/L*0.6 + V[2]/sp*0.4)*f;
        const m = Math.hypot(d[i*3], d[i*3+1], d[i*3+2]); if (m > 0.4){ d[i*3] *= 0.4/m; d[i*3+1] *= 0.4/m; d[i*3+2] *= 0.4/m; }
        hit = true;
      }
      if (hit) rc.dirty = true;
    }
  }
  function tick(now){
    if (st.stopped) return;
    if (!host.isConnected){ stop(); return; }
    const dt = Math.min(0.05, (now - st.last)/1000); st.last = now; st.t += dt;
    if (r.domElement.width !== Math.round(W()*r.getPixelRatio())){ r.setSize(W(), Hh()); cam.aspect = W()/Hh(); cam.updateProjectionMatrix(); }
    const P = previewPose(st.t, st.side);
    for (const j of PERSON_JOINTS){
      const p = P[j]; joints[j].position.set(p[0], p[1], p[2]); joints[j].scale.setScalar(st.fig.size[PART_OF[j]] || 1);
    }
    for (const bn of bones){
      const a = joints[bn.a].position, b = joints[bn.b].position; tmp.subVectors(b, a); const len = tmp.length() || 1e-3;
      bn.m.position.copy(a); bn.m.quaternion.setFromUnitVectors(UP, tmp.normalize());
      const th = PART_OF[bn.a] === 'body' && PART_OF[bn.b] === 'body' ? (st.fig.size.body || 1) : 1; bn.m.scale.set(th, len, th);
    }
    if (frame){
      // every body part pushes, weighted by the chosen figure
      for (const j of PERSON_JOINTS){
        const part = PART_OF[j]; if (!part) continue;
        const wp = [P[j][0] + fg.position.x, P[j][1], P[j][2]], pv = st.prev[j];
        st.prev[j] = wp; if (!pv) continue;
        const V = [(wp[0]-pv[0])/dt, (wp[1]-pv[1])/dt, (wp[2]-pv[2])/dt];
        push(wp, V, PART_WEIGHT[part]*(st.fig.mul[part] || 1), 0.22*(st.fig.reach[part] || 1)*(st.fig.size[part] ? 1.3 : 1), dt);
      }
      // spring back towards the original during the quiet end of the loop
      const quiet = (st.t % 5)/5 > 0.95, rate = Math.exp(-(quiet ? 6 : 0.35)*dt);
      for (const rc of st.recs){
        const d = rc.disp, p = rc.geo.attributes.position.array, b = rc.base, c = rc.col, la = rc.lineA;
        for (let i=0;i<d.length;i++) d[i] *= rate;
        for (let i=0;i<rc.n;i++){
          p[i*3] = b[i*3] + d[i*3]; p[i*3+1] = Math.max(0, b[i*3+1] + d[i*3+1]); p[i*3+2] = b[i*3+2] + d[i*3+2];
          const L = Math.hypot(d[i*3], d[i*3+1], d[i*3+2]); if (la) la[i] = lineAlpha(L, 0.008, 0.2);
          const k = Math.min(1, L/0.35)*0.35; c[i*3] = rc.bc.r + (ACC.r - rc.bc.r)*k; c[i*3+1] = rc.bc.g + (ACC.g - rc.bc.g)*k; c[i*3+2] = rc.bc.b + (ACC.b - rc.bc.b)*k;
        }
        rc.geo.attributes.position.needsUpdate = true; rc.geo.attributes.color.needsUpdate = true;
        if (la) rc.lineGeo.attributes.lineA.needsUpdate = true;
        rc.geo.computeVertexNormals();
      }
    }
    if (ctl) ctl.update();
    else {   // slow orbit without OrbitControls
      st.ang += dt*0.12;
      const R0 = 3.6; cam.position.set(Math.sin(st.ang)*R0 - 0.3, 1.55, Math.cos(st.ang)*R0); cam.lookAt(-0.3, 0.6, 0);
    }
    r.render(sc, cam);
    st.raf = requestAnimationFrame(tick);
  }
  st.raf = requestAnimationFrame(tick);

  // records one loop of the canvas as a WebM clip
  const recBtn = host.querySelector('.fp-rec');
  if (!r.domElement.captureStream || typeof MediaRecorder === 'undefined') recBtn.hidden = true;
  recBtn.addEventListener('click', () => {
    const chunks = [], rec = new MediaRecorder(r.domElement.captureStream(30), {mimeType:MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm'});
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(chunks, {type:'video/webm'}));
      a.download = `${String(title || 'form').replace(/[^\w-]+/g, '_').slice(0, 48)}_${st.fig.id}.webm`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000); recBtn.disabled = false; recBtn.textContent = 'Save loop ↓';
    };
    st.t = 0; for (const rc of st.recs) rc.disp.fill(0);
    recBtn.disabled = true; recBtn.textContent = 'Recording 5 s…'; rec.start(); setTimeout(() => rec.stop(), 5000);
  });

  function stop(){
    if (st.stopped) return; st.stopped = true; cancelAnimationFrame(st.raf);
    sc.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material && o.material !== STRUCT_MAT) o.material.dispose && o.material.dispose(); });
    if (ctl && ctl.dispose) ctl.dispose(); clearTimeout(idle);
    r.dispose(); if (activePreview && activePreview.stop === stop) activePreview = null;
  }
  activePreview = {stop};
  return activePreview;
}

/* ---------- white-model card thumbnails for the archive (one shared renderer, one model at a time) ---------- */
let thumbR = null, thumbScene = null, thumbCam = null, thumbChain = Promise.resolve();
const whiteMat = () => new THREE.MeshStandardMaterial({color:0xf5f4f0, roughness:0.78});
function thumbSetup(){
  if (thumbR) return;
  thumbR = new THREE.WebGLRenderer({antialias:true, alpha:true, preserveDrawingBuffer:true});
  thumbR.setPixelRatio(1); thumbR.setSize(360, 360);
  thumbR.shadowMap.enabled = true; thumbR.shadowMap.type = THREE.PCFSoftShadowMap;
  thumbScene = new THREE.Scene();
  thumbScene.add(new THREE.HemisphereLight(0xffffff, 0xd9d6d0, 0.72));
  const k = new THREE.DirectionalLight(0xffffff, 0.42); k.position.set(2.2, 4, 2.8); k.castShadow = true;
  k.shadow.mapSize.set(1024, 1024); Object.assign(k.shadow.camera, {left:-1.5, right:1.5, top:1.5, bottom:-1.5, near:0.5, far:10});
  thumbScene.add(k);
  const g = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.ShadowMaterial({opacity:0.13}));
  g.rotation.x = -Math.PI/2; g.receiveShadow = true; thumbScene.add(g);
  thumbCam = new THREE.PerspectiveCamera(22, 1, 0.05, 40);
}
function formThumbOne(url){
  return new Promise((resolve, reject) => {
    if (!gltfLoader) return reject(Error('GLTF loader unavailable'));
    thumbSetup();
    gltfLoader.load(url, gltf => {
      const root = gltf.scene; root.updateMatrixWorld(true);
      const holder = new THREE.Group(), made = [];
      root.traverse(o => {
        if (!o.isMesh || !o.geometry) return;
        const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld);
        const m = new THREE.Mesh(g, whiteMat()); m.castShadow = true; m.receiveShadow = true; holder.add(m); made.push(m);
      });
      if (!made.length) return reject(Error('no mesh'));
      const box = new THREE.Box3().setFromObject(holder), size = new THREE.Vector3(), ctr = new THREE.Vector3();
      box.getSize(size); box.getCenter(ctr);
      const s = 1.2/Math.max(size.x, size.y, size.z, 1e-3);
      holder.scale.setScalar(s); holder.position.set(-ctr.x*s, -box.min.y*s, -ctr.z*s);
      thumbScene.add(holder);
      const h = size.y*s;
      thumbCam.position.set(2.7, 1.55 + h*0.35, 2.7); thumbCam.lookAt(0, h*0.42, 0);
      thumbR.render(thumbScene, thumbCam);
      const data = thumbR.domElement.toDataURL('image/png');
      thumbScene.remove(holder); made.forEach(m => { m.geometry.dispose(); m.material.dispose(); });
      resolve(data);
    }, undefined, () => reject(Error('load error')));
  });
}
// Thumbnail of furniture pieces as they stand in the home now (their current shape and colour)
function piecesThumb(pieces){
  thumbSetup();
  const holder = new THREE.Group(), made = [];
  for (const o of pieces){
    if (!o.geo || !o.geo.attributes.position) continue;
    const g = o.geo.clone();
    const m = new THREE.Mesh(g, glassMaterial(null));
    m.castShadow = true; holder.add(m); made.push(m);
    if (o.edge){ const lg = new THREE.BufferGeometry(); lg.setAttribute('position', g.attributes.position); lg.setIndex(o.edge.geometry.index); const l = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({color:edgeColour(o.bc)})); l.renderOrder = 5; holder.add(l); made.push(l); }
  }
  if (!made.length) return null;
  const box = new THREE.Box3().setFromObject(holder), size = new THREE.Vector3(), ctr = new THREE.Vector3();
  box.getSize(size); box.getCenter(ctr);
  const s = 1.2/Math.max(size.x, size.y, size.z, 1e-3);
  holder.scale.setScalar(s); holder.position.set(-ctr.x*s, -box.min.y*s, -ctr.z*s);
  thumbScene.add(holder);
  const h = size.y*s;
  thumbCam.position.set(2.7, 1.55 + h*0.35, 2.7); thumbCam.lookAt(0, h*0.42, 0);
  thumbR.render(thumbScene, thumbCam);
  const data = thumbR.domElement.toDataURL('image/png');
  thumbScene.remove(holder); made.forEach(m => { m.geometry.dispose(); m.material.dispose(); });
  return data;
}
// queued so only one GLB is loaded and rendered at a time
function formThumb(url){ const p = thumbChain.then(() => formThumbOne(url)); thumbChain = p.catch(() => {}); return p; }

/* =====================================================================
   Step 04: shaping controls
   ===================================================================== */
let sign = 1, mapping = 'plan', showTrail = true, showBall = true;
function segPick(groupId, value){ document.querySelectorAll(`#${groupId} button`).forEach(b => b.classList.toggle('on', b.dataset.v === value)); }
document.querySelectorAll('#grMode button').forEach(b => b.addEventListener('click', () => {
  sign = b.dataset.v === 'push' ? 1 : -1; segPick('grMode', b.dataset.v);
  $('grModeHelp').textContent = sign > 0
    ? 'Walls bulge away from your path, the floor sinks, the ceiling lifts and furniture is shoved aside.'
    : 'Walls, floor and ceiling are drawn towards your path and furniture is pulled in towards your hands.';
}));
document.querySelectorAll('#grMap button').forEach(b => b.addEventListener('click', () => {
  mapping = b.dataset.v; segPick('grMap', mapping);
  $('grHeightRow').hidden = mapping !== 'plan';
  $('grMapHelp').textContent = mapping === 'plan'
    ? 'Left/right in the frame is left/right in the flat; up/down in the frame is back/front, like drawing over the plan.'
    : 'Up/down in the frame is height; stepping closer to the camera moves your hands towards the front of the flat.';
}));
// body-part toggles: any combination, at least one stays on
document.querySelectorAll('#grJoints button').forEach(b => b.addEventListener('click', () => {
  const part = b.dataset.v;
  if (activeParts.has(part)){ if (activeParts.size === 1) return; activeParts.delete(part); }
  else activeParts.add(part);
  document.querySelectorAll('#grJoints button').forEach(x => x.classList.toggle('on', activeParts.has(x.dataset.v)));
  refreshJoints(); clearTrackers();
}));

function bindOut(id, fmt, onInput){ const el = $(id), out = el.parentElement.querySelector('output'); const f = () => { out.textContent = fmt(+el.value); if (onInput) onInput(); }; el.addEventListener('input', f); f(); }
bindOut('grStrength', v => v.toFixed(2));
bindOut('grReach', v => v.toFixed(2) + ' M');
bindOut('grRelax', v => v === 0 ? 'KEEP' : v.toFixed(2));
bindOut('grHeight', v => v.toFixed(2) + ' M');
bindOut('grAmb', v => v.toFixed(2), applyLights);
bindOut('grSun', v => v.toFixed(2), applyLights);
bindOut('grShadow', v => Math.round(v*100) + '%', applyLights);

function setHighlight(){
  HL = $('grHighlight').checked ? 1 : 0;
  slabs.forEach(sl => sl.dirty = true);
  walls.forEach(w => w.dirty = true);
  objs.forEach(o => o.dirty = true);
}
$('grHighlight').addEventListener('change', setHighlight);
$('grCeiling').addEventListener('change', () => { if (ceiling) ceiling.mesh.visible = $('grCeiling').checked; });
$('grLabelsToggle').addEventListener('change', () => labelsEl.classList.toggle('hide', !$('grLabelsToggle').checked));
$('grTrailToggle').addEventListener('change', () => { showTrail = $('grTrailToggle').checked; });
$('grStructToggle').addEventListener('change', () => { showStruct = $('grStructToggle').checked; });
$('grBallToggle').addEventListener('change', () => { showBall = $('grBallToggle').checked; });
$('grReset').addEventListener('click', resetSpace);
$('grWire').addEventListener('change', setWire);
document.querySelectorAll('[data-zoom]').forEach(b => b.addEventListener('click', () => {
  if (!current) return;
  tween = null; controls.autoRotate = false;
  const k = b.dataset.zoom === 'in' ? 0.82 : 1.22, off = camera.position.clone().sub(controls.target);
  const len = clamp(off.length()*k, controls.minDistance, controls.maxDistance);
  camera.position.copy(controls.target).add(off.setLength(len));
}));
document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
  if (!current) return;
  controls.autoRotate = false;
  ({'34':resetView, top:topView, eye:eyeView})[b.dataset.view]();
}));

/* ---------- export: deformed home as GLB (for Blender) and the current view as PNG ---------- */
// glTF stores vertex colours as linear values, while this page draws them as screen (sRGB) colours.
// They are converted for the file and put back straight after, so viewers and Blender show the same greys.
function exportGLB(objects, done){
  const attrs = [];
  for (const root of objects) root.traverse(o => { const c = o.geometry && o.geometry.attributes && o.geometry.attributes.color; if (c && !attrs.includes(c)) attrs.push(c); });
  const keep = attrs.map(c => c.array.slice());
  const lin = v => v <= 0.04045 ? v/12.92 : Math.pow((v + 0.055)/1.055, 2.4);
  attrs.forEach(c => { const a = c.array; for (let i=0;i<a.length;i++) a[i] = lin(a[i]); });
  try { new THREE.GLTFExporter().parse(objects, done, {binary:true, onlyVisible:true}); }   // the data is copied before parse returns
  finally { attrs.forEach((c, k) => c.array.set(keep[k])); }
}
function download(blob, name){
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
const fileStem = () => current ? `gesture-room-${current.n}bed-${current.variant.key}` : 'gesture-room';
$('grGlb').addEventListener('click', () => {
  if (!group) return;
  if (!THREE.GLTFExporter){ notice('The GLB exporter could not be loaded. Check your connection and reload.'); return; }
  exportGLB([group], result => download(new Blob([result], {type:'model/gltf-binary'}), fileStem() + '.glb'));
});
$('grPng').addEventListener('click', () => {
  renderer.render(scene, camera);
  renderer.domElement.toBlob(blob => { if (blob) download(blob, fileStem() + '.png'); }, 'image/png');
});

/* =====================================================================
   Walk inside: first-person view of the home as it stands now.
   W A S D (or the arrow keys) move, the mouse looks around, Shift runs.
   Walls and furniture block the way (a 5 cm floor grid of what is solid
   between ankle and head height), and you slide along them.
   ===================================================================== */
const EYE = 1.6, BODY_R = 0.22, CELL = 0.05;
const walk = {on:false, yaw:0, pitch:0, pos:new THREE.Vector3(), keys:new Set(), grid:null, x0:0, z0:0, nx:0, nz:0, lastGrid:0, saved:null, locked:false, drag:null};
function pointInPoly(x, z, poly){
  let inside = false;
  for (let i=0, j=poly.length-1;i<poly.length;j=i++){
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi)*(z - zi)/(zj - zi) + xi) inside = !inside;
  }
  return inside;
}
function buildWalkGrid(){
  const pad = 3, x0 = -current.W/2 - pad, z0 = -current.D/2 - pad;
  const nx = Math.ceil((current.W + 2*pad)/CELL), nz = Math.ceil((current.D + 2*pad)/CELL), g = new Uint8Array(nx*nz);
  const mark = (x, z) => { const i = Math.floor((x - x0)/CELL), j = Math.floor((z - z0)/CELL); if (i >= 0 && j >= 0 && i < nx && j < nz) g[j*nx + i] = 1; };
  // walls: every vertex of the bent wall between ankle and head height (door headers above stay open)
  for (const w of walls){
    const a = w.geo.attributes.position.array;
    for (let i=0;i<w.n;i++){ const y = a[i*3+1]; if (y > 0.05 && y < 1.9) mark(a[i*3], a[i*3+2]); }
  }
  // furniture: the footprint of each piece (its outline seen from above), rugs and flat things excepted
  for (const o of objs){
    if (o.mesh && !o.mesh.visible) continue;
    const a = o.geo.attributes.position.array, step = Math.max(1, Math.floor(o.n/600)), pts = [];
    let lo = Infinity, hi = -Infinity;
    for (let i=0;i<o.n;i+=step){ const y = a[i*3+1]; lo = Math.min(lo, y); hi = Math.max(hi, y); if (y < 1.9) pts.push([a[i*3], a[i*3+2]]); }
    if (hi - lo < 0.1 || lo > 1.9 || pts.length < 3) continue;
    const poly = hull2(pts); if (poly.length < 3) continue;
    let ax = Infinity, bx = -Infinity, az = Infinity, bz = -Infinity;
    for (const [x, z] of poly){ ax = Math.min(ax, x); bx = Math.max(bx, x); az = Math.min(az, z); bz = Math.max(bz, z); }
    for (let j=Math.max(0, Math.floor((az - z0)/CELL));j<=Math.min(nz - 1, Math.floor((bz - z0)/CELL));j++)
      for (let i=Math.max(0, Math.floor((ax - x0)/CELL));i<=Math.min(nx - 1, Math.floor((bx - x0)/CELL));i++)
        if (pointInPoly(x0 + (i + 0.5)*CELL, z0 + (j + 0.5)*CELL, poly)) g[j*nx + i] = 1;
  }
  Object.assign(walk, {grid:g, x0, z0, nx, nz});
}
function walkBlocked(x, z){
  const g = walk.grid; if (!g) return false;
  const i0 = Math.floor((x - BODY_R - walk.x0)/CELL), i1 = Math.floor((x + BODY_R - walk.x0)/CELL);
  const j0 = Math.floor((z - BODY_R - walk.z0)/CELL), j1 = Math.floor((z + BODY_R - walk.z0)/CELL);
  for (let j=Math.max(0, j0);j<=Math.min(walk.nz - 1, j1);j++) for (let i=Math.max(0, i0);i<=Math.min(walk.nx - 1, i1);i++){
    if (!g[j*walk.nx + i]) continue;
    const cx = walk.x0 + (i + 0.5)*CELL - x, cz = walk.z0 + (j + 0.5)*CELL - z;
    if (cx*cx + cz*cz <= BODY_R*BODY_R) return true;
  }
  return false;
}
function freeSpotNear(x, z){
  for (let k=0;k<900;k++){ const a = k*2.39996, r = 0.06*Math.sqrt(k), px = x + Math.cos(a)*r, pz = z + Math.sin(a)*r; if (!walkBlocked(px, pz)) return [px, pz]; }
  return [x, z];
}
// HUD: title, keys, crosshair and a small plan with your position
const walkHud = document.createElement('div');
walkHud.id = 'walkHud'; walkHud.hidden = true;
walkHud.innerHTML = `<div class="walk-top"><div><b id="walkTitle">Walking inside</b><span>W A S D move · mouse looks around · Shift runs · M frees the mouse · click the map to go there · Esc leaves</span></div><button type="button" id="walkLeave">Leave ✕</button></div>
  <div class="walk-cross" aria-hidden="true"></div><div class="walk-hint" id="walkHint">Click to look around with the mouse</div>
  <div class="walk-map" id="walkMap" title="Click to go there"><div id="walkMapSvg"></div><i id="walkMe"></i><i id="walkAim"></i></div>`;
document.body.appendChild(walkHud);
function walkMap(){
  const host = $('walkMapSvg'); host.innerHTML = planCutSVG(false);
  host.parentElement.style.aspectRatio = `${current.W + 2.4} / ${current.D + 2.4}`;
}
function enterWalk(){
  if (!current || !chosen) return false;
  setPlacing(false);
  walk.saved = {pos:camera.position.clone(), target:controls.target.clone(), fov:camera.fov, shift:viewShift, rotate:controls.autoRotate, order:camera.rotation.order};
  tween = null; controls.enabled = false; controls.autoRotate = false; viewShift = 0;
  camera.fov = 70; applyShift();
  buildWalkGrid(); walk.lastGrid = performance.now();
  // start beside the person if one is placed, else in the middle of the living room, facing into the room
  const r = current.rooms.find(r => r.type === 'living') || current.rooms[0];
  let sx = (r.x0 + r.x1)/2 - OX, sz = (r.z0 + r.z1)/2 - OZ;
  if (person.placed){ sx = person.group.position.x; sz = person.group.position.z + 0.8; }
  const [fx, fz] = freeSpotNear(sx, sz);
  walk.pos.set(fx, EYE, fz); walk.yaw = 0; walk.pitch = -0.08; walk.keys.clear(); walk.glide = null; $('walkAim').hidden = true;
  camera.rotation.order = 'YXZ';
  walk.on = true;
  $('walkTitle').textContent = `Walking inside · ${current.variant.name} · ${current.n} bed`;
  walkMap();
  document.body.classList.add('walking');
  walkHud.hidden = false; $('walkHint').hidden = false;
  return true;
}
function exitWalk(){
  if (!walk.on) return;
  walk.on = false; walk.keys.clear();
  if (document.pointerLockElement) document.exitPointerLock();
  const sv = walk.saved;
  camera.rotation.order = sv.order; camera.fov = sv.fov;
  camera.position.copy(sv.pos); controls.target.copy(sv.target); viewShift = sv.shift; applyShift();
  controls.enabled = true; controls.autoRotate = sv.rotate; controls.update();
  document.body.classList.remove('walking');
  walkHud.hidden = true;
}
// the small plan: click (or drag) to move there; a spot inside furniture or a wall becomes the nearest free floor
function mapToPlan(e){
  const r = $('walkMap').getBoundingClientRect();
  const fx = clamp((e.clientX - r.left)/r.width, 0, 1), fz = clamp((e.clientY - r.top)/r.height, 0, 1);
  return [fx*(current.W + 2.4) - 1.2 - OX, fz*(current.D + 2.4) - 1.2 - OZ];
}
let mapDrag = false;
function goToMap(e){
  if (!walk.on) return;
  const [x, z] = mapToPlan(e), [gx, gz] = freeSpotNear(x, z);
  walk.glide = {from:walk.pos.clone(), x:gx, z:gz, t:0};
  const aim = $('walkAim'); aim.style.left = ((gx + OX + 1.2)/(current.W + 2.4)*100) + '%'; aim.style.top = ((gz + OZ + 1.2)/(current.D + 2.4)*100) + '%'; aim.hidden = false;
}
$('walkMap').addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); mapDrag = true; $('walkMap').setPointerCapture(e.pointerId); goToMap(e); });
$('walkMap').addEventListener('pointermove', e => { if (mapDrag) goToMap(e); });
$('walkMap').addEventListener('pointerup', () => { mapDrag = false; });
$('walkMap').addEventListener('pointercancel', () => { mapDrag = false; });
function stepWalk(dt, now){
  if (now - walk.lastGrid > 1500){ buildWalkGrid(); walk.lastGrid = now; walkMap(); }   // the home may still be changing
  const k = walk.keys, run = k.has('ShiftLeft') || k.has('ShiftRight') ? 3.2 : 1.5;
  if (k.has('ArrowLeft')) walk.yaw += 1.8*dt;
  if (k.has('ArrowRight')) walk.yaw -= 1.8*dt;
  // a short glide to a spot picked on the map (walking keys take over at once)
  if (walk.glide){
    const g = walk.glide; g.t = Math.min(1, g.t + dt/0.45); const e = g.t*g.t*(3 - 2*g.t);
    walk.pos.x = g.from.x + (g.x - g.from.x)*e; walk.pos.z = g.from.z + (g.z - g.from.z)*e;
    if (g.t >= 1){ walk.glide = null; $('walkAim').hidden = true; }
  }
  const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
  const sd = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
  if (f || sd){
    if (walk.glide){ walk.glide = null; $('walkAim').hidden = true; }
    const len = Math.hypot(f, sd), sp = run*dt/len;
    const fx = -Math.sin(walk.yaw), fz = -Math.cos(walk.yaw), rx = Math.cos(walk.yaw), rz = -Math.sin(walk.yaw);
    const dx = (fx*f + rx*sd)*sp, dz = (fz*f + rz*sd)*sp;
    // try each direction on its own, so you slide along a wall instead of sticking to it
    if (!walkBlocked(walk.pos.x + dx, walk.pos.z)) walk.pos.x += dx;
    if (!walkBlocked(walk.pos.x, walk.pos.z + dz)) walk.pos.z += dz;
  }
  camera.position.copy(walk.pos);
  camera.rotation.set(walk.pitch, walk.yaw, 0, 'YXZ');
  const me = $('walkMe');
  me.style.left = ((walk.pos.x + OX + 1.2)/(current.W + 2.4)*100) + '%';
  me.style.top = ((walk.pos.z + OZ + 1.2)/(current.D + 2.4)*100) + '%';
  me.style.transform = `translate(-50%, -50%) rotate(${-walk.yaw}rad)`;
}
const WALK_KEYS = new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','ShiftLeft','ShiftRight','Space','PageUp','PageDown','Slash']);
window.addEventListener('keydown', e => {
  if (!walk.on) return;
  if (e.key === 'Escape'){ e.preventDefault(); e.stopImmediatePropagation(); exitWalk(); return; }
  if (e.code === 'KeyM'){ e.preventDefault(); e.stopImmediatePropagation(); if (document.pointerLockElement) document.exitPointerLock(); return; }
  if (WALK_KEYS.has(e.code)){ e.preventDefault(); e.stopImmediatePropagation(); walk.keys.add(e.code); }
}, true);
window.addEventListener('keyup', e => { if (walk.on) walk.keys.delete(e.code); }, true);
window.addEventListener('blur', () => walk.keys.clear());
// mouse look: pointer lock after a click; dragging works too when the browser refuses the lock
renderer.domElement.addEventListener('click', () => { if (walk.on && !document.pointerLockElement && renderer.domElement.requestPointerLock) renderer.domElement.requestPointerLock(); });
document.addEventListener('pointerlockchange', () => {
  walk.locked = document.pointerLockElement === renderer.domElement;
  if (walk.on) $('walkHint').hidden = walk.locked;
  if (walk.on) $('walkHint').textContent = 'Click the view to look around · click the map to go somewhere · Esc leaves';
});
const look = (dx, dy) => { walk.yaw -= dx*0.0022; walk.pitch = clamp(walk.pitch - dy*0.0022, -1.25, 1.25); };
document.addEventListener('mousemove', e => { if (walk.on && walk.locked) look(e.movementX, e.movementY); });
renderer.domElement.addEventListener('pointerdown', e => { if (walk.on && !walk.locked) walk.drag = [e.clientX, e.clientY]; });
window.addEventListener('pointermove', e => { if (walk.on && walk.drag && !walk.locked){ look(e.clientX - walk.drag[0], e.clientY - walk.drag[1]); walk.drag = [e.clientX, e.clientY]; } });
window.addEventListener('pointerup', () => { walk.drag = null; });
$('walkLeave').addEventListener('click', exitWalk);
const walkBtn = $('walkEnter');
if (walkBtn) walkBtn.addEventListener('click', () => {
  if (!enterWalk()) $('grResMeta').textContent = 'Choose a floor plan on the Interact page first, then walk inside.';
});

/* =====================================================================
   Main loop
   ===================================================================== */
let last = performance.now();
const _p = new THREE.Vector3(), rotEl = $('grRotation');
function loop(now){
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, (now - last)/1000); last = now;
  if (!stageVisible && !source) return;

  stepVideo();
  const samples = camGate(now, gatherSamples(now, dt));
  if (source) drawPreview(now);
  archiveTick(now, samples);
  if (source) drawGhost(now);
  trackerLabel(samples.length);

  if (current){
    const R = +$('grReach').value, str0 = +$('grStrength').value, hh = +$('grHeight').value;
    for (const s of samples){
      const t = getTracker(s.key, s.hand);
      t.reach = s.reach || 1;
      let tx, ty, tz;
      if (s.world){ tx = s.world.x; ty = s.world.y; tz = s.world.z; }
      else {
        tx = (s.cx - 0.5)*current.W*1.1;
        if (mapping === 'plan'){ ty = hh; tz = (s.cy - 0.5)*current.D*1.1; }
        else { ty = (1 - s.cy)*H*1.25 - H*0.1; tz = -current.D/2 - 0.2 + s.depthT*current.D*1.05; }
      }
      if (now - t.lastSeen > 400){ t.pos.set(tx, ty, tz); t.trail.length = 0; t.t2d.length = 0; }
      t.prev.copy(t.pos);
      const a = 1 - Math.exp(-12*dt), az = s.world ? a : 1 - Math.exp((mapping === 'plan' ? -12 : -3.5)*dt);
      t.pos.x += (tx - t.pos.x)*a; t.pos.y += (ty - t.pos.y)*a; t.pos.z += (tz - t.pos.z)*az;
      t.vel.copy(t.pos).sub(t.prev).divideScalar(Math.max(dt, 1e-3));
      t.lastSeen = now;
      if (chosen){
        const speed = t.vel.length();
        if (speed > 0.05) applyForce(t.pos, t.vel, str0*clamp(speed/4, 0.15, 1.5)*s.weight, R*t.reach, dt, sign);
      }
      const lp = t.trail[t.trail.length-1];
      if (!lp || lp.distanceToSquared(t.pos) > 0.0004){ t.trail.push(t.pos.clone()); if (t.trail.length > TRAIL_N) t.trail.shift(); }
      if (s.cx !== undefined){ t.t2d.push([s.cx, s.cy]); if (t.t2d.length > 40) t.t2d.shift(); }
    }
    relax(+$('grRelax').value, dt);
    stepMorphs(dt);
    stepPaint(dt);
    commit();
    stepPulses(dt);
    structGroup.visible = showStruct && !structHold;
    if (ceiling && ceiling.line) ceiling.line.visible = ceiling.mesh.visible;

    let lightT = null;
    trackers.forEach(t => {
      const active = chosen && source && now - t.lastSeen < 600;
      t.alpha += ((active ? 1 : 0) - t.alpha)*(1 - Math.exp(-8*dt));
      const on = t.alpha > 0.02;
      t.dot.visible = on; t.dot.position.copy(t.pos); t.dot.scale.setScalar(0.4 + 0.6*t.alpha);
      if (t.ball){ t.ball.visible = showBall && on; t.ball.position.copy(t.pos); t.ball.scale.setScalar(R*(t.reach || 1)*t.alpha); }
      t.line.visible = showTrail && on && t.trail.length > 1;
      if (t.line.visible) updateTrail(t);
      if (t.hand && t.alpha > 0.05 && !lightT) lightT = t;
    });
    handLight.intensity = lightT ? 0.7*lightT.alpha : 0;
    if (lightT) handLight.position.copy(lightT.pos);

    $('grWallShift').textContent = maxWall.toFixed(2) + ' M';
    $('grSlabShift').textContent = maxSlab.toFixed(2) + ' M';
    $('grObjShift').textContent = maxObj.toFixed(2) + ' M';
  }

  if (walk.on) stepWalk(dt, now);
  else { stepTween(dt); controls.update(); }
  renderer.render(scene, camera);
  clipFrame(now);

  const az = Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z)*180/Math.PI;
  const deg = Math.round((az + 360) % 360) + '°';
  if (rotEl.textContent !== deg) rotEl.textContent = deg;

  const showLabels = chosen && currentPreset === 'shape' && $('grLabelsToggle').checked && !walk.on, w = stage.clientWidth, h = stage.clientHeight;
  const showTags = chosen && currentPreset === 'shape' && !walk.on;
  for (const it of tagItems){
    if (!showTags){ it.el.style.display = 'none'; continue; }
    _p.copy(it.pos).project(camera);
    it.el.style.display = _p.z < 1 ? 'block' : 'none';
    it.el.style.left = ((_p.x*0.5 + 0.5)*w).toFixed(1) + 'px'; it.el.style.top = ((-_p.y*0.5 + 0.5)*h).toFixed(1) + 'px';
  }
  for (const it of labelItems){
    if (!showLabels){ it.el.style.display = 'none'; continue; }
    _p.copy(it.pos).project(camera);
    const vis = _p.z < 1;
    it.el.style.display = vis ? 'block' : 'none';
    if (vis){ it.el.style.left = ((_p.x*0.5 + 0.5)*w).toFixed(1) + 'px'; it.el.style.top = ((-_p.y*0.5 + 0.5)*h).toFixed(1) + 'px'; }
  }
}

renderBeds();
showPlans(chosenBeds);
applyLights();
setStep(1);
goPreset('hero', true);
stageMsg('CHOOSE A FLOOR PLAN TO BEGIN · HOVER A PLAN TO PREVIEW IT');
requestAnimationFrame(loop);
})();
