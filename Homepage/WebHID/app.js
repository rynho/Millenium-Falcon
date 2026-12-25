const RID = 0x06;
const OP = {
  CFG:0, CPI:1, DOF:2, POLL:3, SCRL:4, BLND:5, LED:6, BOOT:8,
  TIMING_SET:9, TIMING_GET:10, DOF_AXES:11, REBOOT:14, SAVE:15, BENCH:16, SLP:17, TELEM:18,
  RULE_GET:19, RULE_SET:20, RULE_CLR:21, RESET:22, RESET_MOTION:23
};

let cfg = {}, base = {}, timing = {};
let dev = null, q = Promise.resolve(), bench = false, timer = null, slp = false, buf = '';
let rules = []; // Array of { layerId, pattern, modMask, trig1, trig2, tapOrTier, actionType, actionMod, actionCode, priority }
let selLayer = 0;
let editingRule = null;
let rulesDirty = false;

let ruleGen = 0;
let gotChunks = new Set();

function startRuleSync() {
  ruleGen++;
  gotChunks.clear();
  rules = [];
  tx(OP.RULE_GET, [0, ruleGen & 0xFF]);
}

const $ = id => document.getElementById(id);
const tx = (c, b = []) => {
  if (!dev?.opened) return Promise.resolve();
  const p = new Uint8Array(62); p[0] = c; b.forEach((v, i) => p[i + 1] = v & 255);
  return q = q.then(() => dev.sendReport(RID, p)).catch(() => {});
};

function setOnline(ok) {
  if ($('statusTxt')) $('statusTxt').textContent = ok ? 'Connected' : 'Disconnected';
  const cb = $('connectBtn');
  if (cb) {
    cb.textContent = ok ? 'Disconnect' : 'Connect Trackball';
    cb.style.background = ok ? '#ffffff' : '';
    cb.style.color = ok ? '#2563eb' : '';
  }
  if($('rebootBtn')) $('rebootBtn').style.display = ok ? '' : 'none';
  if($('factoryBtn')) $('factoryBtn').style.display = ok ? '' : 'none';
  if($('saveBtn')) $('saveBtn').style.display = ok ? '' : 'none';
  document.querySelectorAll('.card').forEach((c, idx) => {
    if (idx > 0) c.style.display = ok ? '' : 'none';
  });
}

function refreshSave() {
  const b = $('saveBtn'), on = !!dev?.opened;
  const cfgChanged = Object.keys(cfg).some(k => {
    if (k === 'dof') return false;
    if (Array.isArray(cfg[k])) {
      return !Array.isArray(base[k]) || cfg[k].some((v, i) => v !== base[k][i]);
    }
    return cfg[k] !== base[k];
  });
  const mod = on && (rulesDirty || cfgChanged);
  b.disabled = !mod; b.textContent = mod ? 'Save & Reboot *' : 'Save & Reboot';
  b.style.background = mod ? '#16a34a' : '#334155'; b.style.color = mod ? '#fff' : '#94a3b8';
  const bootMod = on && ['poll','proto','res'].some(k => cfg[k] !== base[k]);
  if ($('bootRebootNote')) $('bootRebootNote').style.display = bootMod ? 'block' : 'none';
  [['pollSel','poll'], ['protoSel','proto'], ['resSel','res']].forEach(([id, k]) => {
    const badge = $(id + 'Badge');
    if (badge) badge.classList.toggle('active', on && cfg[k] !== base[k]);
  });
}

async function autoConnectSaved() {
  const saved = await navigator.hid.getDevices();
  const match = saved.find(d => d.collections.some(c =>
    c.usagePage === 0xFF00 && c.usage === 0x01 &&
    c.inputReports.some(r => r.reportId === 6) &&
    c.outputReports.some(r => r.reportId === 6)
  ));
  if (!match) return false;
  dev = match;
  await dev.open();
  dev.oninputreport = onRx;
  setOnline(true);
  $('benchBtn').disabled = false;
  await tx(OP.CFG);
  return true;
}

function mkGrid(parent, cols) {
  const g = document.createElement('div');
  g.style.cssText = `display:grid;grid-template-columns:repeat(${cols},1fr);column-gap:10px;row-gap:10px;margin-bottom:12px`;
  parent.appendChild(g); return g;
}

function mkSel(parent, id, title, opts, req, fn) {
  const box = document.createElement('div');
  const lbl = document.createElement('label'); lbl.style.cssText = 'display:block;font-size:12px;margin-bottom:4px';
  lbl.textContent = title + ' ';
  if (req) { const sp = document.createElement('span'); sp.className = 'badge-reboot'; sp.id = id + 'Badge'; sp.textContent = '!'; lbl.appendChild(sp); }
  const s = document.createElement('select'); s.id = id; s.style.width = '100%';
  opts.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; s.appendChild(o); });
  s.onchange = () => { fn(+s.value); refreshSave(); };
  box.append(lbl, s); parent.appendChild(box);
}

function mkRng(parent, id, title, min, max, fn) {
  const box = document.createElement('div');
  const lbl = document.createElement('label'); lbl.style.cssText = 'display:block;font-size:12px;margin-bottom:2px';
  const vSp = document.createElement('span'); vSp.id = id + 'V';
  lbl.append(title + ': ', vSp);
  const r = document.createElement('input'); r.type = 'range'; r.id = id; r.min = min; r.max = max; r.style.cssText = 'width:100%;box-sizing:border-box;margin:4px 0';
  r.oninput = () => { vSp.textContent = r.value; fn(+r.value); refreshSave(); };
  box.append(lbl, r); parent.appendChild(box);
}

