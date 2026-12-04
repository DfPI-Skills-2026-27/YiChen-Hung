/* Results history — "05 · History" in Dancing House.
   Every Gesture Room result is sent to the local server, which keeps it in generated/history/<id>/
   (pictures as files, details in record.json). This page lists all of them, newest first, grouped by day,
   and survives reloads. gesture_room.js calls window.ResultsHistory.save(...) when a result is finished. */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const SESSION = Date.now().toString(36);   // one id per page load, so "This session" can be filtered
const state = {items:[], filter:'all', loading:false};

// The 3D snapshot is the size of the window (often 2–4 MB as PNG): store it as a smaller JPG on a light ground
function shrink(dataUrl, maxW, bg){
  return new Promise(resolve => {
    if (!dataUrl) return resolve(null);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, maxW/img.width), c = document.createElement('canvas');
      c.width = Math.round(img.width*k); c.height = Math.round(img.height*k);
      const x = c.getContext('2d'); x.fillStyle = bg; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.88));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

// an interactive model: drag to rotate, scroll to zoom, right-drag to pan.
// Directional studio light and a full shadow give the walls the same light-and-shade as the live view.
// Models saved before the colour fix (linear = false) carry too-bright colours, so they get less exposure.
const viewerTag = (src, poster, linear) => `<model-viewer src="${esc(src)}"${poster ? ` poster="${esc(poster)}"` : ''} camera-controls touch-action="pan-y" camera-orbit="35deg 55deg auto" environment-image="legacy" tone-mapping="aces" shadow-intensity="1" shadow-softness="0.6" exposure="${linear ? 0.95 : 0.55}" interaction-prompt="none" alt="Saved 3D result"></model-viewer>`;

async function save(payload){
  const images = {...(payload.images || {})};
  if (images.view) images.view = await shrink(images.view, 1600, '#e9ebee');
  for (const k of Object.keys(images)) if (!images[k]) delete images[k];
  const r = await fetch('/api/history', {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...payload, images, record:{...(payload.record || {}), session:SESSION}})});
  const d = await r.json().catch(() => ({error:'Bad reply from the server'}));
  if (!r.ok || d.error) throw Error(d.error || 'HTTP ' + r.status);
  state.items.unshift(d.record);
  render();
  return d.record;
}

async function load(){
  if (state.loading) return;
  state.loading = true;
  try {
    const r = await fetch('/api/history');
    const d = await r.json();
    if (!r.ok || d.error) throw Error(d.error || 'HTTP ' + r.status);
    state.items = d.items || [];
    render();
  } catch(e){
    $('histMeta').textContent = 'History unavailable';
    $('histList').innerHTML = `<p class="res-empty">Could not load saved results (${esc(e.message)}). Is the newest catalog_server.py running?</p>`;
  } finally { state.loading = false; }
}

const dayKey = rec => String(rec.saved || '').slice(0, 10);
const timeOf = rec => String(rec.saved || '').slice(11, 16);
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
function dayLabel(key){
  const d = new Date(key + 'T12:00:00');
  if (isNaN(d)) return key;
  if (key === todayKey()) return 'Today';
  return d.toLocaleDateString([], {weekday:'short', day:'numeric', month:'short', year:'numeric'});
}
function visible(){
  if (state.filter === 'today') return state.items.filter(r => dayKey(r) === todayKey());
  if (state.filter === 'session') return state.items.filter(r => r.session === SESSION);
  return state.items;
}
const swatches = pal => pal ? `<span><i style="background:${esc(pal.wall)}"></i><i style="background:${esc(pal.floor)}"></i><i style="background:${esc(pal.furniture)}"></i> wall · floor · furniture</span>` : '';

