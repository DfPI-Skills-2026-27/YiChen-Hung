/* Gesture Room — floor-plan generator for "Objects in Motion".
   Builds four whole-floor layouts for 1–4 bedrooms (rooms, walls, doors, furniture)
   and draws them as SVG plans. Exposes window.GestureRoomPlans for gesture_room.js. */
(() => {
'use strict';
const clamp = (v,a,b) => Math.max(a, Math.min(b, v));
const r3 = v => Math.round(v*1000)/1000;


/* =====================================================================
   Palette and room types
   ===================================================================== */
const COL = {
  // white-model palette: near-identical whites, a touch darker for thin/dark elements
  wood:'#f2f1ed', dark:'#dcdbd6', fabric:'#f7f6f3', white:'#f5f4f0', grey:'#efeeea',
  terra:'#f3f2ee', green:'#f1f0ec', steel:'#eae9e5', glass:'#e6e7e7', tile:'#f2f2f0'
};
const H = 2.7;               // ceiling height (m)
const DOOR_W = 0.9, DOOR_H = 2.1;

const TYPES = {
  living:  {label:'Living',   floor:'#f1f0ec'},
  kitchen: {label:'Kitchen',  floor:'#f1f0ec'},
  bed:     {label:'Bedroom',  floor:'#f1f0ec'},
  bath:    {label:'Bathroom', floor:'#f1f0ec'},
  corridor:{label:'Corridor', floor:'#f1f0ec'},
  hall:    {label:'Entry',    floor:'#f1f0ec'},
  study:   {label:'Study',    floor:'#f1f0ec'},
  utility: {label:'Utility',  floor:'#f1f0ec'}
};
const CIRCULATION = new Set(['corridor','hall','living']);

/* =====================================================================
   Floor-plan generator
   A plan is packed as rows (or columns) of rooms. Walls, doors and
   furniture are then derived from the room rectangles.
   ===================================================================== */
function R(type, w, name, flex){ return {type, w, name: name || TYPES[type].label, flex: !!flex}; }
function bedrooms(n){
  const a = [];
  for (let i=0;i<n;i++) a.push(R('bed', i===0 ? 3.6 : 3.1, n>1 ? `Bedroom ${i+1}` : 'Bedroom'));
  return a;
}
const widthOf = list => list.reduce((s,r) => s + r.w, 0);
function greedy(list, A, B){ list.forEach(r => (widthOf(A) <= widthOf(B) ? A : B).push(r)); }

function pack(rows, transpose){
  const widths = rows.map(r => widthOf(r.rooms));
  let W = Math.max(...widths.filter((w,i) => !rows[i].full));
  const rooms = [];
  let z = 0, fillers = 0;
  rows.forEach((row, ri) => {
    let list = row.rooms.map(r => ({...r}));
    if (row.full) list = [{...list[0], w: W}];
    else {
      const extra = W - widths[ri];
      if (extra > 2.4) {
        fillers++;
        list.push(fillers === 1 ? R('study', extra) : R('utility', extra));
      } else if (extra > 0) {
        (list.find(r => r.flex) || list[list.length-1]).w += extra;
      }
    }
    let x = 0;
    list.forEach(r => { rooms.push({...r, x0:r3(x), x1:r3(x + r.w), z0:r3(z), z1:r3(z + row.depth)}); x += r.w; });
    z += row.depth;
  });
  let D = z;
  if (transpose) {
    rooms.forEach(r => { [r.x0, r.z0] = [r.z0, r.x0]; [r.x1, r.z1] = [r.z1, r.x1]; });
    [W, D] = [D, W];
  }
  return {rooms, W:r3(W), D:r3(D)};
}

const VARIANTS = [
  { key:'corridor', name:'Corridor', desc:'A central corridor runs the length of the flat; every room opens off it.',
    make(n){
      const r0 = [R('living',4.8,null,true), R('kitchen',3.0)], r2 = [R('bath',2.2)];
      greedy(bedrooms(n), r2, r0);
      if (n >= 3) r2.push(R('bath',2.0,'Bathroom 2'));
      return pack([{depth:4.3, rooms:r0}, {depth:1.3, full:true, rooms:[R('corridor',1)]}, {depth:3.5, rooms:r2}]);
    }},
  { key:'open', name:'Open Plan', desc:'Kitchen and living merge into one large room; the bedrooms open straight off it.',
    make(n){
      const beds = bedrooms(n); beds[0].flex = true;
      const r0 = [R('kitchen',3.2), R('living',5.2,null,true)], r1 = [R('bath',2.2)];
      greedy(beds, r1, r0);
      if (n >= 3) r1.push(R('bath',2.0,'Bathroom 2'));
      return pack([{depth:4.6, rooms:r0}, {depth:3.5, rooms:r1}]);
    }},
  { key:'split', name:'Split Bedrooms', desc:'The main bedroom and the others sit at opposite ends, with living in between.',
    make(n){
      const beds = bedrooms(n);
      const r0 = [beds[0], R('living',5.0,null,true)];
      if (n >= 2) r0.push(beds[1]);
      const r1 = [R('bath',2.2), R('kitchen',3.0), R('hall',2.0,'Entry'), ...beds.slice(2)];
      if (n >= 3) r1.push(R('bath',2.0,'Bathroom 2'));
      return pack([{depth:4.4, rooms:r0}, {depth:3.4, rooms:r1}]);
    }},
  { key:'central', name:'Central Living', desc:'Living and kitchen form a spine down the middle, bedrooms in wings on either side.',
    make(n){
      const c0 = [], c1 = [R('living',4.6,null,true), R('kitchen',3.0)], c2 = [R('hall',2.0,'Entry'), R('bath',2.4)];
      greedy(bedrooms(n), c0, c2);
      if (n >= 3) c2.push(R('bath',2.0,'Bathroom 2'));
      return pack([{depth:3.4, rooms:c0}, {depth:5.0, rooms:c1}, {depth:3.2, rooms:c2}], true);
    }}
];

// Split room edges into wall segments; each knows the room on its + and - side.
function wallSegments(rooms){
  const out = [];
  ['v','h'].forEach(o => {
    const lines = new Map();
    const add = (c,a,b,i,side) => {
      const k = c.toFixed(3);
      if (!lines.has(k)) lines.set(k, {c, list:[]});
      lines.get(k).list.push({a,b,i,side});
    };
    rooms.forEach((r,i) => {
      if (o === 'v'){ add(r.x0, r.z0, r.z1, i, 'pos'); add(r.x1, r.z0, r.z1, i, 'neg'); }
      else          { add(r.z0, r.x0, r.x1, i, 'pos'); add(r.z1, r.x0, r.x1, i, 'neg'); }
    });
    lines.forEach(({c, list}) => {
      const pts = [...new Set(list.flatMap(e => [e.a, e.b]).map(v => v.toFixed(3)))].map(Number).sort((a,b) => a-b);
      let cur = null;
      for (let k=0;k<pts.length-1;k++){
        const a = pts[k], b = pts[k+1], m = (a+b)/2;
        const find = s => { const e = list.find(e => e.side === s && e.a < m && e.b > m); return e ? e.i : -1; };
        const pos = find('pos'), neg = find('neg');
        if (pos < 0 && neg < 0){ cur = null; continue; }
        if (cur && cur.pos === pos && cur.neg === neg && Math.abs(cur.b - a) < 1e-6) cur.b = b;
        else { cur = {o, c, a, b, pos, neg}; out.push(cur); }
      }
    });
  });
  return out;
}

// Connect every room with a door, preferring circulation spaces (spanning tree).
function connectRooms(rooms, segs){
  const inner = segs.filter(s => s.pos >= 0 && s.neg >= 0 && (s.b - s.a) >= 1.0);
  const isCirc = i => CIRCULATION.has(rooms[i].type);
  const isLK = (a,b) => { const t = [rooms[a].type, rooms[b].type].sort().join(); return t === 'kitchen,living'; };
  let root = rooms.findIndex(r => r.type === 'corridor');
  if (root < 0) root = rooms.findIndex(r => r.type === 'hall');
  if (root < 0) root = rooms.findIndex(r => r.type === 'living');
  const visited = new Set([root]);
  for (;;){
    let best = null, bestScore = -Infinity;
    for (const s of inner){
      let child, parent;
      if (visited.has(s.pos) && !visited.has(s.neg)){ parent = s.pos; child = s.neg; }
      else if (visited.has(s.neg) && !visited.has(s.pos)){ parent = s.neg; child = s.pos; }
      else continue;
      const pt = rooms[parent].type, ct = rooms[child].type;
      let score = (s.b - s.a);
      if (isLK(child, parent)) score += 300;
      if (isCirc(child)) score += 100;
      if (isCirc(parent)) score += 50;
      if (ct === 'bath' && pt === 'bed') score += 30;       // en-suite is fine
      if (ct === 'bath' && pt === 'kitchen') score -= 60;   // avoid bathroom off the kitchen
      if (pt === 'bed' && ct !== 'bath') score -= 20;       // avoid walking through a bedroom
      if (score > bestScore){ bestScore = score; best = {s, child, parent}; }
    }
    if (!best) break;
    visited.add(best.child);
    const s = best.s;
    if (isLK(best.child, best.parent)) s.open = true;
    else s.door = {m: (s.a + s.b)/2, w: Math.min(DOOR_W, s.b - s.a - 0.1), into: s.pos === best.child ? 1 : -1};
  }
  // Kitchen and living always flow into each other
  inner.forEach(s => { if (isLK(s.pos, s.neg)){ s.open = true; s.door = null; } });
  // Front door on the circulation room, preferring the side facing the viewer
  const ext = segs.filter(s => (s.pos === root) !== (s.neg === root) && (s.pos < 0 || s.neg < 0) && (s.b - s.a) >= 1.2);
  ext.sort((p,q) => {
    const sc = s => (s.o === 'h' && s.neg === root ? 2 : 0) + (s.o === 'h' ? 1 : 0);
    return sc(q) - sc(p);
  });
  if (ext[0]){ const s = ext[0]; s.door = {m:(s.a+s.b)/2, w:1.0, into: s.pos === root ? 1 : -1, entrance:true}; }
  return root;
}

function finalizePlan(base, variant, n){
  const plan = {...base, variant, n};
  const rooms = plan.rooms;
  rooms.forEach(r => r.doorSides = new Set());
  plan.segs = wallSegments(rooms);
  plan.root = connectRooms(rooms, plan.segs);
  plan.segs.forEach(s => {
    if (!(s.door || s.open)) return;
    if (s.pos >= 0) rooms[s.pos].doorSides.add(s.o === 'v' ? 'W' : 'N');
    if (s.neg >= 0) rooms[s.neg].doorSides.add(s.o === 'v' ? 'E' : 'S');
  });
  // Wall pieces (split around doors, with a header above each door)
  plan.pieces = [];
  plan.segs.forEach(s => {
    if (s.open) return;
    const exterior = s.pos < 0 || s.neg < 0;
    const t = exterior ? 0.2 : 0.1, e = exterior ? 0.1 : 0;
    const A = s.a - e, B = s.b + e, list = [];
    if (s.door){
      const d0 = s.door.m - s.door.w/2, d1 = s.door.m + s.door.w/2;
      list.push([A, d0, 0, H], [d1, B, 0, H], [d0, d1, DOOR_H, H]);
    } else list.push([A, B, 0, H]);
    list.forEach(p => { if (p[1] - p[0] > 0.02) plan.pieces.push({o:s.o, c:s.c, a:p[0], b:p[1], y0:p[2], y1:p[3], t, exterior}); });
  });
  plan.parts = [];
  rooms.forEach((r,i) => plan.parts.push(...furnish(r, i)));
  plan.area = rooms.reduce((s,r) => s + (r.x1-r.x0)*(r.z1-r.z0), 0);
  plan.baths = rooms.filter(r => r.type === 'bath').length;
  return plan;
}

/* =====================================================================
   Furniture (in layout coordinates; y = bottom of the part)
   ===================================================================== */
function B(w,h,d,x,y,z,c){ return {t:'box', s:[w,h,d], p:[x,y+h/2,z], c}; }
function C(rb,h,x,y,z,c,rt){ return {t:'cyl', s:[rb,h,rt===undefined?rb:rt], p:[x,y+h/2,z], c}; }
function S(r,x,y,z,c){ return {t:'sph', s:[r], p:[x,y+r,z], c}; }

function furnish(room, idx){
  const parts = [];
  const w = room.x1 - room.x0, d = room.z1 - room.z0;
  const cx = (room.x0 + room.x1)/2, cz = (room.z0 + room.z1)/2;
  // A frame per wall: U runs along the wall, V points into the room
  const FR = {
    N:{o:[cx, room.z0], U:[1,0],  V:[0,1],  L:w, Dp:d},
    S:{o:[cx, room.z1], U:[-1,0], V:[0,-1], L:w, Dp:d},
    W:{o:[room.x0, cz], U:[0,-1], V:[1,0],  L:d, Dp:w},
    E:{o:[room.x1, cz], U:[0,1],  V:[-1,0], L:d, Dp:w}
  };
  const OPP = {N:'S', S:'N', W:'E', E:'W'};
  const need = {bed:2.5, living:2.6, kitchen:1.4, bath:1.2, study:1.5, utility:1.0, hall:1.0, corridor:0.8}[room.type] || 1;
  const order = ['N','W','E','S'];
  const side = order.find(k => !room.doorSides.has(k) && FR[k].Dp >= need && FR[k].L >= 1.2)
            || order.slice().sort((a,b) => FR[b].L - FR[a].L)[0];
  const f = FR[side], inset = 0.1;
  const L = f.L - 0.2, Dp = f.Dp - 0.2;
  const alongX = f.U[0] !== 0;
  const P = (u,v) => [f.o[0] + f.U[0]*u + f.V[0]*(v+inset), f.o[1] + f.U[1]*u + f.V[1]*(v+inset)];
  const box = (du,h,dv,u,y0,v,c) => { const [x,z] = P(u,v); parts.push(B(alongX?du:dv, h, alongX?dv:du, x, y0, z, c)); };
  const cyl = (rb,h,u,y0,v,c,rt) => { const [x,z] = P(u,v); parts.push(C(rb,h,x,y0,z,c,rt)); };
  const sph = (r,u,y0,v,c) => { const [x,z] = P(u,v); parts.push(S(r,x,y0,z,c)); };
  const oppFree = !room.doorSides.has(OPP[side]);

  switch (room.type){
    case 'bed': {
      const bw = L >= 2.8 ? 1.6 : (L >= 2.0 ? 1.2 : 0.9), bl = 2.0;
      box(bw, 0.3, bl, 0, 0, bl/2 + 0.05, COL.wood);
      box(bw - 0.1, 0.22, bl - 0.1, 0, 0.3, bl/2 + 0.05, COL.white);
      box(bw + 0.1, 0.95, 0.08, 0, 0, 0.04, COL.dark);
      if (bw >= 1.4){ box(bw/2 - 0.12, 0.14, 0.35, -bw/4, 0.52, 0.3, COL.fabric); box(bw/2 - 0.12, 0.14, 0.35, bw/4, 0.52, 0.3, COL.fabric); }
      else box(bw - 0.2, 0.14, 0.35, 0, 0.52, 0.3, COL.fabric);
      box(bw + 0.02, 0.06, 1.15, 0, 0.52, bl - 0.55, idx % 2 ? COL.green : COL.terra);
      if (L >= bw + 1.1){
        const u = bw/2 + 0.3;
        box(0.45, 0.5, 0.4, -u, 0, 0.22, COL.wood);
        box(0.45, 0.5, 0.4,  u, 0, 0.22, COL.wood);
        cyl(0.06, 0.22, u, 0.5, 0.22, COL.dark); cyl(0.14, 0.2, u, 0.72, 0.22, COL.white, 0.1);
      }
      if (oppFree && Dp >= bl + 1.3 && L >= 2.2) box(Math.min(1.8, L - 0.6), 2.1, 0.6, 0, 0, Dp - 0.3, COL.white);
      break;
    }
    case 'living': {
      const sw = clamp(L - 1.2, 1.6, 2.6);
      box(Math.min(L - 0.6, sw + 1.0), 0.012, Math.min(Dp - 1.0, 2.2), 0, 0, 1.5, COL.fabric);
      box(sw, 0.42, 0.9, 0, 0, 0.5, COL.grey);
      box(sw, 0.45, 0.2, 0, 0.42, 0.12, COL.grey);
      box(0.2, 0.62, 0.9, -(sw/2 - 0.1), 0, 0.5, COL.grey);
      box(0.2, 0.62, 0.9,  (sw/2 - 0.1), 0, 0.5, COL.grey);
      box(sw/2 - 0.25, 0.12, 0.62, -(sw/4 - 0.05), 0.42, 0.6, COL.fabric);
      box(sw/2 - 0.25, 0.12, 0.62,  (sw/4 - 0.05), 0.42, 0.6, COL.fabric);
      cyl(0.07, 0.38, 0, 0, 1.55, COL.dark); cyl(0.45, 0.05, 0, 0.38, 1.55, COL.wood);
      if (L >= 3.8 && Dp >= 3.2){
        const ua = Math.min(sw/2 + 0.65, L/2 - 0.45);
        box(0.8, 0.4, 0.8, ua, 0, 1.75, COL.terra);
        box(0.18, 0.45, 0.8, ua + 0.31, 0.4, 1.75, COL.terra);
      }
      if (oppFree && Dp >= 3.4){
        box(1.6, 0.5, 0.4, 0, 0, Dp - 0.22, COL.wood);
        box(1.3, 0.7, 0.05, 0, 0.55, Dp - 0.25, COL.dark);
      }
      if (L/2 - 0.3 > sw/2 + 0.25){
        const u = -(L/2 - 0.3);
        cyl(0.16, 0.03, u, 0, 0.3, COL.dark); cyl(0.015, 1.5, u, 0.03, 0.3, COL.dark); cyl(0.22, 0.3, u, 1.5, 0.3, COL.white, 0.16);
        const up = L/2 - 0.35;
        cyl(0.2, 0.42, up, 0, 0.35, COL.terra, 0.23); sph(0.34, up, 0.42, 0.35, COL.green);
      }
      break;
    }
    case 'kitchen': {
      const fridge = L >= 2.4;
      const cl = fridge ? L - 0.75 : L - 0.1, cu = fridge ? -0.375 : 0;
      if (fridge) box(0.7, 1.95, 0.66, L/2 - 0.36, 0, 0.34, COL.steel);
      box(cl, 0.88, 0.6, cu, 0, 0.3, COL.white);
      box(cl, 0.04, 0.63, cu, 0.88, 0.31, COL.dark);
      box(cl, 0.7, 0.35, cu, 1.45, 0.18, COL.white);
      box(Math.min(0.6, cl/3), 0.012, 0.5, cu + cl/4, 0.92, 0.3, '#2a2826');
      box(Math.min(0.5, cl/3), 0.012, 0.4, cu - cl/4, 0.92, 0.3, '#9aa3a8');
      if (Dp >= 2.9 && L >= 1.8){
        const tv = clamp(Dp*0.62, 1.7, Dp - 0.9);
        box(1.2, 0.04, 0.8, 0, 0.73, tv, COL.wood);
        [[-0.55,-0.35],[0.55,-0.35],[-0.55,0.35],[0.55,0.35]].forEach(([a,b]) => box(0.04, 0.73, 0.04, a, 0, tv + b, COL.dark));
        [-0.32, 0.32].forEach(u => { box(0.42, 0.04, 0.42, u, 0.45, tv + 0.62, COL.dark); box(0.42, 0.45, 0.04, u, 0.45, tv + 0.84, COL.dark); });
      }
      break;
    }
    case 'bath': {
      const ut = -L/2 + 0.32;
      box(0.38, 0.4, 0.55, ut, 0, 0.38, COL.white);
      box(0.4, 0.38, 0.18, ut, 0.4, 0.09, COL.white);
      if (L >= 1.6){
        const uv = ut + 0.8;
        box(0.6, 0.82, 0.46, uv, 0, 0.23, COL.wood);
        box(0.5, 0.05, 0.38, uv, 0.82, 0.23, COL.white);
        box(0.55, 0.7, 0.02, uv, 1.1, 0.01, COL.glass);
      }
      if (L >= 2.0 || Dp >= 2.2){
        const us = L >= 2.0 ? L/2 - 0.48 : 0, vs = L >= 2.0 ? 0.48 : Dp - 0.48;
        box(0.9, 0.06, 0.9, us, 0, vs, COL.tile);
        box(0.9, 1.9, 0.02, us, 0.06, vs + 0.45, COL.glass);
      }
      break;
    }
    case 'study': {
      const dw = Math.min(1.4, L - 0.4);
      box(dw, 0.04, 0.65, 0, 0.73, 0.35, COL.wood);
      box(0.04, 0.73, 0.6, -dw/2 + 0.04, 0, 0.35, COL.dark); box(0.04, 0.73, 0.6, dw/2 - 0.04, 0, 0.35, COL.dark);
      box(0.45, 0.05, 0.45, 0, 0.45, 1.0, COL.dark); box(0.45, 0.45, 0.05, 0, 0.5, 1.22, COL.dark);
      if (L >= 2.6){ box(0.9, 1.9, 0.35, L/2 - 0.5, 0, 0.18, COL.white); }
      cyl(0.16, 0.36, -L/2 + 0.3, 0, 0.3, COL.terra, 0.19); sph(0.28, -L/2 + 0.3, 0.36, 0.3, COL.green);
      break;
    }
    case 'utility': {
      box(0.6, 0.85, 0.6, -L/2 + 0.35, 0, 0.32, COL.white);
      cyl(0.2, 0.02, -L/2 + 0.35, 0.4, 0.62, COL.dark);
      box(Math.min(1.8, L - 1.0), 1.9, 0.4, 0.35, 0, 0.2, COL.wood);
      break;
    }
    case 'hall': {
      if (Dp >= 1.5) box(Math.min(1.2, L - 0.4), 0.45, 0.38, 0, 0, 0.2, COL.wood);
      cyl(0.04, 1.75, L/2 - 0.25, 0, 0.25, COL.dark);
      break;
    }
    case 'corridor': {
      box(Math.min(L - 1.0, 4.0), 0.01, 0.7, 0, 0, Dp/2, '#c7b49b');
      break;
    }
  }
  return parts;
}

const PLANS = {};
[1,2,3,4].forEach(n => { PLANS[n] = VARIANTS.map(v => finalizePlan(v.make(n), v, n)); });

/* =====================================================================
   Picker UI (bedroom count → four plans)
   ===================================================================== */
function planSVG(plan){
  const pad = 0.5, W = plan.W, D = plan.D;
  let s = `<svg viewBox="${-pad} ${-pad} ${W + pad*2} ${D + pad*2}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">`;
  plan.rooms.forEach(r => {
    s += `<rect x="${r.x0}" y="${r.z0}" width="${r3(r.x1-r.x0)}" height="${r3(r.z1-r.z0)}" fill="${TYPES[r.type].floor}"/>`;
  });
  plan.pieces.forEach(p => {
    if (p.y0 > 0) return; // door headers are not drawn in plan
    if (p.o === 'v') s += `<rect x="${r3(p.c - p.t/2)}" y="${r3(p.a)}" width="${p.t}" height="${r3(p.b - p.a)}" fill="#121416"/>`;
    else             s += `<rect x="${r3(p.a)}" y="${r3(p.c - p.t/2)}" width="${r3(p.b - p.a)}" height="${p.t}" fill="#121416"/>`;
  });
  plan.segs.forEach(sg => {
    if (!sg.door) return;
    const {m, w, into} = sg.door, c = sg.c;
    let d;
    if (sg.o === 'v'){
      const z0 = m - w/2, z1 = m + w/2;
      d = `M${c} ${z0} L${c + into*w} ${z0} A${w} ${w} 0 0 ${into > 0 ? 1 : 0} ${c} ${z1}`;
    } else {
      const x0 = m - w/2, x1 = m + w/2;
      d = `M${x0} ${c} L${x0} ${c + into*w} A${w} ${w} 0 0 ${into > 0 ? 0 : 1} ${x1} ${c}`;
    }
    s += `<path d="${d}" fill="none" stroke="${sg.door.entrance ? '#121416' : '#121416'}" stroke-width="0.035"/>`;
  });
  plan.rooms.forEach(r => {
    const rw = r.x1 - r.x0, fs = clamp(Math.min(rw, r.z1 - r.z0)/5.2, 0.24, 0.42);
    const name = r.name.replace('Bedroom','Bed').replace('Bathroom','Bath');
    s += `<text x="${r3((r.x0+r.x1)/2)}" y="${r3((r.z0+r.z1)/2 + fs*0.35)}" font-size="${r3(fs)}" text-anchor="middle" font-family="Inter, sans-serif" font-weight="500" fill="#7a8087">${name}</text>`;
  });
  return s + '</svg>';
}

window.GestureRoomPlans = {PLANS, planSVG, TYPES, H};
})();