let manualDisconnect = false;
$('connectBtn').onclick = async () => {
  if (dev?.opened) {
    if (bench) await setBench(false);
    clearInterval(timer); timer = null; bench = false;
    const oldDev = dev;
    dev = null;
    manualDisconnect = true;
    setOnline(false);
    await oldDev.close().catch(() => {});
    return;
  }
  if (!manualDisconnect && await autoConnectSaved()) return;
  const devs = await navigator.hid.requestDevice({ filters: [{ usagePage: 0xFF00, usage: 0x01 }] });
  if (!devs.length) return;
  const ok = devs[0].collections.some(c => c.usagePage === 0xFF00 &&
    c.usage === 0x01 && c.inputReports.some(r => r.reportId === 6) &&
  c.outputReports.some(r => r.reportId === 6));
  if (!ok) { 
    alert('Selected device is not Millenium Falcon.');
    await devs[0].forget(); return;
  }
  manualDisconnect = false;
  dev = devs[0]; await dev.open(); dev.oninputreport = onRx;
  setOnline(true); $('benchBtn').disabled = false;
  await tx(OP.CFG);
};

navigator.hid.addEventListener('disconnect', e => {
  if (dev && e.device === dev) { clearInterval(timer); timer = null; bench = false; dev = null; setOnline(false); }
});

if ($('saveBtn')) $('saveBtn').onclick = async () => {
  await tx(OP.SAVE);
  clearInterval(timer); timer = null; bench = false; dev = null;
  rulesDirty = false; setOnline(false);
  setTimeout(autoConnectSaved, 1500);
};

if ($('rebootBtn')) $('rebootBtn').onclick = async () => {
  await tx(OP.REBOOT);
  clearInterval(timer); timer = null; bench = false; dev = null;
  rulesDirty = false; setOnline(false);
  setTimeout(autoConnectSaved, 1500);
};

function onRx(e) {
  if (e.reportId !== RID) return;
  const d = e.data, c = d.getUint8(0);
  if (c === OP.CFG) {
    Object.assign(cfg, {
      cpi: d.getUint8(1), poll: d.getUint8(2), proto: d.getUint8(3), res: d.getUint8(4),
      step: d.getInt16(5, true), gain: d.getUint16(7, true),
      b0: d.getUint8(10), c0: d.getUint8(11), s0: d.getUint8(12),
      la: d.getUint8(13), lb: d.getUint8(14), dof: d.getUint8(15),
      ringTgt: d.getUint8(28), ringSens: d.getUint8(29)
    });
    cfg.dofSrc  = [16,17,18,19,20,21].map(i => d.getUint8(i));
    cfg.dofSens = [22,23,24,25,26,27].map(i => d.getUint8(i));
    syncUi(); base = { ...cfg, dofSrc:[...cfg.dofSrc], dofSens:[...cfg.dofSens]}; if (d.getUint8(30) === 1) base.step = -1; refreshSave();
    tx(OP.TIMING_GET);
    } else if (c === OP.TIMING_GET) {
    Object.assign(timing, {
      deb: d.getUint8(1), eng: d.getUint16(2, true), rel: d.getUint16(4, true),
      tap: d.getUint16(6, true), hStart: d.getUint16(8, true), hStep: d.getUint16(10, true),
      nMax: d.getUint8(12), dDrag: d.getUint8(13), dofMask: d.getUint32(14, true)
    });
    renderTimingUi(); renderLayerStudio();
    startRuleSync();
    } else if (c === OP.RULE_GET) {
    const chunk = d.getUint8(1), cnt = d.getUint8(2), gen = d.getUint8(53);
    if (gen !== (ruleGen & 0xFF) || gotChunks.has(chunk)) return;
    gotChunks.add(chunk);
    for (let i = 0; i < cnt; i++) {
      const o = 3 + i * 10;
      const lid = d.getUint8(o);
      if (lid !== 255) {
        rules.push({
          layerId: lid, pattern: d.getUint8(o+1), modMask: d.getUint8(o+2),
          trig1: d.getUint8(o+3), trig2: d.getUint8(o+4), tapOrTier: d.getUint8(o+5),
          actionType: d.getUint8(o+6), actionMod: d.getUint8(o+7), actionCode: d.getUint8(o+8),
          priority: d.getUint8(o+9)
        });
      }
    }
    if (chunk < 25) tx(OP.RULE_GET, [chunk + 1, ruleGen & 0xFF]);
    else renderLayerStudio();
  } else if (c === OP.TELEM) renderTelem(d);
}

function txTiming() {
  const b = [
    timing.deb,
    timing.eng & 255, timing.eng >> 8,
    timing.rel & 255, timing.rel >> 8,
    timing.tap & 255, timing.tap >> 8,
    timing.hStart & 255, timing.hStart >> 8,
    timing.hStep & 255, timing.hStep >> 8,
    timing.nMax, timing.dDrag,
    timing.dofMask & 255, (timing.dofMask >> 8) & 255,
    (timing.dofMask >> 16) & 255, (timing.dofMask >> 24) & 255
  ];
  tx(OP.TIMING_SET, b);
  rulesDirty = true;
  refreshSave();
}

async function pushAllRules() {
  const padded = [...rules];
  while (padded.length < 128) padded.push({ layerId:255, pattern:0, modMask:0, trig1:0, trig2:0, tapOrTier:0, actionType:0, actionMod:0, actionCode:0, priority:0 });
  for (let chunk = 0; chunk < 26; chunk++) {
    const slice = padded.slice(chunk * 5, chunk * 5 + 5);
    const pkt = [chunk, slice.length];
    slice.forEach(r => pkt.push(r.layerId, r.pattern, r.modMask, r.trig1, r.trig2, r.tapOrTier, r.actionType, r.actionMod, r.actionCode, r.priority));
    await tx(OP.RULE_SET, pkt);
  }
  rulesDirty = true;
  refreshSave();
}

const PAT_NAMES = ['Single', 'Chord', '1-Mod + 1-Trig', '1-Mod + 2-Trig', '2-Mod + 1-Trig', '2-Mod + 2-Trig', 'Ball Drag', 'Ring Drag'];
const ACT_NAMES = ['None', 'Mouse Btn', 'Keyboard Key', 'Set Layer', 'Toggle Layer', '6DOF Pan / H-Scroll Hold', '6DOF Btn', 'Momentary Layer'];
const BTN_NAMES = ['', 'A', 'B', 'C', 'D'];
const maskStr = m => ['A','B','C','D'].filter((_, i) => m & (1 << i)).join('+') || 'None';