function card(rec){
  const f = rec.files || {}, main = f.view || f.result || f.traj || '';
  const thumb = (src, cls, alt) => `<span class="${cls}">${src ? `<img loading="lazy" src="${esc(src)}" alt="${esc(alt)}">` : ''}</span>`;
  const sim = Number.isFinite(rec.similarity) ? ` · ${rec.similarity}%` : '';
  return `<article class="hist-card" data-id="${esc(rec.id)}">
    <button type="button" class="hist-main" data-open="${esc(rec.id)}" aria-label="Open result ${esc(rec.label || '')}">${main ? `<img loading="lazy" src="${esc(main)}" alt="">` : ''}${f.replay ? '<span class="hist-play">▶ Replay</span>' : ''}</button>
    <div class="hist-strip">${thumb(f.traj, 'traj', 'Movement trajectory')}${thumb(rec.photoUrl, 'photo', 'Archive photo')}${thumb(f.result, 'plan', 'Result plan')}</div>
    <div class="hist-cap"><b>${esc(rec.label || '—')} · ${esc(timeOf(rec))}</b>
      <span>${esc(rec.plan || '')}${rec.room ? ' · ' + esc(rec.room) : ''}</span>
      <span>Mood: ${esc(rec.moodLabel || '—')}${esc(sim)}</span>${swatches(rec.pal)}</div>
    <div class="hist-actions">${f.model ? `<button type="button" class="hist-3d" data-model="${esc(rec.id)}">Rotate in 3D ↻</button>` : `<button type="button" data-open="${esc(rec.id)}" title="This result was saved before 3D models were kept">Open</button>`}<button type="button" class="hist-del" data-del="${esc(rec.id)}">Delete</button></div>
  </article>`;
}

function render(){
  const list = visible(), host = $('histList');
  const total = state.items.length;
  $('histMeta').textContent = total ? `${total} result${total === 1 ? '' : 's'} saved${list.length !== total ? ` · ${list.length} shown` : ''}` : 'Nothing saved yet';
  if (!list.length){
    host.innerHTML = `<p class="res-empty">${total ? 'No results for this filter.' : 'Results from the gesture room are saved here automatically, one per movement.'}</p>`;
    return;
  }
  const days = new Map();
  for (const r of list){ const k = dayKey(r); if (!days.has(k)) days.set(k, []); days.get(k).push(r); }
  host.innerHTML = [...days].map(([k, recs]) =>
    `<section class="hist-day-block"><h3 class="hist-day"><b>${esc(dayLabel(k))}</b><span>${recs.length} result${recs.length === 1 ? '' : 's'}</span></h3><div class="hist-grid">${recs.map(card).join('')}</div></section>`).join('');
}

/* ---------- detail view: every picture of one result ---------- */
const detail = document.createElement('div');
detail.className = 'hist-detail'; detail.hidden = true;
detail.innerHTML = '<div class="hist-detail-body" role="dialog" aria-modal="true" aria-label="Saved result"></div><button type="button" class="hist-detail-close" aria-label="Close">✕</button>';
document.body.appendChild(detail);
const closeDetail = () => { detail.hidden = true; detail.querySelector('.hist-detail-body').innerHTML = ''; };   // emptying it stops the replay
detail.addEventListener('click', e => { if (e.target === detail || e.target.closest('.hist-detail-close')) closeDetail(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !detail.hidden) closeDetail(); });