function renderTimingUi() {
  const el = $('timingControls');
  if (!el) return;
  el.innerHTML = '';
  const g = mkGrid(el, 3);
  const fields = [
    ['deb', 'Debounce (1-50 ms)', 1, 50],
    ['tap', 'Multi-Tap Gap (50-500 ms)', 50, 500],
    ['dDrag', 'Drag Deadband (1-30 counts)', 1, 30],
    ['nMax', 'Max Hold Tiers (1-16)', 1, 16],
    ['hStart', 'Hold Start Tier 1 (200-3000 ms)', 200, 3000],
    ['hStep', 'Hold Tier Step (200-2000 ms)', 200, 2000],
    ['eng', 'Chord Engage Window (10-150 ms)', 10, 150],
    ['rel', 'Chord Release Window (10-200 ms)', 10, 200]
  ];
  fields.forEach(([k, label, min, max]) => {
    const box = document.createElement('div');
    const lbl = document.createElement('label');
    lbl.style.cssText = 'display:block;font-size:12px;margin-bottom:3px';
    lbl.textContent = label;
    const inp = document.createElement('input');
    inp.type = 'number'; inp.min = min; inp.max = max; inp.value = timing[k];
    inp.style.width = '100%';
    inp.onchange = () => {
      timing[k] = Math.min(max, Math.max(min, parseInt(inp.value, 10) || min));
      inp.value = timing[k];
      txTiming(); renderLayerStudio();
    };
    box.append(lbl, inp); g.appendChild(box);
  });
}

if ($('factoryBtn')) $('factoryBtn').onclick = async () => {
  if (!confirm('Reset ALL settings, timings, and layers back to factory defaults?')) return;
  await tx(OP.RESET);
};

if ($('defMotionBtn')) $('defMotionBtn').onclick = async () => {
  if (!confirm('Restore default Motion, Blend, and 6DOF Axis settings?')) return;
  await tx(OP.RESET_MOTION);
};

const ORDERED_MASKS = [
  1, 2, 4, 8,              // Single: A, B, C, D
  3, 5, 9, 6, 10, 12,      // Pairs: A+B, A+C, A+D, B+C, B+D, C+D
  7, 11, 13, 14,           // Triples: A+B+C, A+B+D, A+C+D, B+C+D
  15                       // Quad: A+B+C+D
];
const MOUSE_BTNS = [[1,'Left Click'],[2,'Right Click'],[4,'Middle Click'],[8,'Back'],[16,'Forward']];
const bitCount = m => ((m&1)?1:0)+((m&2)?1:0)+((m&4)?1:0)+((m&8)?1:0);

function fmtAction(r) {
  if (r.actionType === 1) return (MOUSE_BTNS.find(x => x[0] === r.actionCode)?.[1]) || `Mouse (${r.actionCode})`;
  if (r.actionType === 2) return fmtKey(r.actionMod, r.actionCode);
  if (r.actionType === 3) return `Set Layer ${r.actionCode}`;
  if (r.actionType === 4) return `Toggle Layer ${r.actionCode}`;
  if (r.actionType === 5) return '6DOF Pan / H-Scroll Hold';
  if (r.actionType === 6) return `6DOF Btn ${r.actionCode}`;
  if (r.actionType === 7) return `Momentary Layer ${r.actionCode}`;
  return 'None';
}

function isSameTrigger(a, b) {
  return a.layerId === b.layerId && a.pattern === b.pattern && a.modMask === b.modMask &&
  a.trig1 === b.trig1 && a.trig2 === b.trig2 && a.tapOrTier === b.tapOrTier;
}

function isExactDuplicate(a, b) {
  return isSameTrigger(a, b) && a.actionType === b.actionType &&
  a.actionMod === b.actionMod && a.actionCode === b.actionCode;
}

function renderLayerStudio() {
  if (!$('layerTabs')) return;
  $('rulePoolBadge').textContent = `${rules.length} / 128 Rules`;
  
  if (editingRule && (!rules.includes(editingRule) || editingRule.layerId !== selLayer)) {
    editingRule = null;
  }
  
  if ($('defLayerBtn')) {
    $('defLayerBtn').title = `Restore default rules for Layer ${selLayer}`;
    $('defLayerBtn').onclick = async () => {
      if (!confirm(`Restore default rules for Layer ${selLayer}?`)) return;
      editingRule = null;
      await tx(OP.RULE_CLR, [2, selLayer]);
      rulesDirty = true;
      refreshSave();
      startRuleSync();
    };
  }
  
  const maxDefined = rules.reduce((mx, r) => Math.max(mx, r.layerId), 0);
  const visibleLayers = Math.max(1, maxDefined + 1);
  if (selLayer >= visibleLayers) selLayer = visibleLayers - 1;
  
  const layerRules = rules.filter(r => r.layerId === selLayer).sort((a, b) => b.priority - a.priority);
  const hasMultiTap = layerRules.some(r => (r.pattern === 0 || r.pattern === 1) && r.tapOrTier >= 2 && r.tapOrTier <= 3);
  const estUs = (1.5 + layerRules.length * 0.18).toFixed(1);
  const ceilMs = timing.hStart + timing.hStep * timing.nMax;
  $('perfBanner').innerHTML =
  `<b>Layer ${selLayer} Impact:</b> Tap Delay: <b>${hasMultiTap ? timing.tap + ' ms (Multi-Tap)' : '0 ms (Instant)'}</b> | ` +
  `Loop Cost: <b>~${estUs} &micro;s/tick</b> | Hold Ceiling: <b>${ceilMs} ms</b>`;
  
  const tabs = $('layerTabs'); tabs.innerHTML = '';
  for (let l = 0; l < visibleLayers; l++) {
    const btn = document.createElement('button');
    btn.textContent = `Layer ${l}${(timing.dofMask & (1 << l)) ? ' (6DOF)' : ''}`;
    btn.style.background = (l === selLayer) ? '#2563eb' : '#1e293b';
    btn.onclick = () => { selLayer = l; editingRule = null; renderLayerStudio(); };
    tabs.appendChild(btn);
  }
  if (layerRules.length > 0 && rules.length < 128 && selLayer === visibleLayers - 1) {
    const addB = document.createElement('button');
    addB.textContent = `+ Layer ${visibleLayers}`;
    addB.style.background = '#0f766e';
    addB.onclick = () => {
      rules.push({ layerId: visibleLayers, pattern: 0, modMask: 1, trig1: 0, trig2: 0, tapOrTier: 1, actionType: 1, actionMod: 0, actionCode: 1, priority: 10 });
      selLayer = visibleLayers; editingRule = null; pushAllRules(); renderLayerStudio();
    };
    tabs.appendChild(addB);
  }
  
  const opts = $('layerOpts'); opts.innerHTML = '';
  const dofChk = document.createElement('input'); dofChk.type = 'checkbox';
  dofChk.checked = (timing.dofMask & (1 << selLayer)) !== 0;
  dofChk.onchange = () => {
    if (dofChk.checked) timing.dofMask |= (1 << selLayer); else timing.dofMask &= ~(1 << selLayer);
    txTiming(); renderLayerStudio();
  };
  const dofLbl = document.createElement('label'); dofLbl.style.cssText = 'font-size:13px;margin-right:16px';
  dofLbl.append(dofChk, ' Enable 6DOF Kinematics on this Layer');
  opts.appendChild(dofLbl);
  
  if (selLayer > 0) {
    const delL = document.createElement('button');
    delL.textContent = `Delete Layer ${selLayer}`;
    delL.style.cssText = 'background:#991b1b;font-size:12px;padding:4px 8px';
    delL.onclick = () => {
      rules = rules.filter(r => r.layerId !== selLayer).map(r => r.layerId > selLayer ? { ...r, layerId: r.layerId - 1 } : r);
      selLayer = Math.max(0, selLayer - 1); editingRule = null; pushAllRules(); renderLayerStudio();
    };
    opts.appendChild(delL);
  }
  
  const list = $('ruleList'); list.innerHTML = '';
  layerRules.forEach(r => {
    const isSel = (r === editingRule);
    const row = document.createElement('div');
    row.style.cssText = `display:flex;justify-content:space-between;align-items:center;background:${isSel ? '#1e293b' : '#0f172a'};border:1px solid ${isSel ? '#38bdf8' : '#334155'};border-radius:6px;padding:6px 10px;margin-bottom:6px;font-size:12px;cursor:pointer`;
    row.title = 'Click to edit this rule below';
    row.onclick = () => { editingRule = isSel ? null : r; renderLayerStudio(); };
    
    const trigDesc = r.pattern >= 2 && r.pattern <= 5
    ? ` &rarr; ${BTN_NAMES[r.trig1]}${r.trig2 ? ' &rarr; ' + BTN_NAMES[r.trig2] : ''}`
    : (r.pattern <= 1 ? (r.tapOrTier >= 11 ? ` [Hold Tier ${r.tapOrTier - 10}]` : ` [${r.tapOrTier}-Tap]`)
    : (r.tapOrTier > 0 ? ` [After ${r.tapOrTier}-Tap]` : ''));
    
    const info = document.createElement('span');
    info.innerHTML = `<b>[P:${r.priority}]</b> ${PAT_NAMES[r.pattern]}: <b>${maskStr(r.modMask)}</b>${trigDesc} &rArr; <span style="color:#38bdf8">${fmtAction(r)}</span>`;
    const ctrls = document.createElement('div'); ctrls.style.cssText = 'display:flex;gap:4px';
    const upB = document.createElement('button'); upB.textContent = '↑'; upB.style.padding = '2px 6px';
    upB.onclick = e => { e.stopPropagation(); r.priority = Math.min(255, r.priority + 5); pushAllRules(); renderLayerStudio(); };
    const dnB = document.createElement('button'); dnB.textContent = '↓'; dnB.style.padding = '2px 6px';
    dnB.onclick = e => { e.stopPropagation(); r.priority = Math.max(0, r.priority - 5); pushAllRules(); renderLayerStudio(); };
    const rmB = document.createElement('button'); rmB.textContent = '✕'; rmB.style.cssText = 'background:#7f1d1d;padding:2px 6px';
    rmB.onclick = e => { e.stopPropagation(); if (editingRule === r) editingRule = null; rules = rules.filter(x => x !== r); pushAllRules(); renderLayerStudio(); };
    ctrls.append(upB, dnB, rmB); row.append(info, ctrls); list.appendChild(row);
  });
  
  // Smart Context-Aware Rule Builder / Editor
  const rb = $('ruleBuilder');
  rb.innerHTML = `<div style="font-size:12px;font-weight:600;margin-bottom:6px;color:${editingRule ? '#38bdf8' : '#e2e8f0'}">` +
  `${editingRule ? 'Edit Selected Rule in Layer ' + selLayer : 'Add Rule to Layer ' + selLayer}</div>`;
  const gB = mkGrid(rb, 3);
  const patSel = document.createElement('select');
  [['single','Single'],['chord','Chord'],['mod','Modifier + Trigger(s)'],['6','Ball Drag'],['7','Ring Drag']].forEach(([v,t]) => {
    const o = document.createElement('option'); o.value = v; o.textContent = t; patSel.appendChild(o);
  });
  const modSel = document.createElement('select');
  const tierSel = document.createElement('select');
  gB.append(patSel, modSel, tierSel);
  
  const gB2 = mkGrid(rb, 4);
  const t1Sel = document.createElement('select'), t2Sel = document.createElement('select');
  [['0','T1: None'],['1','T1: A'],['2','T1: B'],['3','T1: C'],['4','T1: D']].forEach(([v,t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; t1Sel.appendChild(o); });
  [['0','T2: None'],['1','T2: A'],['2','T2: B'],['3','T2: C'],['4','T2: D']].forEach(([v,t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; t2Sel.appendChild(o); });
  const actSel = document.createElement('select');
  ACT_NAMES.slice(1).forEach((n, i) => { const o = document.createElement('option'); o.value = i + 1; o.textContent = n; actSel.appendChild(o); });
  
  const targetWrap = document.createElement('div');
  const codeSel = document.createElement('select'); codeSel.style.width = '100%';
  const codeInp = document.createElement('input'); codeInp.type = 'text'; codeInp.readOnly = true;
  codeInp.style.cssText = 'width:100%;box-sizing:border-box;display:none';
  targetWrap.append(codeSel, codeInp);
  gB2.append(t1Sel, t2Sel, actSel, targetWrap);
  
  let recMod = 0;
  let lastWasDrag = false;
  function refreshBuilderState() {
    const p = patSel.value;
    const validMasks = ORDERED_MASKS.filter(m =>
      p === 'single' ? bitCount(m) === 1 :
      p === 'chord'  ? bitCount(m) >= 2 :
      p === 'mod'    ? (bitCount(m) === 1 || bitCount(m) === 2) : true
    );
    const prevM = +modSel.value;
    modSel.innerHTML = '';
    validMasks.forEach(m => { const o = document.createElement('option'); o.value = m; o.textContent = maskStr(m); modSel.appendChild(o); });
    if (validMasks.includes(prevM)) modSel.value = prevM;
    const curM = +modSel.value;

    const isTapHold = (p === 'single' || p === 'chord');
    const isMod = (p === 'mod');
    const isDrag = (p === '6' || p === '7');
    tierSel.disabled = !(isTapHold || isDrag);
    const prevTier = +tierSel.value;
    tierSel.innerHTML = '';
    const tierOpts = isDrag
      ? [[0, 'Immediate Hold'], [1, 'After 1-Tap'], [2, 'After 2-Tap']]
      : [[1,'1-Tap'],[2,'2-Tap'],[3,'3-Tap'],...Array.from({length:timing.nMax},(_,i)=>[11+i,`Hold Tier ${i+1}`])];
    tierOpts.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; tierSel.appendChild(o); });
    if (isDrag === lastWasDrag && tierOpts.some(([v]) => v === prevTier)) {
      tierSel.value = prevTier;
    } else {
      tierSel.value = isDrag ? '0' : '1';
    }
    lastWasDrag = isDrag;

    // Exclude buttons already held in curM from T1 and T2 trigger dropdowns
    const availBtns = [[1,'A'],[2,'B'],[3,'C'],[4,'D']].filter(([id]) => (curM & (1 << (id - 1))) === 0);
    const prevT1 = +t1Sel.value, prevT2 = +t2Sel.value;
    t1Sel.innerHTML = '<option value="0">T1: None</option>';
    t2Sel.innerHTML = '<option value="0">T2: None</option>';
    availBtns.forEach(([id, name]) => {
      const o1 = document.createElement('option'); o1.value = id; o1.textContent = `T1: ${name}`; t1Sel.appendChild(o1);
      const o2 = document.createElement('option'); o2.value = id; o2.textContent = `T2: ${name}`; t2Sel.appendChild(o2);
    });

    t1Sel.disabled = !isMod;
    if (!isMod) {
      t1Sel.value = '0'; t2Sel.value = '0';
    } else if (availBtns.some(([id]) => id === prevT1)) {
      t1Sel.value = String(prevT1);
    }
    t2Sel.disabled = !isMod || (+t1Sel.value === 0);
    if (t2Sel.disabled) {
      t2Sel.value = '0';
    } else if (availBtns.some(([id]) => id === prevT2)) {
      t2Sel.value = String(prevT2);
    }
  }

  function refreshActionTarget() {
    const a = +actSel.value;
    recMod = 0;
    codeSel.style.display = (a === 2 || a === 5) ? 'none' : '';
    codeInp.style.display = (a === 2) ? '' : 'none';
    codeSel.innerHTML = '';
    if (a === 1) MOUSE_BTNS.forEach(([v,t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; codeSel.appendChild(o); });
    else if (a === 3 || a === 4 || a === 7) {
      for (let l = 0; l <= visibleLayers; l++) { const o = document.createElement('option'); o.value = l; o.textContent = `Layer ${l}`; codeSel.appendChild(o); }
      } else if (a === 6) {
      for (let s = 1; s <= 32; s++) { const o = document.createElement('option'); o.value = s; o.textContent = `6DOF Btn ${s}`; codeSel.appendChild(o); }
      } else if (a === 2) {
      codeInp.value = ''; codeInp.dataset.code = '0'; codeInp.placeholder = 'Click & press key...';
    }
  }
  patSel.onchange = refreshBuilderState;
  modSel.onchange = refreshBuilderState;
  t1Sel.onchange = refreshBuilderState;
  actSel.onchange = refreshActionTarget;
  codeInp.onkeydown = e => {
    e.preventDefault();
    recMod = (e.ctrlKey?1:0) | (e.shiftKey?2:0) | (e.altKey?4:0) | (e.metaKey?8:0);
    codeInp.dataset.code = scanKey(e);
    codeInp.value = fmtKey(recMod, +codeInp.dataset.code);
  };
  // Populate editor fields from editingRule if one is selected
  if (editingRule) {
    patSel.value = editingRule.pattern === 0 ? 'single' :
    editingRule.pattern === 1 ? 'chord' :
    (editingRule.pattern >= 2 && editingRule.pattern <= 5) ? 'mod' : String(editingRule.pattern);
    refreshBuilderState();
    modSel.value = String(editingRule.modMask);
    if (editingRule.pattern >= 2 && editingRule.pattern <= 5) {
      t1Sel.value = String(editingRule.trig1);
      refreshBuilderState();
      t2Sel.value = String(editingRule.trig2);
      } else {
      tierSel.value = String(editingRule.tapOrTier);
    }
    actSel.value = String(editingRule.actionType);
    refreshActionTarget();
    if (editingRule.actionType === 2) {
      recMod = editingRule.actionMod;
      codeInp.dataset.code = String(editingRule.actionCode);
      codeInp.value = fmtKey(recMod, editingRule.actionCode);
      } else if (editingRule.actionType !== 5) {
      codeSel.value = String(editingRule.actionCode);
    }
    } else {
    refreshBuilderState();
    refreshActionTarget();
  }
  // Bottom Row: + Add Rule / Update Rule + Cancel (Left)
  const foot = document.createElement('div');
  foot.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:6px';
  const addBtn = document.createElement('button');
  addBtn.textContent = editingRule ? 'Update Rule' : '+ Add Rule';
  addBtn.style.background = editingRule ? '#2563eb' : '#16a34a';
  addBtn.disabled = !editingRule && rules.length >= 128;
  addBtn.onclick = () => {
    const p = patSel.value, m = +modSel.value, t1 = +t1Sel.value, t2 = +t2Sel.value, a = +actSel.value;
    if (p === 'mod' && t1 === 0) { alert('Select Trigger T1 for Modifier rule.'); return; }
    const patCode = p === 'single' ? 0 : p === 'chord' ? 1 :
    p === 'mod' ? (bitCount(m) === 1 ? (t2 ? 3 : 2) : (t2 ? 5 : 4)) : +p;
    const candidate = {
      layerId: selLayer,
      pattern: patCode,
      modMask: m,
      trig1: p === 'mod' ? t1 : 0,
      trig2: p === 'mod' ? t2 : 0,
      tapOrTier: (p === 'single' || p === 'chord' || p === '6' || p === '7') ? +tierSel.value : (p === 'mod' ? 1 : 0),
      actionType: a,
      actionMod: a === 2 ? recMod : 0,
      actionCode: a === 2 ? (+codeInp.dataset.code || 0) : (a === 5 ? 0 : (+codeSel.value || 0)),
      priority: editingRule ? editingRule.priority : ((+p >= 6) ? 20 : 15)
    };
    // Block exact duplicate rules (same trigger + same action, regardless of priority)
    const exactMatch = rules.find(r => r !== editingRule && isExactDuplicate(r, candidate));
    if (exactMatch) {
      editingRule = exactMatch;
      renderLayerStudio();
      return;
    }
    // Warn/replace if another rule in this layer uses the exact same trigger with a different action
    const conflict = rules.find(r => r !== editingRule && isSameTrigger(r, candidate));
    if (conflict) {
      if (!confirm('A rule with this exact trigger already exists in this layer. Replace its action?')) return;
      rules = rules.filter(r => r !== conflict);
    }
    if (editingRule) {
      Object.assign(editingRule, candidate);
      editingRule = null;
      } else {
      if (rules.length >= 128) return;
      rules.push(candidate);
    }
    pushAllRules(); renderLayerStudio();
  };
  foot.appendChild(addBtn);
  if (editingRule) {
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Cancel';
    cancelBtn.style.background = '#475569';
    cancelBtn.onclick = () => { editingRule = null; renderLayerStudio(); };
    foot.appendChild(cancelBtn);
  }
  rb.appendChild(foot);
}

const bDiv = $('bootControls'), g1 = mkGrid(bDiv, 2);
mkSel(g1, 'cpiSel', 'Sensor CPI', [[0,'400'],[1,'800'],[2,'1200'],[3,'1600'],[4,'2400']], false, v => { cfg.cpi = v; tx(OP.CPI, [v]); });
mkSel(g1, 'pollSel', 'Polling Rate', [[0,'125 Hz'],[1,'1000 Hz']], true, v => { cfg.poll = v; tx(OP.POLL, [v]); });
mkSel(g1, 'protoSel', 'Multi-Axis', [[0,'Standard'],[1,'SpaceMouse']], true, v => { cfg.proto = v; tx(OP.BOOT, [cfg.proto, cfg.res]); });
mkSel(g1, 'resSel', 'Scroll Mode', [[1,'Hi-Resolution (120x)'],[0,'Legacy (1x)']], true, v => { cfg.res = v; tx(OP.BOOT, [cfg.proto, cfg.res]); });
const bNote = document.createElement('div'); bNote.id = 'bootRebootNote';
bNote.style.cssText = 'display:none;font-size:12px;color:#f87171;margin-top:4px';
bNote.innerHTML = '<span class="badge-reboot active">!</span> Staged — click <b>Save &amp; Reboot</b> to apply.';
bDiv.appendChild(bNote);


const mkSubHdr = txt => {
  const h = document.createElement('div');
  h.style.cssText = 'font-size:16px;font-weight:600;color:#94a3b8;margin:4px 0 6px 0';
  h.textContent = txt;
  tDiv.appendChild(h);
};

const tDiv = $('tuneControls');
mkSubHdr('Scroll Sensitivity');
const g2 = mkGrid(tDiv, 2);
const txScrl = () => tx(OP.SCRL, [cfg.step & 255, cfg.step >> 8, cfg.gain & 255, cfg.gain >> 8]);
const txBlnd = () => tx(OP.BLND, [cfg.b0, cfg.c0, cfg.s0]);
mkRng(g2, 'step', 'Ring Step (10-240)', 10, 240, v => { cfg.step = v; txScrl(); });
mkRng(g2, 'gain', 'Twist Gain (20-500)', 20, 500, v => { cfg.gain = v; txScrl(); });

mkSubHdr('Blend Ratio');
const g3 = mkGrid(tDiv, 3);
mkRng(g3, 'b0', 'Start (5-25)', 5, 25, v => { cfg.b0 = v; txBlnd(); });
mkRng(g3, 'c0', 'Cursor Zero (8-30)', 8, 30, v => { cfg.c0 = v; txBlnd(); });
mkRng(g3, 's0', 'Scroll Full (10-35)', 10, 35, v => { cfg.s0 = v; txBlnd(); });

mkSubHdr('6DOF Axis Mapping & Sensitivity');
const dofBox = document.createElement('div');
dofBox.id = 'dofMatrix';
tDiv.appendChild(dofBox);

const DOF_BALL_SRCS = [[0, 'None'], [1, 'Ball L/R (X)'], [2, 'Ball U/D (Y)'], [3, 'Ball Twist (Z)']];
const RING_TARGETS  = [[0, 'None'], [1, 'Tx (Pan X)'], [2, 'Ty (Pan Y)'], [3, 'Tz (Zoom Z)'], [4, 'Rx (Pitch)'], [5, 'Ry (Roll)'], [6, 'Rz (Yaw)']];

function renderDofMatrix() {
  const box = $('dofMatrix');
  if (!box || !Array.isArray(cfg.dofSrc) || !Array.isArray(cfg.dofSens)) return;
  box.innerHTML = '';
  const txDof = () => tx(OP.DOF_AXES, [...cfg.dofSrc, ...cfg.dofSens, cfg.ringTgt, cfg.ringSens]);
  
  const buildTriplet = (title, indices, names) => {
    const hdrRow = document.createElement('div');
    hdrRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin:8px 0 6px 0';
    
    const sub = document.createElement('div');
    sub.style.cssText = 'font-size:12px;font-weight:600;color:#cbd5e1';
    sub.textContent = title;
    
    const grpCtrl = document.createElement('div');
    grpCtrl.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;color:#94a3b8';
    
    const mkRoundBtn = (txt, delta) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = txt;
      b.style.cssText = 'width:20px;height:20px;border-radius:50%;padding:0;line-height:18px;text-align:center;font-size:13px;font-weight:700;background:#334155;color:#f8fafc;border:1px solid #475569;cursor:pointer';
      b.onclick = () => {
        indices.forEach(idx => {
          cfg.dofSens[idx] = Math.min(40, Math.max(1, cfg.dofSens[idx] + delta));
        });
        txDof();
        refreshSave();
        renderDofMatrix();
      };
      return b;
    };
    
    const gLbl = document.createElement('span');
    gLbl.textContent = 'Scale All Axis';
    
    grpCtrl.append(mkRoundBtn('-', -1), gLbl, mkRoundBtn('+', 1));
    hdrRow.append(sub, grpCtrl);
    box.appendChild(hdrRow);
    
    const g = mkGrid(box, 3);
    indices.forEach((idx, pos) => {
      const cell = document.createElement('div');
      cell.style.cssText = 'background:#0f172a;border:1px solid #334155;border-radius:6px;padding:8px;min-width:0;box-sizing:border-box';
      
      const top = document.createElement('div');
      top.style.cssText = 'display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-bottom:4px';
      const lbl = document.createElement('b');
      lbl.textContent = names[pos];
      const invLbl = document.createElement('label');
      invLbl.style.cssText = 'display:flex;align-items:center;gap:3px;cursor:pointer;font-size:11px';
      const invChk = document.createElement('input');
      invChk.type = 'checkbox';
      invChk.checked = (cfg.dofSrc[idx] & 0x80) !== 0;
      invLbl.append(invChk, 'Inv');
      top.append(lbl, invLbl);
      
      const srcSel = document.createElement('select');
      srcSel.style.cssText = 'width:100%;margin-bottom:6px;font-size:12px';
      DOF_BALL_SRCS.forEach(([v, t]) => {
        const o = document.createElement('option'); o.value = v; o.textContent = t; srcSel.appendChild(o);
      });
      srcSel.value = cfg.dofSrc[idx] & 0x07;
      
      const sLbl = document.createElement('div');
      sLbl.style.cssText = 'font-size:11px;color:#94a3b8;display:flex;justify-content:space-between';
      const vSp = document.createElement('span'); vSp.textContent = cfg.dofSens[idx];
      sLbl.append('Gain (1-40): ', vSp);
      
      const rng = document.createElement('input');
      rng.type = 'range'; rng.min = 1; rng.max = 40; rng.value = cfg.dofSens[idx];
      rng.style.cssText = 'width:100%;box-sizing:border-box;margin:2px 0 0 0;display:block';
      
      
      const commit = () => {
        cfg.dofSrc[idx] = (+srcSel.value & 0x07) | (invChk.checked ? 0x80 : 0);
        cfg.dofSens[idx] = +rng.value;
        vSp.textContent = rng.value;
        txDof(); refreshSave();
      };
      srcSel.onchange = commit;
      invChk.onchange = commit;
      rng.oninput = commit;
      
      cell.append(top, srcSel, sLbl, rng);
      g.appendChild(cell);
    });
  };
  
  buildTriplet('Rotation (Orbit)', [3, 4, 5], ['Rx (Pitch)', 'Ry (Roll)', 'Rz (Yaw)']);
  buildTriplet('Translation (Hold Pan)', [0, 1, 2], ['Tx (Pan X)', 'Ty (Pan Y)', 'Tz (Zoom Z)']);
  
  // Dedicated Scroll Ring Additive Channel
  const rHdr = document.createElement('div');
  rHdr.style.cssText = 'font-size:12px;font-weight:600;color:#cbd5e1;margin:6px 0 4px 0';
  rHdr.textContent = 'Scroll Ring 6DOF Channel';
  box.appendChild(rHdr);
  
  const rRow = document.createElement('div');
  rRow.style.cssText = 'display:grid;grid-template-columns:1.4fr 0.6fr 1.6fr;gap:10px;align-items:center;background:#0f172a;border:1px solid #334155;border-radius:6px;padding:8px;font-size:12px;box-sizing:border-box;width:100%';
  
  const rSel = document.createElement('select'); rSel.style.width = '100%';
  RING_TARGETS.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; rSel.appendChild(o); });
  rSel.value = cfg.ringTgt & 0x07;
  
  const rInvLbl = document.createElement('label');
  rInvLbl.style.cssText = 'display:flex;align-items:center;gap:4px;cursor:pointer';
  const rInvChk = document.createElement('input');
  rInvChk.type = 'checkbox';
  rInvChk.checked = (cfg.ringTgt & 0x80) !== 0;
  rInvLbl.append(rInvChk, 'Inv');
  
  const rRngWrap = document.createElement('div');
  rRngWrap.style.minWidth = '0';
  const rLbl = document.createElement('div');
  rLbl.style.cssText = 'font-size:11px;color:#94a3b8;display:flex;justify-content:space-between';
  const rvSp = document.createElement('span'); rvSp.textContent = cfg.ringSens;
  rLbl.append('Intensity (1-40): ', rvSp);
  const rRng = document.createElement('input');
  rRng.type = 'range'; rRng.min = 1; rRng.max = 40; rRng.value = cfg.ringSens;
  rRng.style.cssText = 'width:100%;box-sizing:border-box;margin:2px 0 0 0;display:block';
  rRngWrap.append(rLbl, rRng);
  
  const commitRing = () => {
    cfg.ringTgt = (+rSel.value & 0x07) | (rInvChk.checked ? 0x80 : 0);
    cfg.ringSens = +rRng.value;
    rvSp.textContent = rRng.value;
    txDof(); refreshSave();
  };
  rSel.onchange = commitRing;
  rInvChk.onchange = commitRing;
  rRng.oninput = commitRing;
  
  rRow.append(rSel, rInvLbl, rRngWrap);
  box.appendChild(rRow);
}