function openDetail(id){
  const rec = state.items.find(r => r.id === id); if (!rec) return;
  const f = rec.files || {};
  const fig = (cls, src, title, sub, contain) => `<figure class="res-fig ${cls}"><a class="res-media" href="${esc(src || '#')}" target="_blank" rel="noopener" title="Open full size">${src ? `<img src="${esc(src)}" alt=""${contain ? ' style="object-fit:contain"' : ''}>` : '<span class="res-noimg"></span>'}</a><figcaption><b>${esc(title)}</b>${sub ? `<span>${sub}</span>` : ''}</figcaption></figure>`;
  const clip = rec.clipOverlay || rec.clipThumb || '';
  const grown = rec.grown || [];
  const when = rec.saved ? new Date(rec.saved).toLocaleString([], {dateStyle:'medium', timeStyle:'short'}) : '';
  const fmt = t => `${Math.floor(t/60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const marks = rec.marks || [];
  const replay = f.replay
    ? `<section class="hist-replay"><video src="${esc(f.replay)}"${f.view ? ` poster="${esc(f.view)}"` : ''} controls autoplay muted playsinline preload="auto"></video>` +
      `<ol class="hist-marks">${marks.map((m, i) => `<li><button type="button" data-seek="${Number(m.t) || 0}" data-i="${i}"><b>${fmt(Number(m.t) || 0)}</b>${esc(m.label)}</button></li>`).join('')}</ol>` +
      `<p class="hist-replay-note">How this result was made: your movement, the home changing, the archive match and the new furniture. Click a step to jump to it.</p></section>`
    : '<p class="hist-replay-none">No replay was recorded for this result (results made before replays were added have none).</p>';
  detail.querySelector('.hist-detail-body').innerHTML = replay +
    `<div class="res-card"><header class="res-card-head"><b>${esc(rec.label || '')}</b><span>${esc(when)}</span><span>${esc(rec.figure || '')}</span><span>${esc(rec.plan || '')}</span><span>${esc(rec.room || '')}</span>` +
    `<span class="res-mood">Mood: ${esc(rec.moodLabel || '—')}</span><span class="res-stat">Walls <b>${Number(rec.wall || 0).toFixed(2)} m</b></span><span class="res-stat">Furniture <b>${Number(rec.obj || 0).toFixed(2)} m</b></span></header>` +
    `<div class="res-grid">` +
      fig('res-traj', f.traj, 'Movement trajectory', 'Light = early, dark = late') +
      fig('res-clip', clip, rec.motion || 'No matched clip', Number.isFinite(rec.similarity) ? `Matched video overlay · ${rec.similarity}% similar movement` : esc(rec.error || 'No archive match')) +
      fig('res-draw', f.drawing, 'Motion drawing', 'Your movement (black) and the matched clip (grey)', true) +
      fig('res-photo', rec.photoUrl, rec.photoTitle || 'No archive match', rec.pal ? `<span class="res-pal"><i style="background:${esc(rec.pal.wall)}"></i>Wall <i style="background:${esc(rec.pal.floor)}"></i>Floor <i style="background:${esc(rec.pal.furniture)}"></i>Furniture</span>` : '') +
      fig('res-plan', f.original, 'Original plan', 'Before this movement', true) +
      fig('res-plan res-final', f.result, 'Result plan', 'Cut at 1.1 m', true) +
      (f.model ? `<figure class="res-fig res-3d"><div class="res-media res-mv">${viewerTag(f.model, f.view, rec.modelLinear)}</div><figcaption><b>Result in 3D · drag to rotate</b><span>Scroll to zoom · right-drag to pan · <a href="${esc(f.model)}" download="dancing-house-${esc(rec.id)}.glb">GLB ↓</a></span></figcaption></figure>`
        : fig('res-3d', f.view, 'Result in 3D', 'Saved view (no 3D model was kept for this result)')) +
    `</div><div class="res-furn"><div class="res-furn-label">Furniture · ${esc(rec.furniture || '')}</div><div class="res-furn-list">${
      grown.length ? grown.map((g, i) => `<div class="res-furn-item"><span class="res-furn-thumb" style="--c:${esc(g.hex)}">${f['furn_' + i] ? `<img src="${esc(f['furn_' + i])}" alt="">` : ''}</span><b>${esc(g.label)}</b><small>${g.photoModel ? 'Photo model' : 'Simple model'} · ${esc(g.room || '')}</small></div>`).join('')
      : '<span class="res-furn-none">No new furniture grew in this movement.</span>'}</div></div></div>`;
  detail.hidden = false;
  const v = detail.querySelector('.hist-replay video');
  if (v) wireReplay(v, detail.querySelector('.hist-marks'));
}
// Recorded WebM files carry no length, so the browser cannot seek in them until it has read to the end once
function wireReplay(v, list){
  v.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(v.duration)) return;
    const back = () => { v.removeEventListener('durationchange', back); v.currentTime = 0; v.play().catch(() => {}); };
    v.addEventListener('durationchange', back);
    v.currentTime = 1e9;
  }, {once:true});
  if (!list) return;
  const buttons = [...list.querySelectorAll('[data-seek]')];
  list.addEventListener('click', e => {
    const b = e.target.closest('[data-seek]'); if (!b) return;
    v.currentTime = Number(b.dataset.seek) || 0; v.play().catch(() => {});
  });
  v.addEventListener('timeupdate', () => {
    let on = -1; buttons.forEach((b, i) => { if (v.currentTime + 0.05 >= Number(b.dataset.seek)) on = i; });
    buttons.forEach((b, i) => b.classList.toggle('on', i === on));
  });
}

/* ---------- full-screen 3D viewer ---------- */
const viewer = document.createElement('div');
viewer.className = 'hist-viewer'; viewer.hidden = true;
viewer.innerHTML = `<div class="hist-viewer-box" role="dialog" aria-modal="true" aria-label="3D result"><header><b class="hv-title"></b><span class="hv-hint">Drag to rotate · scroll to zoom · right-drag to pan</span><button type="button" class="hv-reset">Reset view</button><a class="hv-dl" download>GLB ↓</a><button type="button" class="hv-close" aria-label="Close">✕</button></header><div class="hv-stage"></div></div>`;
document.body.appendChild(viewer);
const closeViewer = () => { viewer.hidden = true; viewer.querySelector('.hv-stage').innerHTML = ''; };   // emptying it frees the model
viewer.addEventListener('click', e => {
  if (e.target === viewer || e.target.closest('.hv-close')) return closeViewer();
  if (e.target.closest('.hv-reset')){
    const mv = viewer.querySelector('model-viewer'); if (!mv) return;
    mv.cameraTarget = 'auto auto auto'; mv.cameraOrbit = '35deg 55deg auto'; mv.fieldOfView = 'auto';
    if (typeof mv.jumpCameraToGoal === 'function') mv.jumpCameraToGoal();
  }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !viewer.hidden) closeViewer(); });
function openViewer(id){
  const rec = state.items.find(r => r.id === id); if (!rec || !rec.files || !rec.files.model) return;
  viewer.querySelector('.hv-title').textContent = `${rec.label || ''} · ${rec.plan || ''}${rec.room ? ' · ' + rec.room : ''}`;
  const dl = viewer.querySelector('.hv-dl'); dl.href = rec.files.model; dl.download = `dancing-house-${rec.id}.glb`;
  viewer.querySelector('.hv-stage').innerHTML = viewerTag(rec.files.model, rec.files.view, rec.modelLinear);
  viewer.hidden = false;
}

/* ---------- list interactions ---------- */
$('histList').addEventListener('click', async e => {
  const open = e.target.closest('[data-open]');
  if (open){ openDetail(open.dataset.open); return; }
  const rot = e.target.closest('[data-model]');
  if (rot){ openViewer(rot.dataset.model); return; }
  const del = e.target.closest('[data-del]');
  if (!del) return;
  // two clicks to delete, so one stray click cannot remove a result
  if (!del.classList.contains('armed')){
    del.classList.add('armed'); del.textContent = 'Click again to delete';
    setTimeout(() => { if (del.isConnected){ del.classList.remove('armed'); del.textContent = 'Delete'; } }, 3000);
    return;
  }
  del.disabled = true; del.textContent = 'Deleting…';
  try {
    const r = await fetch('/api/history/' + encodeURIComponent(del.dataset.del), {method:'DELETE'});
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw Error(d.error || 'HTTP ' + r.status);
    state.items = state.items.filter(x => x.id !== del.dataset.del);
    render();
  } catch(err){ del.disabled = false; del.classList.remove('armed'); del.textContent = 'Delete failed'; del.title = err.message; }
});
document.querySelectorAll('#histFilter [data-f]').forEach(b => b.addEventListener('click', () => {
  state.filter = b.dataset.f;
  document.querySelectorAll('#histFilter [data-f]').forEach(x => x.classList.toggle('on', x === b));
  render();
}));
$('histRefresh').addEventListener('click', load);

window.ResultsHistory = {save, reload:load, session:SESSION, viewerTag};
load();
})();