const scanKey = e => e.code === 'Space' ? 44 : e.code === 'Enter' ? 40 : e.code === 'Tab' ? 43 :
e.code.startsWith('Key') ? e.code.charCodeAt(3) - 61 : e.code.startsWith('Digit') ? (e.code === 'Digit0' ? 39 : +e.code[5] + 29) : 0;

const g4 = mkGrid($('ledControls'), 2);
mkRng(g4, 'la', 'Sensor A IR LED (1-25)', 1, 25, v => { cfg.la = v; tx(OP.LED, [cfg.la, cfg.lb]); });
mkRng(g4, 'lb', 'Sensor B IR LED (1-25)', 1, 25, v => { cfg.lb = v; tx(OP.LED, [cfg.la, cfg.lb]); });

async function setBench(on) {
  bench = on; clearInterval(timer); timer = null;
  await tx(OP.BENCH, [bench ? 1 : 0]);
  $('benchBtn').textContent = bench ? 'Esc to exit' : 'Enter';
  if (bench) timer = setInterval(() => tx(OP.TELEM), 250);
  $('benchBtn').blur();
  stepTarget = 'both';
}
$('benchBtn').onclick = () => setBench(!bench);

function renderTelem(d) {
  const b = $('telemetryBox');
  b.style.cssText = 'white-space:pre-line;background:#0f172a;border:1px solid #334155;border-radius:6px;padding:10px 12px;margin-bottom:12px;font-family:monospace;font-size:13px;line-height:1.5;color:#38bdf8';
  const uA = (d.getUint8(3) * 0.512 + 2.6).toFixed(1), uB = (d.getUint8(7) * 0.512 + 2.6).toFixed(1);
  const [tx, ty, tz, rx, ry, rz] = [12, 14, 16, 18, 20, 22].map(o => d.getInt16(o, true));
  b.textContent = `A[Step ${d.getUint8(9)}] Avg:${d.getUint8(1)} IQ:${d.getUint8(2)} Shut:${uA}us OVF:${d.getUint8(4)}\n` +
  `B[Step ${d.getUint8(10)}] Avg:${d.getUint8(5)} IQ:${d.getUint8(6)} Shut:${uB}us OVF:${d.getUint8(8)} | Sleep:${d.getUint8(11) ? 'ON' : 'OFF'}\n` +
  `6DOF [${d.getUint8(24) ? 'ACTIVE' : 'MOUSE'}]: T(${tx}, ${ty}, ${tz}) | R(${rx}, ${ry}, ${rz})`;
}

function fmtKey(m, k) {
  if (!m && !k) return 'Click to record...';
  return [m&1?'Ctrl':'', m&2?'Shift':'', m&4?'Alt':'', m&8?'Win':'', k?'0x'+k.toString(16).toUpperCase().padStart(2,'0'):''].filter(Boolean).join(' + ');
}

function syncUi() {
  if (!dev?.opened) return;
  [['cpiSel','cpi'],['pollSel','poll'],['protoSel','proto'],['resSel','res']].forEach(([id, k]) => $(id).value = cfg[k]);
  ['step','gain','b0','c0','s0','la','lb'].forEach(k => { $(k).value = cfg[k]; $(k + 'V').textContent = cfg[k]; });
  renderDofMatrix();
}

let stepTarget = 'both';
window.addEventListener('keydown', e => {
  if (!bench || ['INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
  if (e.key === 'Escape') { e.preventDefault(); buf = ''; stepTarget = 'both'; setBench(false); return; }
  
  const k = e.key.toLowerCase();
  if (k === 's') {
    e.preventDefault(); buf = '';
    slp = !slp;
    tx(OP.SLP, [slp ? 1 : 0]);
    return;
  }
  if (/^[0-9]$/.test(k)) {
    if (buf.length < 2) buf += k;
    return;
  }
  if (k === 'a' || k === 'b' || k === '.' || k === '?') {
    const tgt = (k === '.' || k === '?') ? 'both' : k;
    if (buf.length > 0) {
      const val = Math.min(25, Math.max(1, parseInt(buf, 10)));
      buf = '';
      if (tgt === 'a' || tgt === 'both') cfg.la = val;
      if (tgt === 'b' || tgt === 'both') cfg.lb = val;
      tx(OP.LED, [cfg.la, cfg.lb]); syncUi(); refreshSave();
      } else {
      stepTarget = tgt;
    }
    return;
  }
  if (k === '+' || k === '=' || k === '-' || k === '_') {
    buf = '';
    const d = (k === '+' || k === '=') ? 1 : -1;
    if (stepTarget === 'a' || stepTarget === 'both') cfg.la = Math.min(25, Math.max(1, cfg.la + d));
    if (stepTarget === 'b' || stepTarget === 'both') cfg.lb = Math.min(25, Math.max(1, cfg.lb + d));
    tx(OP.LED, [cfg.la, cfg.lb]); syncUi(); refreshSave();
    return;
  }
});

syncUi(); setOnline(false); autoConnectSaved();
$('telemetryBox').style.cssText = 'white-space:pre-line;background:#0f172a;border:1px solid #334155;border-radius:6px;padding:10px 12px;margin-bottom:12px;font-family:monospace;font-size:13px;line-height:1.5;color:#38bdf8';
refreshSave();
