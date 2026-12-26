const RID = 0x06;
const OP = {
  CFG:0, CPI:1, DOF:2, POLL:3, SCRL:4, BLND:5, LED:6, BOOT:8,
  TIMING_SET:9, TIMING_GET:10, DOF_AXES:11, REBOOT:14, SAVE:15, BENCH:16, SLP:17, TELEM:18,
  RULE_GET:19, RULE_SET:20, RULE_CLR:21, RESET:22, RESET_MOTION:23,
  MACRO_GET:24, MACRO_SET:25
};

const MACRO_HEAP_MAX = 3072;
let cfg = {}, base = {}, timing = {};
let dev = null, q = Promise.resolve(), bench = false, timer = null, slp = false, buf = '';
let rules = [];
let macros = []; // [{ id: 0..253, literal: bool, text: string }]
let selLayer = 0;
let selMacroId = 0;
let editingRule = null;
let rulesDirty = false;
let macrosDirty = false;

let ruleGen = 0, gotRuleChunks = new Set();
let macroGen = 0, gotMacroChunks = new Set(), macroRawBuf = new Uint8Array(MACRO_HEAP_MAX);

function startRuleSync() {
  ruleGen++; gotRuleChunks.clear(); rules = [];
  tx(OP.RULE_GET, [0, ruleGen & 0xFF]);
}

function startMacroSync() {
  macroGen++; gotMacroChunks.clear(); macroRawBuf.fill(255);
  tx(OP.MACRO_GET, [0, macroGen & 0xFF]);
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
  if ($('rebootBtn')) $('rebootBtn').style.display = ok ? '' : 'none';
  if ($('factoryBtn')) $('factoryBtn').style.display = ok ? '' : 'none';
  if ($('saveBtn')) $('saveBtn').style.display = ok ? '' : 'none';
  document.querySelectorAll('.card').forEach((c, idx) => { if (idx > 0) c.style.display = ok ? '' : 'none'; });
}

function refreshSave() {
  const b = $('saveBtn'), on = !!dev?.opened;
  const cfgChanged = Object.keys(cfg).some(k => {
    if (k === 'dof') return false;
    if (Array.isArray(cfg[k])) return !Array.isArray(base[k]) || cfg[k].some((v, i) => v !== base[k][i]);
    return cfg[k] !== base[k];
  });
  const mod = on && (rulesDirty || macrosDirty || cfgChanged);
  b.disabled = !mod; b.textContent = mod ? 'Save & Reboot *' : 'Save & Reboot';
  b.style.background = mod ? '#16a34a' : '#334155'; b.style.color = mod ? '#fff' : '#94a3b8';
  const bootMod = on && ['poll','proto','res'].some(k => cfg[k] !== base[k]);
  if ($('bootRebootNote')) $('bootRebootNote').style.display = bootMod ? 'block' : 'none';
  [['pollSel','poll'], ['protoSel','proto'], ['resSel','res']].forEach(([id, k]) => {
    const badge = $(id + 'Badge');
    if (badge) badge.classList.toggle('active', on && cfg[k] !== base[k]);
  });
}


async function autoConnectSaved(retries = 5, delayMs = 600) {
  for (let i = 0; i < retries; i++) {
    const saved = await navigator.hid.getDevices();
    const match = saved.find(d => d.collections.some(c =>
      c.usagePage === 0xFF00 && c.usage === 0x01 &&
      c.inputReports.some(r => r.reportId === 6) &&
      c.outputReports.some(r => r.reportId === 6)
    ));
    if (match) {
      try {
        dev = match;
        if (!dev.opened) await dev.open();
        dev.oninputreport = onRx;
        setOnline(true);
        $('benchBtn').disabled = false;
        await tx(OP.CFG);
        return true;
      } catch (e) {
        // Device still re-enumerating after reboot; retry
        dev = null;
      }
    }
    if (i < retries - 1) await new Promise(r => setTimeout(r, delayMs));
  }
  return false;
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
    const oldDev = dev; dev = null; manualDisconnect = true; setOnline(false);
    await oldDev.close().catch(() => {});
    return;
  }
  if (!manualDisconnect && await autoConnectSaved()) return;
  const devs = await navigator.hid.requestDevice({ filters: [{ usagePage: 0xFF00, usage: 0x01 }] });
  if (!devs.length) return;
  const ok = devs[0].collections.some(c => c.usagePage === 0xFF00 && c.usage === 0x01 && c.inputReports.some(r => r.reportId === 6));
  if (!ok) { alert('Selected device is not Trackball Ace.'); await devs[0].forget(); return; }
  manualDisconnect = false; dev = devs[0]; await dev.open(); dev.oninputreport = onRx;
  setOnline(true); $('benchBtn').disabled = false;
  await tx(OP.CFG);
};

navigator.hid.addEventListener('disconnect', e => {
  if (dev && e.device === dev) { clearInterval(timer); timer = null; bench = false; dev = null; setOnline(false); }
});

if ($('saveBtn')) $('saveBtn').onclick = async () => {
  $('saveBtn').disabled = true;
  await q;                    // Ensure all staged reports (OP.POLL, etc.) are sent first
  await tx(OP.SAVE);          // Commit stagedCfg to NVS & reboot
  await new Promise(r => setTimeout(r, 150)); // Let WebHID flush before tearing down
  clearInterval(timer); timer = null; bench = false;
  const oldDev = dev; dev = null;
  if (oldDev) await oldDev.close().catch(() => {});
  rulesDirty = false; macrosDirty = false; setOnline(false);
  setTimeout(() => autoConnectSaved(6, 700), 1200);
};

if ($('rebootBtn')) $('rebootBtn').onclick = async () => {
  await q;
  await tx(OP.REBOOT);
  clearInterval(timer); timer = null; bench = false;
  const oldDev = dev; dev = null;
  if (oldDev) await oldDev.close().catch(() => {});
  rulesDirty = false; macrosDirty = false; setOnline(false);
  setTimeout(() => autoConnectSaved(5, 600), 1500);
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
    syncUi(); base = { ...cfg, dofSrc:[...cfg.dofSrc], dofSens:[...cfg.dofSens] }; if (d.getUint8(30) === 1) base.step = -1; refreshSave();
    tx(OP.TIMING_GET);
    } else if (c === OP.TIMING_GET) {
    Object.assign(timing, {
      deb: d.getUint8(1), eng: d.getUint16(2, true), rel: d.getUint16(4, true),
      tapMax: d.getUint16(6, true), tap: d.getUint16(8, true),
      hStart: d.getUint16(10, true), hStep: d.getUint16(12, true),
      nMax: d.getUint8(14), dDrag: d.getUint8(15), axStr: d.getUint16(16, true)
    });
    renderTimingUi(); startRuleSync();
    } else if (c === OP.RULE_GET) {
    const chunk = d.getUint8(1), cnt = d.getUint8(2), gen = d.getUint8(58);
    if (gen !== (ruleGen & 0xFF) || gotRuleChunks.has(chunk)) return;
    gotRuleChunks.add(chunk);
    for (let i = 0; i < cnt; i++) {
      const o = 3 + i * 11;
      const lid = d.getUint8(o);
      if (lid !== 255) {
        rules.push({
          layerId: lid, pattern: d.getUint8(o+1), modMask: d.getUint8(o+2),
          trig1: d.getUint8(o+3), trig2: d.getUint8(o+4), tapOrTier: d.getUint8(o+5),
          lifecycle: d.getUint8(o+6), actionType: d.getUint8(o+7), actionMod: d.getUint8(o+8),
          actionCode: d.getUint8(o+9), priority: d.getUint8(o+10)
        });
      }
    }
    if (chunk < 25) tx(OP.RULE_GET, [chunk + 1, ruleGen & 0xFF]);
    else { renderLayerStudio(); startMacroSync(); }
    } else if (c === OP.MACRO_GET) {
    const chunk = d.getUint8(1), cnt = d.getUint8(2), gen = d.getUint8(59);
    if (gen !== (macroGen & 0xFF) || gotMacroChunks.has(chunk)) return;
    gotMacroChunks.add(chunk);
    const off = chunk * 56;
    for (let i = 0; i < cnt && (off + i) < MACRO_HEAP_MAX; i++) macroRawBuf[off + i] = d.getUint8(3 + i);
    if (chunk < 54) tx(OP.MACRO_GET, [chunk + 1, macroGen & 0xFF]);
    else { decodeMacroHeap(); renderMacroStudio(); renderLayerStudio(); }
  } else if (c === OP.TELEM) renderTelem(d);
}

function txTiming() {
  const b = [
    timing.deb,
    timing.eng & 255, timing.eng >> 8,
    timing.rel & 255, timing.rel >> 8,
    timing.tapMax & 255, timing.tapMax >> 8,
    timing.tap & 255, timing.tap >> 8,
    timing.hStart & 255, timing.hStart >> 8,
    timing.hStep & 255, timing.hStep >> 8,
    timing.nMax, timing.dDrag,
    timing.axStr & 255, timing.axStr >> 8
  ];
  tx(OP.TIMING_SET, b);
  rulesDirty = true; refreshSave();
}

async function pushAllRules() {
  const padded = [...rules];
  while (padded.length < 128) padded.push({ layerId:255, pattern:0, modMask:0, trig1:0, trig2:0, tapOrTier:0, lifecycle:0, actionType:0, actionMod:0, actionCode:0, priority:0 });
  for (let chunk = 0; chunk < 26; chunk++) {
    const slice = padded.slice(chunk * 5, chunk * 5 + 5);
    const pkt = [chunk, slice.length];
    slice.forEach(r => pkt.push(r.layerId, r.pattern, r.modMask, r.trig1, r.trig2, r.tapOrTier, r.lifecycle, r.actionType, r.actionMod, r.actionCode, r.priority));
    
    await tx(OP.RULE_SET, pkt);
  }
  rulesDirty = true; refreshSave();
}
// ==========================================
// Macro Bytecode Compiler & Decompiler (UTF-8 + AHK-Lite)
// ==========================================
const SPECIAL_KEYS = {
  ENTER:40, RETURN:40, ESC:41, ESCAPE:41, BACKSPACE:42, BS:42, TAB:43, SPACE:44,
  DELETE:76, DEL:76, INSERT:73, INS:73, HOME:74, END:77, PGUP:75, PAGEUP:75, PGDN:78, PAGEDOWN:78,
  RIGHT:79, LEFT:80, DOWN:81, UP:82,
  F1:58, F2:59, F3:60, F4:61, F5:62, F6:63, F7:64, F8:65, F9:66, F10:67, F11:68, F12:69
};
function nameToHid(tok) {
  const u = tok.toUpperCase();
  if (SPECIAL_KEYS[u]) return SPECIAL_KEYS[u];
  if (u.length === 1 && u >= 'A' && u <= 'Z') return u.charCodeAt(0) - 61;
  if (u.length === 1 && u >= '0' && u <= '9') return u === '0' ? 39 : (+u + 29);
  return 0;
}
function hidToName(code) {
  for (const [k, v] of Object.entries(SPECIAL_KEYS)) if (v === code) return k[0] + k.slice(1).toLowerCase();
  if (code >= 4 && code <= 29) return String.fromCharCode(code + 61);
  if (code >= 30 && code <= 38) return String(code - 29);
  if (code === 39) return '0';
  return '0x' + code.toString(16).toUpperCase();
}
function compileMacroBytes(m) {
  const enc = new TextEncoder();
  const out = [];
  const str = (m && typeof m.text === 'string') ? m.text : '';
  const pushText = s => {
    if (!s) return;
    const bytes = enc.encode(s);
    out.push(0x01, bytes.length & 255, bytes.length >> 8, ...bytes);
  };
  if (m && m.literal) {
    pushText(str);
    return out;
  }
  const re = /{([^{}]+)}/g;
  let last = 0, match;
  while ((match = re.exec(str)) !== null) {
    if (match.index > last) pushText(str.slice(last, match.index));
    last = re.lastIndex;
    const tag = match[1].trim();
    const waitM = tag.match(/^(?:wait|sleep)\s+(\d+)$/i);
    if (waitM) {
      const ms = Math.min(65535, parseInt(waitM[1], 10));
      out.push(0x06, ms & 255, ms >> 8);
      continue;
    }
    const low = tag.toLowerCase();
    if (low === 'click' || low === 'lbutton') { out.push(0x05, 1, 0); continue; }
    if (low === 'rightclick' || low === 'rbutton') { out.push(0x05, 2, 0); continue; }
    if (low === 'middleclick' || low === 'mbutton') { out.push(0x05, 4, 0); continue; }
    if (low === 'lbutton down') { out.push(0x05, 1, 1); continue; }
    if (low === 'lbutton up')   { out.push(0x05, 1, 2); continue; }
    const holdM = tag.match(/^(ctrl|shift|alt|win)\s+(down|up)$/i);
    if (holdM) {
      const mm = holdM[1].toLowerCase() === 'ctrl' ? 1 : holdM[1].toLowerCase() === 'shift' ? 2 : holdM[1].toLowerCase() === 'alt' ? 4 : 8;
      out.push(holdM[2].toLowerCase() === 'down' ? 0x03 : 0x04, mm, 0);
      continue;
    }
    const parts = tag.split('+').map(s => s.trim());
    let mod = 0, key = 0;
    parts.forEach(p => {
      const pl = p.toLowerCase();
      if (pl === 'ctrl' || pl === 'control') mod |= 1;
      else if (pl === 'shift') mod |= 2;
      else if (pl === 'alt') mod |= 4;
      else if (pl === 'win' || pl === 'meta') mod |= 8;
      else key = nameToHid(p);
    });
    if (key || mod) out.push(0x02, mod, key);
  }
  if (last < str.length) pushText(str.slice(last));
  return out;
}
function computeMacroHeapBytes() {
  let total = 1; // +1 for terminating 0xFF
  macros.forEach(m => { total += 3 + compileMacroBytes(m).length; });
  return total;
}
function decodeMacroHeap() {
  const dec = new TextDecoder();
  macros = [];
  let pos = 0;
  while (pos + 3 <= MACRO_HEAP_MAX) {
    const id = macroRawBuf[pos];
    if (id === 255) break;
    const len = macroRawBuf[pos + 1] | (macroRawBuf[pos + 2] << 8);
    if (pos + 3 + len > MACRO_HEAP_MAX) break;
    const end = pos + 3 + len;
    let p = pos + 3, txt = '', hasCmd = false;
    while (p < end) {
      const op = macroRawBuf[p++];
      if (op === 0x01 && p + 2 <= end) {
        const tl = macroRawBuf[p] | (macroRawBuf[p + 1] << 8); p += 2;
        txt += dec.decode(macroRawBuf.slice(p, Math.min(end, p + tl)));
        p += tl;
      } else if (op === 0x02 && p + 2 <= end) {
        hasCmd = true;
        const m = macroRawBuf[p++], k = macroRawBuf[p++];
        const mods = [m&1?'Ctrl':'', m&2?'Shift':'', m&4?'Alt':'', m&8?'Win':''].filter(Boolean);
        if (k) mods.push(hidToName(k));
        txt += `{${mods.join('+')}}`;
      } else if ((op === 0x03 || op === 0x04) && p + 2 <= end) {
        hasCmd = true;
        const m = macroRawBuf[p++];
        p++;
        const mn = m&1?'Ctrl':m&2?'Shift':m&4?'Alt':'Win';
        txt += `{${mn} ${op === 0x03 ? 'Down' : 'Up'}}`;
      } else if (op === 0x05 && p + 2 <= end) {
        hasCmd = true;
        const bm = macroRawBuf[p++], md = macroRawBuf[p++];
        if (md === 1) txt += '{LButton Down}';
        else if (md === 2) txt += '{LButton Up}';
        else txt += bm === 2 ? '{RightClick}' : bm === 4 ? '{MiddleClick}' : '{Click}';
      } else if (op === 0x06 && p + 2 <= end) {
        hasCmd = true;
        const ms = macroRawBuf[p] | (macroRawBuf[p + 1] << 8); p += 2;
        txt += `{Wait ${ms}}`;
      } else break;
    }
    macros.push({ id, literal: !hasCmd && (id === 0 || txt.includes('{')), text: txt });
    pos = end;
  }
  if (macros.length === 0) macros.push({ id: 0, literal: true, text: '' });
  if (!macros.some(m => m.id === selMacroId)) selMacroId = macros[0].id;
}
async function pushAllMacros() {
  const heap = new Uint8Array(MACRO_HEAP_MAX);
  heap.fill(255);
  let pos = 0;
  for (const m of macros) {
    const pay = compileMacroBytes(m);
    if (pos + 3 + pay.length >= MACRO_HEAP_MAX) break;
    heap[pos] = m.id;
    heap[pos + 1] = pay.length & 255;
    heap[pos + 2] = pay.length >> 8;
    heap.set(pay, pos + 3);
    pos += 3 + pay.length;
  }
  for (let chunk = 0; chunk < 55; chunk++) {
    const off = chunk * 56;
    const cnt = Math.min(56, MACRO_HEAP_MAX - off);
    const slice = Array.from(heap.slice(off, off + cnt));
    await tx(OP.MACRO_SET, [chunk, cnt, ...slice]);
  }
  macrosDirty = true; refreshSave();
}
function renderMacroStudio() {
  const box = $('macroStudio');
  if (!box) return;
  box.innerHTML = '';
  const used = computeMacroHeapBytes();
  const left = Math.max(0, MACRO_HEAP_MAX - used);

  if ($('macroHeapBadge')) {
    $('macroHeapBadge').textContent = `${used} / ${MACRO_HEAP_MAX} bytes used (${left} left)`;
    $('macroHeapBadge').style.color = left < 120 ? '#f87171' : '#38bdf8';
  }
  const topRow = document.createElement('div');
  topRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap';
  const leftGrp = document.createElement('div');
  leftGrp.style.cssText = 'display:flex;align-items:center;gap:6px';
  const mSel = document.createElement('select');
  macros.forEach(m => {
    const o = document.createElement('option'); o.value = m.id;
    const preview = (m.text || '(empty)').replace(/\s+/g, ' ').slice(0, 22);
    o.textContent = `Macro #${m.id}: ${preview}`;
    mSel.appendChild(o);
  });
  mSel.value = String(selMacroId);
  mSel.onchange = () => { selMacroId = +mSel.value; renderMacroStudio(); };
  const newBtn = document.createElement('button');
  newBtn.textContent = '+ New Macro';
  newBtn.style.cssText = 'background:#0f766e;padding:5px 10px;font-size:12px';
  newBtn.disabled = left < 16 || macros.length >= 250;
  newBtn.onclick = () => {
    let nextId = 0;
    while (macros.some(m => m.id === nextId)) nextId++;
    macros.push({ id: nextId, literal: false, text: '' });
    selMacroId = nextId;
    pushAllMacros(); renderMacroStudio(); renderLayerStudio();
  };
  const delBtn = document.createElement('button');
  delBtn.textContent = 'Delete';
  delBtn.style.cssText = 'background:#991b1b;padding:5px 10px;font-size:12px';
  delBtn.disabled = macros.length <= 1;
  delBtn.onclick = () => {
    macros = macros.filter(m => m.id !== selMacroId);
    selMacroId = macros[0].id;
    pushAllMacros(); renderMacroStudio(); renderLayerStudio();
  };
  leftGrp.append(mSel, newBtn, delBtn);
  const curM = macros.find(m => m.id === selMacroId) || macros[0];
  const litLbl = document.createElement('label');
  litLbl.style.cssText = 'display:flex;align-items:center;gap:5px;font-size:12px;cursor:pointer';
  const litChk = document.createElement('input');
  litChk.type = 'checkbox'; litChk.checked = !!curM.literal;
  litChk.onchange = () => { curM.literal = litChk.checked; pushAllMacros(); renderMacroStudio(); };
  litLbl.append(litChk, 'Literal Unicode Text (ignore {tags})');
  topRow.append(leftGrp, litLbl);
  box.appendChild(topRow);
  // Quick-insert helper bar for AHK-Lite tags
  if (!curM.literal) {
    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px';
    [['+ Wait 100ms', '{Wait 100}'], ['+ Enter', '{Enter}'], ['+ Ctrl+C', '{Ctrl+C}'], ['+ Ctrl+V', '{Ctrl+V}'], ['+ Click', '{Click}']].forEach(([lbl, tag]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = lbl;
      b.style.cssText = 'background:#334155;font-size:11px;padding:3px 8px';
      b.onclick = () => {
        const ta = $('macroText');
        const s = ta.selectionStart ?? curM.text.length;
        curM.text = curM.text.slice(0, s) + tag + curM.text.slice(s);
        renderMacroStudio();
        pushAllMacros();
      };
      bar.appendChild(b);
    });
    box.appendChild(bar);
  }
  const ta = document.createElement('textarea');
  ta.id = 'macroText';
  ta.rows = 4;
  ta.style.cssText = 'width:100%;box-sizing:border-box;font-family:monospace;font-size:12px;resize:vertical';
  ta.placeholder = curM.literal
  ? 'Type or paste any Unicode text/article verbatim...'
  : 'Type text and/or inline commands, e.g. Hello!{Wait 150}{Enter}{Ctrl+S}';
  ta.value = curM.text;
  let syncTimer = null;
  ta.oninput = () => {
    const prev = curM.text;
    curM.text = ta.value;
    if (computeMacroHeapBytes() > MACRO_HEAP_MAX) {
      curM.text = prev;
      ta.value = prev;
      return;
    }
    const u = computeMacroHeapBytes();
    if ($('macroHeapBadge')) $('macroHeapBadge').textContent = `${u} / ${MACRO_HEAP_MAX} bytes used (${MACRO_HEAP_MAX - u} left)`;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { pushAllMacros(); renderLayerStudio(); }, 350);
  };
  box.appendChild(ta);
}
// ==========================================
// Unified Rule Engine UI (Lifecycles x Actions + Analog Axis Strokes)
// ==========================================
const PAT_NAMES  = ['Single', 'Chord', '1-Mod + 1-Trig', '1-Mod + 2-Trig', '2-Mod + 1-Trig', '2-Mod + 2-Trig', 'Axis Stroke', 'Layer Meta'];
const LIFE_NAMES = ['Pulse', 'Toggle', 'Hold', 'One-Shot'];
const ACT_NAMES  = ['None', 'Mouse Btn', 'Key Combo', 'Layer', 'Mode Flag', 'Axis Drive', '6DOF Btn', 'Macro ("Article")'];
const BTN_NAMES  = ['', 'A', 'B', 'C', 'D'];
const AXIS_SRCS  = ['Ball L/R (X)', 'Ball U/D (Y)', 'Ball Twist (Z)', 'Scroll Ring'];
const MODE_FLAGS = [[1, '6DOF Pan Mode'], [2, 'Twist Scroll'], [3, 'Precision Slow (0.5x)']];
const DRIVE_AXES = ['Cursor X', 'Cursor Y', 'V-Scroll', 'H-Scroll', 'Tx (Pan X)', 'Ty (Pan Y)', 'Tz (Zoom Z)', 'Rx (Pitch)', 'Ry (Roll)', 'Rz (Yaw)'];
const maskStr = m => ['A','B','C','D'].filter((_, i) => m & (1 << i)).join('+') || 'None';

function renderTimingUi() {
  const el = $('timingControls');
  if (!el) return;
  el.innerHTML = '';
  const g = mkGrid(el, 3);
  const fields = [
    ['deb', 'Debounce (1-50 ms)', 1, 50],
    ['tapMax', 'Tap Max Cutoff (50-500 ms)', 50, 500],
    ['tap', 'Multi-Tap Gap (50-500 ms)', 50, 500],
    ['dDrag', 'Motion Gate Deadband (1-30)', 1, 30],
    ['axStr', 'Analog Stroke Window (50-1000 ms)', 50, 1000],
    ['nMax', 'Max Hold Tiers (1-16)', 1, 16],
    ['hStart', 'Hold Tier 1 Start (200-3000 ms)', 200, 3000],
    ['hStep', 'Hold Tier Step (200-2000 ms)', 200, 2000],
    ['eng', 'Chord Engage Window (10-150 ms)', 10, 150],
    ['rel', 'Chord Release Window (10-200 ms)', 10, 200]
  ];
  fields.forEach(([k, label, min, max]) => {
    const box = document.createElement('div');
    const lbl = document.createElement('label'); lbl.style.cssText = 'display:block;font-size:12px;margin-bottom:3px';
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
  if (!confirm('Reset ALL settings, timings, layers, and macros back to factory defaults?')) return;
  await tx(OP.RESET);
};
if ($('defMotionBtn')) $('defMotionBtn').onclick = async () => {
  if (!confirm('Restore default Motion, Blend, and 6DOF Axis settings?')) return;
  await tx(OP.RESET_MOTION);
};
const ORDERED_MASKS = [1, 2, 4, 8, 3, 5, 9, 6, 10, 12, 7, 11, 13, 14, 15];
const MOUSE_BTNS = [[1,'Left Click'],[2,'Right Click'],[4,'Middle Click'],[8,'Back'],[16,'Forward']];
const bitCount = m => ((m&1)?1:0)+((m&2)?1:0)+((m&4)?1:0)+((m&8)?1:0);
function fmtAction(r) {
  if (r.actionType === 1) return (MOUSE_BTNS.find(x => x[0] === r.actionCode)?.[1]) || `Mouse (${r.actionCode})`;
  if (r.actionType === 2) return fmtKey(r.actionMod, r.actionCode);
  if (r.actionType === 3) return `Layer ${r.actionCode}`;
  if (r.actionType === 4) return (MODE_FLAGS.find(x => x[0] === r.actionCode)?.[1]) || `Mode ${r.actionCode}`;
  if (r.actionType === 5) {
    const spd = (r.actionCode > 127) ? (r.actionCode - 256) : r.actionCode;
    return `Drive ${DRIVE_AXES[r.actionMod] || 'Axis'} (${spd > 0 ? '+' + spd : spd})`;
  }
  if (r.actionType === 6) return `6DOF Btn ${r.actionCode}`;
  if (r.actionType === 7) return `Macro #${r.actionCode}`;
  return 'None';
}

function getLayerMeta(layerId) {
  let meta = rules.find(r => r.layerId === layerId && r.pattern === 7);
  if (!meta) {
    meta = { layerId, pattern: 7, modMask: (layerId === 0 ? 0x02 : 0x00), trig1: 0, trig2: 0, tapOrTier: 0, lifecycle: 0, actionType: 0, actionMod: 0, actionCode: 0, priority: 255 };
    rules.push(meta);
  }
  return meta;
}
function isSameTrigger(a, b) {
  return a.layerId === b.layerId && a.pattern === b.pattern && a.modMask === b.modMask &&
  a.trig1 === b.trig1 && a.trig2 === b.trig2 && a.tapOrTier === b.tapOrTier && a.lifecycle === b.lifecycle;
}
function isExactDuplicate(a, b) {
  return isSameTrigger(a, b) && a.actionType === b.actionType && a.actionMod === b.actionMod && a.actionCode === b.actionCode;
}

function renderLayerStudio() {
  if (!$('layerTabs')) return;
  $('rulePoolBadge').textContent = `${rules.length} / 128 Rules`;
  if (editingRule && (!rules.includes(editingRule) || editingRule.layerId !== selLayer)) editingRule = null;
  if ($('defLayerBtn')) {
    $('defLayerBtn').title = `Restore default rules for Layer ${selLayer}`;
    $('defLayerBtn').onclick = async () => {
      if (!confirm(`Restore default rules for Layer ${selLayer}?`)) return;
      editingRule = null;
      await tx(OP.RULE_CLR, [2, selLayer]);
      rulesDirty = true; refreshSave(); startRuleSync();
    };
  }
  const maxDefined = rules.reduce((mx, r) => Math.max(mx, r.layerId), 0);
  const visibleLayers = Math.max(1, maxDefined + 1);
  if (selLayer >= visibleLayers) selLayer = visibleLayers - 1;
  const meta = getLayerMeta(selLayer);
  const layerRules = rules.filter(r => r.layerId === selLayer && r.pattern !== 7).sort((a, b) => b.priority - a.priority);
  const hasMultiTap = layerRules.some(r => (r.pattern === 0 || r.pattern === 1) && r.lifecycle !== 2 && r.tapOrTier >= 2 && r.tapOrTier <= 3);
  const estUs = (1.5 + layerRules.length * 0.18).toFixed(1);
  $('perfBanner').innerHTML =
    `<b>Layer ${selLayer} Impact:</b> Tap Delay: <b>${hasMultiTap ? timing.tap + ' ms (Multi-Tap)' : '0 ms (Instant)'}</b> | ` +
    `Tap Max: <b>${timing.tapMax} ms</b> | Loop Cost: <b>~${estUs} &micro;s/tick</b>`;

  const tabs = $('layerTabs'); tabs.innerHTML = '';
  for (let l = 0; l < visibleLayers; l++) {
    const btn = document.createElement('button');
    const lm = getLayerMeta(l);
    btn.textContent = `Layer ${l}${(lm.modMask & 1) ? ' (6DOF)' : ''}`;
    btn.style.background = (l === selLayer) ? '#2563eb' : '#1e293b';
    btn.onclick = () => { selLayer = l; editingRule = null; renderLayerStudio(); };
    tabs.appendChild(btn);
  }
  if (layerRules.length > 0 && rules.length < 128 && selLayer === visibleLayers - 1) {
    const addB = document.createElement('button');
    addB.textContent = `+ Layer ${visibleLayers}`;
    addB.style.background = '#0f766e';
    addB.onclick = () => {
      rules.push({ layerId: visibleLayers, pattern: 7, modMask: 0, trig1: 0, trig2: 0, tapOrTier: 0, lifecycle: 0, actionType: 0, actionMod: 0, actionCode: 0, priority: 255 });
      rules.push({ layerId: visibleLayers, pattern: 0, modMask: 1, trig1: 0, trig2: 0, tapOrTier: 1, lifecycle: 0, actionType: 1, actionMod: 0, actionCode: 1, priority: 10 });
      selLayer = visibleLayers; editingRule = null; pushAllRules(); renderLayerStudio();
    };
    tabs.appendChild(addB);
  }
  
  // Per-Layer Kinematics Flags (6DOF Active & Twist Scroll Enabled)
  const opts = $('layerOpts'); opts.innerHTML = '';
  const mkLayerFlag = (bit, label) => {
    const chk = document.createElement('input'); chk.type = 'checkbox';
    chk.checked = (meta.modMask & bit) !== 0;
    chk.onchange = () => {
      if (chk.checked) meta.modMask |= bit; else meta.modMask &= ~bit;
      pushAllRules(); renderLayerStudio();
    };
    const lbl = document.createElement('label'); lbl.style.cssText = 'font-size:13px;margin-right:16px;cursor:pointer';
    lbl.append(chk, ' ' + label);
    opts.appendChild(lbl);
  };
  mkLayerFlag(0x01, 'Enable 6DOF Kinematics');
  mkLayerFlag(0x02, 'Enable Twist Scroll');
  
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
  
  // Rule List
  const list = $('ruleList'); list.innerHTML = '';
  layerRules.forEach(r => {
    const isSel = (r === editingRule);
    const row = document.createElement('div');
    row.style.cssText = `display:flex;justify-content:space-between;align-items:center;background:${isSel ? '#1e293b' : '#0f172a'};border:1px solid ${isSel ? '#38bdf8' : '#334155'};border-radius:6px;padding:6px 10px;margin-bottom:6px;font-size:12px;cursor:pointer`;
    row.onclick = () => { editingRule = isSel ? null : r; renderLayerStudio(); };
    
    let srcDesc = '';
    if (r.pattern === 6) {
      srcDesc = `Axis Stroke: <b>${AXIS_SRCS[r.modMask] || 'Axis'} (${r.trig1 === 1 ? '+' : '-'} &ge; ${r.trig2})</b>`;
      } else if (r.pattern >= 2 && r.pattern <= 5) {
      srcDesc = `${PAT_NAMES[r.pattern]}: <b>${maskStr(r.modMask)}</b> &rarr; ${BTN_NAMES[r.trig1]}${r.trig2 ? ' &rarr; ' + BTN_NAMES[r.trig2] : ''}`;
      } else {
      const gateStr = r.lifecycle === 2
      ? (['Any/Timer', 'Ball Move', 'Ring Move', 'After 1-Tap', 'After 2-Tap'][r.tapOrTier] || 'Hold')
      : (r.tapOrTier >= 11 ? `Hold Tier ${r.tapOrTier - 10}` : `${r.tapOrTier}-Tap`);
      srcDesc = `${PAT_NAMES[r.pattern]}: <b>${maskStr(r.modMask)}</b> [${gateStr}]`;
    }
    
    const info = document.createElement('span');
    info.innerHTML = `<b>[P:${r.priority}]</b> ${srcDesc} &bull; <i>${LIFE_NAMES[r.lifecycle]}</i> &rArr; <span style="color:#38bdf8">${fmtAction(r)}</span>`;
    const ctrls = document.createElement('div'); ctrls.style.cssText = 'display:flex;gap:4px';
    const upB = document.createElement('button'); upB.textContent = '↑'; upB.style.padding = '2px 6px';
    upB.onclick = e => { e.stopPropagation(); r.priority = Math.min(255, r.priority + 5); pushAllRules(); renderLayerStudio(); };
    const dnB = document.createElement('button'); dnB.textContent = '↓'; dnB.style.padding = '2px 6px';
    dnB.onclick = e => { e.stopPropagation(); r.priority = Math.max(0, r.priority - 5); pushAllRules(); renderLayerStudio(); };
    const rmB = document.createElement('button'); rmB.textContent = '✕'; rmB.style.cssText = 'background:#7f1d1d;padding:2px 6px';
    rmB.onclick = e => { e.stopPropagation(); if (editingRule === r) editingRule = null; rules = rules.filter(x => x !== r); pushAllRules(); renderLayerStudio(); };
    ctrls.append(upB, dnB, rmB); row.append(info, ctrls); list.appendChild(row);
  });
  
  // Unified SuperRule Builder / Editor
  const rb = $('ruleBuilder');
  rb.innerHTML = `<div style="font-size:12px;font-weight:600;margin-bottom:6px;color:${editingRule ? '#38bdf8' : '#e2e8f0'}">` +
  `${editingRule ? 'Edit Selected Rule in Layer ' + selLayer : 'Add Rule to Layer ' + selLayer}</div>`;
  
  const g1 = mkGrid(rb, 4);
  const patSel = document.createElement('select');
  [['single','Single'],['chord','Chord'],['mod','Mod + Trigger(s)'],['axis','Analog Axis Stroke']].forEach(([v,t]) => {
    const o = document.createElement('option'); o.value = v; o.textContent = t; patSel.appendChild(o);
  });
  const modSel  = document.createElement('select');
  const lifeSel = document.createElement('select');
  LIFE_NAMES.forEach((n, i) => { const o = document.createElement('option'); o.value = i; o.textContent = n; lifeSel.appendChild(o); });
  const tierSel = document.createElement('select');
  g1.append(patSel, modSel, lifeSel, tierSel);
  
  const g2 = mkGrid(rb, 4);
  const t1Sel = document.createElement('select'), t2Sel = document.createElement('select');
  const actSel = document.createElement('select');
  ACT_NAMES.slice(1).forEach((n, i) => { const o = document.createElement('option'); o.value = i + 1; o.textContent = n; actSel.appendChild(o); });
  
  const targetWrap = document.createElement('div');
  targetWrap.style.cssText = 'display:flex;gap:4px';
  const codeSel = document.createElement('select'); codeSel.style.width = '100%';
  const codeInp = document.createElement('input'); codeInp.type = 'text'; codeInp.readOnly = true;
  codeInp.style.cssText = 'width:100%;box-sizing:border-box;display:none';
  const spdInp = document.createElement('input'); spdInp.type = 'number'; spdInp.min = -127; spdInp.max = 127; spdInp.value = 30;
  spdInp.title = 'Signed speed (-127 to +127)'; spdInp.style.cssText = 'width:68px;box-sizing:border-box;display:none';
  targetWrap.append(codeSel, codeInp, spdInp);
  g2.append(t1Sel, t2Sel, actSel, targetWrap);
  
  let recMod = 0;
  function refreshBuilderState() {
    const p = patSel.value, lf = +lifeSel.value;
    const prevM = +modSel.value;
    modSel.innerHTML = '';
    if (p === 'axis') {
      AXIS_SRC.forEach((n, i) => { const o = document.createElement('option'); o.value = i; o.textContent = n; modSel.appendChild(o); });
      if ([0,1,2,3].includes(prevM)) modSel.value = prevM;
      lifeSel.value = '0'; lifeSel.disabled = true;
      } else {
      lifeSel.disabled = (p === 'mod');
      if (p === 'mod') lifeSel.value = '0';
      const validMasks = ORDERED_MASKS.filter(m =>
        p === 'single' ? bitCount(m) === 1 :
        p === 'chord'  ? bitCount(m) >= 2 :
        (bitCount(m) === 1 || bitCount(m) === 2)
      );
      validMasks.forEach(m => { const o = document.createElement('option'); o.value = m; o.textContent = maskStr(m); modSel.appendChild(o); });
      if (validMasks.includes(prevM)) modSel.value = prevM;
    }
    
    const prevTier = +tierSel.value;
    tierSel.innerHTML = '';
    if (p === 'axis' || p === 'mod') {
      tierSel.disabled = true;
      tierSel.innerHTML = '<option value="0">—</option>';
      } else if (+lifeSel.value === 2) {
      tierSel.disabled = false;
      [[0,'Gate: Any/Timer'],[1,'Gate: Ball Move'],[2,'Gate: Ring Move'],[3,'Gate: After 1-Tap'],[4,'Gate: After 2-Tap']].forEach(([v,t]) => {
        const o = document.createElement('option'); o.value = v; o.textContent = t; tierSel.appendChild(o);
      });
      if ([0,1,2,3,4].includes(prevTier)) tierSel.value = prevTier;
      } else {
      tierSel.disabled = false;
      const opts = [[1,'1-Tap'],[2,'2-Tap'],[3,'3-Tap'],...Array.from({length:timing.nMax},(_,i)=>[11+i,`Hold Tier ${i+1}`])];
      opts.forEach(([v,t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; tierSel.appendChild(o); });
      if (opts.some(([v]) => v === prevTier)) tierSel.value = prevTier;
    }
    
    const prevT1 = +t1Sel.value, prevT2 = +t2Sel.value;
    t1Sel.innerHTML = ''; t2Sel.innerHTML = '';
    if (p === 'axis') {
      t1Sel.disabled = false; t2Sel.disabled = false;
      [[1,'Dir: + (Pos)'],[2,'Dir: - (Neg)']].forEach(([v,t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; t1Sel.appendChild(o); });
      [4, 8, 15, 25, 40, 60, 100].forEach(th => { const o = document.createElement('option'); o.value = th; o.textContent = `Thresh: ${th}`; t2Sel.appendChild(o); });
      if ([1,2].includes(prevT1)) t1Sel.value = prevT1;
      if ([4,8,15,25,40,60,100].includes(prevT2)) t2Sel.value = prevT2;
      } else if (p === 'mod') {
      const curM = +modSel.value;
      const avail = [[1,'A'],[2,'B'],[3,'C'],[4,'D']].filter(([id]) => (curM & (1 << (id - 1))) === 0);
      t1Sel.innerHTML = '<option value="0">T1: None</option>';
      t2Sel.innerHTML = '<option value="0">T2: None</option>';
      avail.forEach(([id, n]) => {
        const o1 = document.createElement('option'); o1.value = id; o1.textContent = `T1: ${n}`; t1Sel.appendChild(o1);
        const o2 = document.createElement('option'); o2.value = id; o2.textContent = `T2: ${n}`; t2Sel.appendChild(o2);
      });
      t1Sel.disabled = false;
      
      if (avail.some(([id]) => id === prevT1)) t1Sel.value = prevT1;
      t2Sel.disabled = (+t1Sel.value === 0);
      if (!t2Sel.disabled && avail.some(([id]) => id === prevT2)) t2Sel.value = prevT2;
      } else {
      t1Sel.disabled = true; t2Sel.disabled = true;
      t1Sel.innerHTML = 'T1: —';
      t2Sel.innerHTML = 'T2: —';
    }
  }
  function refreshActionTarget() {
    const a = +actSel.value;
    recMod = 0;
    codeSel.style.display = (a === 2) ? 'none' : '';
    codeInp.style.display = (a === 2) ? '' : 'none';
    spdInp.style.display  = (a === 5) ? '' : 'none';
    codeSel.innerHTML = '';
    if (a === 1) {
      MOUSE_BTNS.forEach(([v,t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; codeSel.appendChild(o); });
    } else if (a === 3) {
      for (let l = 0; l <= visibleLayers; l++) { const o = document.createElement('option'); o.value = l; o.textContent = `Layer ${l}`; codeSel.appendChild(o); }
    } else if (a === 4) {
      MODE_FLAGS.forEach(([v,t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; codeSel.appendChild(o); });
    } else if (a === 5) {
      DRIVE_AXES.forEach((n, i) => { const o = document.createElement('option'); o.value = i; o.textContent = n; codeSel.appendChild(o); });
    } else if (a === 6) {
      for (let s = 1; s <= 32; s++) { const o = document.createElement('option'); o.value = s; o.textContent = `6DOF Btn ${s}`; codeSel.appendChild(o); }
    } else if (a === 7) {
        const list = macros.length ? macros : [{ id: 0 }];
        list.forEach(m => {
          const o = document.createElement('option');
          o.value = m.id;
          o.textContent = `Macro #${m.id}`;
          codeSel.appendChild(o);
        });
    } else if (a === 2) {
      codeInp.value = ''; codeInp.dataset.code = '0'; codeInp.placeholder = 'Click & press key...';
    }
  }
  patSel.onchange = refreshBuilderState;
  modSel.onchange = refreshBuilderState;
  lifeSel.onchange = refreshBuilderState;
  t1Sel.onchange = refreshBuilderState;
  actSel.onchange = refreshActionTarget;
  codeInp.onkeydown = e => {
    e.preventDefault();
    recMod = (e.ctrlKey?1:0) | (e.shiftKey?2:0) | (e.altKey?4:0) | (e.metaKey?8:0);
    codeInp.dataset.code = scanKey(e);
    codeInp.value = fmtKey(recMod, +codeInp.dataset.code);
  };
  if (editingRule) {
    patSel.value = editingRule.pattern === 0 ? 'single' : editingRule.pattern === 1 ? 'chord' : editingRule.pattern === 6 ? 'axis' : 'mod';
    lifeSel.value = String(editingRule.lifecycle);
    refreshBuilderState();
    modSel.value = String(editingRule.modMask);
    refreshBuilderState();
    if (editingRule.pattern >= 2 && editingRule.pattern <= 6) {
      t1Sel.value = String(editingRule.trig1); refreshBuilderState(); t2Sel.value = String(editingRule.trig2);
      } else {
      tierSel.value = String(editingRule.tapOrTier);
    }
    actSel.value = String(editingRule.actionType);
    refreshActionTarget();
    if (editingRule.actionType === 2) {
      recMod = editingRule.actionMod; codeInp.dataset.code = String(editingRule.actionCode); codeInp.value = fmtKey(recMod, editingRule.actionCode);
      } else if (editingRule.actionType === 5) {
      codeSel.value = String(editingRule.actionMod);
      spdInp.value = String((editingRule.actionCode << 24) >> 24);
      } else {
      codeSel.value = String(editingRule.actionCode);
    }
    } else {
    refreshBuilderState(); refreshActionTarget();
  }
  const foot = document.createElement('div');
  foot.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:6px';
  const addBtn = document.createElement('button');
  addBtn.textContent = editingRule ? 'Update Rule' : '+ Add Rule';
  addBtn.style.background = editingRule ? '#2563eb' : '#16a34a';
  addBtn.onclick = () => {
    const p = patSel.value, m = +modSel.value, t1 = +t1Sel.value, t2 = +t2Sel.value, a = +actSel.value, lf = +lifeSel.value;
    if (p === 'mod' && t1 === 0) { alert('Select Trigger T1 for Modifier rule.'); return; }
    const patCode = p === 'single' ? 0 : p === 'chord' ? 1 : p === 'axis' ? 6 : (bitCount(m) === 1 ? (t2 ? 3 : 2) : (t2 ? 5 : 4));
    const cand = {
      layerId: selLayer, pattern: patCode, modMask: m,
      trig1: (p === 'mod' || p === 'axis') ? t1 : 0,
      trig2: (p === 'mod' || p === 'axis') ? t2 : 0,
      tapOrTier: (p === 'single' || p === 'chord') ? +tierSel.value : 0,
      lifecycle: lf, actionType: a,
      actionMod: a === 2 ? recMod : (a === 5 ? +codeSel.value : 0),
      actionCode: a === 2 ? (+codeInp.dataset.code || 0) : (a === 5 ? (Math.max(-127, Math.min(127, +spdInp.value || 0)) & 0xFF) : (+codeSel.value || 0)),
      priority: editingRule ? editingRule.priority : (lf === 2 ? 20 : 15)
    };
    const exact = rules.find(r => r !== editingRule && isExactDuplicate(r, cand));
    if (exact) { editingRule = exact; renderLayerStudio(); return; }
    const conflict = rules.find(r => r !== editingRule && isSameTrigger(r, cand));
    if (conflict) {
      if (!confirm('A rule with this exact trigger already exists in this layer. Replace it?')) return;
      rules = rules.filter(r => r !== conflict);
    }
    if (editingRule) { Object.assign(editingRule, cand); editingRule = null; }
    else { if (rules.length >= 128) return; rules.push(cand); }
    pushAllRules(); renderLayerStudio();
  };
  foot.appendChild(addBtn);
  if (editingRule) {
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Cancel'; cancelBtn.style.background = '#475569';
    cancelBtn.onclick = () => { editingRule = null; renderLayerStudio(); };
    foot.appendChild(cancelBtn);
  }
  rb.appendChild(foot);
}

/*
// ==========================================
// Card 5: Macro & Unicode Article Studio
// ==========================================
function parseMacroHeap(buf) {
  const out = {};
  const dec = new TextDecoder();
  let pos = 0;
  while (pos + 3 <= buf.length) {
    const id = buf[pos];
    if (id === 0xFF) break;
    const len = buf[pos + 1] | (buf[pos + 2] << 8);
    if (pos + 3 + len > buf.length) break;
    const end = pos + 3 + len;
    let p = pos + 3, script = '', literal = true;
    while (p < end) {
      const op = buf[p++];
      if (op === 0x01 && p + 2 <= end) {
        const tLen = buf[p] | (buf[p + 1] << 8); p += 2;
        script += dec.decode(buf.slice(p, Math.min(end, p + tLen)));
        p += tLen;
        } else if (op === 0x06 && p + 2 <= end) {
        literal = false;
        const ms = buf[p] | (buf[p + 1] << 8); p += 2;
        script += `{Wait ${ms}}`;
        } else if ((op === 0x02 || op === 0x03 || op === 0x04) && p + 2 <= end) {
        literal = false;
        const m = buf[p++], k = buf[p++];
        const tag = op === 0x03 ? ' Down' : op === 0x04 ? ' Up' : '';
        script += `{Key ${fmtKey(m, k)}${tag}}`;
        } else if (op === 0x05 && p + 2 <= end) {
        literal = false;
        const mask = buf[p++], mode = buf[p++];
        const btn = mask === 2 ? 'RightClick' : mask === 4 ? 'MiddleClick' : 'Click';
        const suf = mode === 1 ? ' Down' : mode === 2 ? ' Up' : '';
        script += `{${btn}${suf}}`;
      } else break;
    }
    out[id] = { script, literal };
    pos = end;
  }
  if (!out[0]) out[0] = { script: 'Hello Ace!', literal: true };
  return out;
}

function compileMacroScript(script, literal) {
  const enc = new TextEncoder();
  const bytes = [];
  const pushText = txt => {
    if (!txt) return;
    const u8 = enc.encode(txt);
    bytes.push(0x01, u8.length & 0xFF, u8.length >> 8, ...u8);
  };
  if (literal) { pushText(script); return bytes; }
  
  const re = /\{([^}]+)\}/g;
  let last = 0, m;
  while ((m = re.exec(script)) !== null) {
    if (m.index > last) pushText(script.slice(last, m.index));
    const tok = m[1].trim();
    const waitM = tok.match(/^(?:Wait|Sleep)\s+(\d+)$/i);
    if (waitM) {
      const ms = Math.min(65535, Math.max(1, parseInt(waitM[1], 10)));
      bytes.push(0x06, ms & 0xFF, ms >> 8);
      } else if (/^(Click|RightClick|MiddleClick)(?:\s+(Down|Up))?$/i.test(tok)) {
      const cm = tok.match(/^(Click|RightClick|MiddleClick)(?:\s+(Down|Up))?$/i);
      const bMask = /Right/i.test(cm[1]) ? 2 : /Middle/i.test(cm[1]) ? 4 : 1;
      const mode  = !cm[2] ? 0 : /Down/i.test(cm[2]) ? 1 : 2;
      bytes.push(0x05, bMask, mode);
      } else {
      // Parse combos like Ctrl+Shift+C or Shift Down / Enter / Tab / Esc / F1..F12
      const dirM = tok.match(/^(.*?)(?:\s+(Down|Up))?$/i);
      const op = !dirM[2] ? 0x02 : /Down/i.test(dirM[2]) ? 0x03 : 0x04;
      let mod = 0, code = 0;
      dirM[1].split('+').map(s => s.trim()).forEach(part => {
        const up = part.toUpperCase();
        if (up === 'CTRL' || up === 'CONTROL') mod |= 1;
        else if (up === 'SHIFT') mod |= 2;
        else if (up === 'ALT') mod |= 4;
        else if (up === 'WIN' || up === 'META') mod |= 8;
        else if (up === 'ENTER' || up === 'RETURN') code = 40;
        else if (up === 'ESC' || up === 'ESCAPE') code = 41;
        else if (up === 'BACKSPACE' || up === 'BS') code = 42;
        else if (up === 'TAB') code = 43;
        else if (up === 'SPACE') code = 44;
        else if (up === 'DEL' || up === 'DELETE') code = 76;
        else if (up === 'RIGHT') code = 79;
        else if (up === 'LEFT') code = 80;
        else if (up === 'DOWN') code = 81;
        else if (up === 'UP') code = 82;
        else if (/^F([1-9]|1[0-2])$/.test(up)) code = 57 + parseInt(up.slice(1), 10);
        else if (/^[A-Z]$/.test(up)) code = up.charCodeAt(0) - 61;
        else if (/^[0-9]$/.test(up)) code = up === '0' ? 39 : parseInt(up, 10) + 29;
        else if (/^0X[0-9A-F]{2}$/.test(up)) code = parseInt(up, 16);
      });
      bytes.push(op, mod, code);
    }
    last = re.lastIndex;
  }
  if (last < script.length) pushText(script.slice(last));
  return bytes;
}

function packAllMacros() {
  const heap = new Uint8Array(3072);
  heap.fill(0xFF);
  let pos = 0;
  const ids = Object.keys(macros).map(Number).sort((a,b) => a - b);
  for (const id of ids) {
    const pay = compileMacroScript(macros[id].script, macros[id].literal);
    if (pos + 3 + pay.length > 3072) break;
    heap[pos] = id;
    heap[pos + 1] = pay.length & 0xFF;
    heap[pos + 2] = pay.length >> 8;
    heap.set(pay, pos + 3);
    pos += 3 + pay.length;
  }
  return { heap, used: pos };
}

async function pushAllMacros() {
  const { heap } = packAllMacros();
  for (let chunk = 0; chunk < 55; chunk++) {
    const slice = heap.slice(chunk * 56, chunk * 56 + 56);
    await tx(OP.MACRO_SET, [chunk, slice.length, ...slice]);
  }
  rulesDirty = true;
  refreshSave();
}

function renderMacroStudio() {
  const box = $('macroStudio');
  if (!box) return;
  box.innerHTML = '';
  const ids = Object.keys(macros).map(Number).sort((a,b) => a - b);
  if (!ids.includes(selMacroId)) selMacroId = ids[0] ?? 0;
  if (!macros[selMacroId]) macros[selMacroId] = { script: '', literal: true };
  
  const { used } = packAllMacros();
  const rem = 3072 - used;
  if ($('macroHeapBadge')) {
    $('macroHeapBadge').textContent = `${used} / 3,072 B (${rem} B left)`;
    $('macroHeapBadge').style.color = rem < 128 ? '#f87171' : '#38bdf8';
  }
  
  // Macro Slot Tabs + Add/Delete
  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;align-items:center';
  ids.forEach(id => {
    const b = document.createElement('button');
    b.textContent = `Macro #${id}`;
    b.style.background = id === selMacroId ? '#2563eb' : '#1e293b';
    b.onclick = () => { selMacroId = id; renderMacroStudio(); };
    bar.appendChild(b);
  });
  if (rem >= 8 && ids.length < 128) {
    const nextId = ids.length ? Math.max(...ids) + 1 : 0;
    const addB = document.createElement('button');
    addB.textContent = `+ Macro #${nextId}`;
    addB.style.background = '#0f766e';
    addB.onclick = () => { macros[nextId] = { script: '', literal: true }; selMacroId = nextId; renderMacroStudio(); renderLayerStudio(); };
    bar.appendChild(addB);
  }
  if (ids.length > 1) {
    const delB = document.createElement('button');
    delB.textContent = `Delete #${selMacroId}`;
    delB.style.cssText = 'background:#991b1b;font-size:12px;padding:4px 8px;margin-left:auto';
    delB.onclick = () => { delete macros[selMacroId]; selMacroId = Object.keys(macros).map(Number)[0]; pushAllMacros(); renderMacroStudio(); renderLayerStudio(); };
    bar.appendChild(delB);
  }
  box.appendChild(bar);
  
  // Top Controls: Literal Unicode Checkbox + Quick AHK Tag Inserters
  const ctrlRow = document.createElement('div');
  ctrlRow.style.cssText = 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;font-size:12px';
  
  const litLbl = document.createElement('label');
  litLbl.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:600;color:#e2e8f0';
  const litChk = document.createElement('input');
  litChk.type = 'checkbox';
  litChk.checked = macros[selMacroId].literal;
  litLbl.append(litChk, 'Literal Unicode Text (disable {Tag} parsing)');
  
  const tagBar = document.createElement('div');
  tagBar.style.cssText = 'display:flex;gap:4px';
  [['+ Wait', '{Wait 100}'], ['+ Enter', '{Enter}'], ['+ Ctrl+C', '{Ctrl+C}'], ['+ Click', '{Click}']].forEach(([lbl, snip]) => {
    const tb = document.createElement('button');
    tb.type = 'button'; tb.textContent = lbl;
    tb.style.cssText = 'font-size:11px;padding:3px 7px;background:#334155';
    tb.disabled = litChk.checked;
    tb.onclick = () => {
      ta.value += snip;
      macros[selMacroId].script = ta.value;
      updateMeter();
    };
    tagBar.appendChild(tb);
  });
  ctrlRow.append(litLbl, tagBar);
  box.appendChild(ctrlRow);
  
  const ta = document.createElement('textarea');
  ta.rows = 4;
  ta.value = macros[selMacroId].script;
  ta.placeholder = litChk.checked
  ? 'Type or paste any ASCII / Unicode text or article verbatim...'
  : 'Type text or inline tags: Hello{Tab}World{Enter}{Wait 200}{Ctrl+S}';
  ta.style.cssText = 'width:100%;box-sizing:border-box;background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:6px;padding:8px;font-family:monospace;font-size:12px;resize:vertical';
  
  const updateMeter = () => {
    const { used: u } = packAllMacros();
    const r = 3072 - u;
    if ($('macroHeapBadge')) {
      $('macroHeapBadge').textContent = `${u} / 3,072 B (${r} B left)`;
      $('macroHeapBadge').style.color = r < 128 ? '#f87171' : '#38bdf8';
    }
  };
  
  litChk.onchange = () => {
    macros[selMacroId].literal = litChk.checked;
    renderMacroStudio();
  };
  ta.oninput = () => {
    macros[selMacroId].script = ta.value;
    updateMeter();
  };
  box.appendChild(ta);
  
  const applyBtn = document.createElement('button');
  applyBtn.textContent = 'Apply Macros to Device';
  applyBtn.style.cssText = 'background:#16a34a;margin-top:8px';
  applyBtn.onclick = async () => {
    const { used: u } = packAllMacros();
    if (u > 3072) { alert('Macro heap exceeds 3,072 bytes! Shorten text before applying.'); return; }
    await pushAllMacros();
    renderLayerStudio();
  };
  box.appendChild(applyBtn);
}
*/

// ==========================================
// Card 1, Card 2 & Card 3 Controls
// ==========================================
const bDiv = $('bootControls'), g1 = mkGrid(bDiv, 2);
mkSel(g1, 'cpiSel', 'Sensor CPI', [[0,'400'],[1,'800'],[2,'1200'],[3,'1600'],[4,'2400']], false, v => { cfg.cpi = v; tx(OP.CPI, [v]); });
mkSel(g1, 'pollSel', 'Polling Rate', [[0,'125 Hz'],[1,'1000 Hz']], true, v => { cfg.poll = v; tx(OP.POLL, [v]); });
mkSel(g1, 'protoSel', 'Multi-Axis', [[0,'Standard'],[1,'SpaceMouse']], true, v => { cfg.proto = v; tx(OP.BOOT, [cfg.proto, cfg.res]); });
mkSel(g1, 'resSel', 'Scroll Mode', [[1,'Hi-Resolution (120x)'],[0,'Legacy (1x)']], true, v => { cfg.res = v; tx(OP.BOOT, [cfg.proto, cfg.res]); });
const bNote = document.createElement('div'); bNote.id = 'bootRebootNote';
bNote.style.cssText = 'display:none;font-size:12px;color:#f87171;margin-top:4px';
bNote.innerHTML = '! Staged — click Save & Reboot to apply.';
bDiv.appendChild(bNote);
const mkSubHdr = txt => {
  const h = document.createElement('div');
  h.style.cssText = 'font-size:16px;font-weight:600;color:#94a3b8;margin:4px 0 6px 0';
  h.textContent = txt; tDiv.appendChild(h);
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
const dofBox = document.createElement('div'); dofBox.id = 'dofMatrix'; tDiv.appendChild(dofBox);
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
    sub.style.cssText = 'font-size:12px;font-weight:600;color:#cbd5e1'; sub.textContent = title;
    const grpCtrl = document.createElement('div');
    grpCtrl.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;color:#94a3b8';
    const mkRoundBtn = (txt, delta) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = txt;
      b.style.cssText = 'width:20px;height:20px;border-radius:50%;padding:0;line-height:18px;text-align:center;font-size:13px;font-weight:700;background:#334155;color:#f8fafc;border:1px solid #475569;cursor:pointer';
      b.onclick = () => {
        indices.forEach(idx => { cfg.dofSens[idx] = Math.min(40, Math.max(1, cfg.dofSens[idx] + delta)); });
        txDof(); refreshSave(); renderDofMatrix();
      };
      return b;
    };
    const gLbl = document.createElement('span'); gLbl.textContent = 'Scale All Axis';
    grpCtrl.append(mkRoundBtn('-', -1), gLbl, mkRoundBtn('+', 1));
    hdrRow.append(sub, grpCtrl); box.appendChild(hdrRow);
    const g = mkGrid(box, 3);
    indices.forEach((idx, pos) => {
      const cell = document.createElement('div');
      cell.style.cssText = 'background:#0f172a;border:1px solid #334155;border-radius:6px;padding:8px;min-width:0;box-sizing:border-box';
      const top = document.createElement('div');
      top.style.cssText = 'display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-bottom:4px';
      const lbl = document.createElement('b'); lbl.textContent = names[pos];
      const invLbl = document.createElement('label'); invLbl.style.cssText = 'display:flex;align-items:center;gap:3px;cursor:pointer;font-size:11px';
      const invChk = document.createElement('input'); invChk.type = 'checkbox'; invChk.checked = (cfg.dofSrc[idx] & 0x80) !== 0;
      invLbl.append(invChk, 'Inv'); top.append(lbl, invLbl);
      const srcSel = document.createElement('select'); srcSel.style.cssText = 'width:100%;margin-bottom:6px;font-size:12px';
      DOF_BALL_SRCS.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; srcSel.appendChild(o); });
      srcSel.value = cfg.dofSrc[idx] & 0x07;
      const sLbl = document.createElement('div'); sLbl.style.cssText = 'font-size:11px;color:#94a3b8;display:flex;justify-content:space-between';
      const vSp = document.createElement('span'); vSp.textContent = cfg.dofSens[idx]; sLbl.append('Gain (1-40): ', vSp);
      const rng = document.createElement('input'); rng.type = 'range'; rng.min = 1; rng.max = 40; rng.value = cfg.dofSens[idx];
      rng.style.cssText = 'width:100%;box-sizing:border-box;margin:2px 0 0 0;display:block';
      const commit = () => {
        cfg.dofSrc[idx] = (+srcSel.value & 0x07) | (invChk.checked ? 0x80 : 0);
        cfg.dofSens[idx] = +rng.value; vSp.textContent = rng.value; txDof(); refreshSave();
      };
      srcSel.onchange = commit; invChk.onchange = commit; rng.oninput = commit;
      cell.append(top, srcSel, sLbl, rng); g.appendChild(cell);
    });
  };
  buildTriplet('Rotation (Orbit)', [3, 4, 5], ['Rx (Pitch)', 'Ry (Roll)', 'Rz (Yaw)']);
  buildTriplet('Translation (Hold Pan)', [0, 1, 2], ['Tx (Pan X)', 'Ty (Pan Y)', 'Tz (Zoom Z)']);
  const rHdr = document.createElement('div'); rHdr.style.cssText = 'font-size:12px;font-weight:600;color:#cbd5e1;margin:6px 0 4px 0';
  rHdr.textContent = 'Scroll Ring 6DOF Channel'; box.appendChild(rHdr);
  const rRow = document.createElement('div');
  rRow.style.cssText = 'display:grid;grid-template-columns:1.4fr 0.6fr 1.6fr;gap:10px;align-items:center;background:#0f172a;border:1px solid #334155;border-radius:6px;padding:8px;font-size:12px;box-sizing:border-box;width:100%';
  const rSel = document.createElement('select'); rSel.style.width = '100%';
  RING_TARGETS.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; rSel.appendChild(o); });
  rSel.value = cfg.ringTgt & 0x07;
  const rInvLbl = document.createElement('label'); rInvLbl.style.cssText = 'display:flex;align-items:center;gap:4px;cursor:pointer';
  const rInvChk = document.createElement('input'); rInvChk.type = 'checkbox'; rInvChk.checked = (cfg.ringTgt & 0x80) !== 0;
  rInvLbl.append(rInvChk, 'Inv');
  const rRngWrap = document.createElement('div'); rRngWrap.style.minWidth = '0';
  const rLbl = document.createElement('div'); rLbl.style.cssText = 'font-size:11px;color:#94a3b8;display:flex;justify-content:space-between';
  const rvSp = document.createElement('span'); rvSp.textContent = cfg.ringSens; rLbl.append('Intensity (1-40): ', rvSp);
  const rRng = document.createElement('input'); rRng.type = 'range'; rRng.min = 1; rRng.max = 40; rRng.value = cfg.ringSens;
  rRng.style.cssText = 'width:100%;box-sizing:border-box;margin:2px 0 0 0;display:block';
  rRngWrap.append(rLbl, rRng);
  const commitRing = () => {
    cfg.ringTgt = (+rSel.value & 0x07) | (rInvChk.checked ? 0x80 : 0);
    cfg.ringSens = +rRng.value; rvSp.textContent = rRng.value; txDof(); refreshSave();
  };
  rSel.onchange = commitRing; rInvChk.onchange = commitRing; rRng.oninput = commitRing;
  rRow.append(rSel, rInvLbl, rRngWrap); box.appendChild(rRow);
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
  if (bench) {
    timer = setInterval(() => tx(OP.TELEM), 250);
  } else {
    $('telemetryBox').textContent = 'Awaiting Tuning Bench...';
  }
  $('benchBtn').blur(); stepTarget = 'both';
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
  if (!bench || ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
  if (e.key === 'Escape') { e.preventDefault(); buf = ''; stepTarget = 'both'; setBench(false); return; }
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); buf = ''; slp = !slp; tx(OP.SLP, [slp ? 1 : 0]); return; }
  if (/^[0-9]$/.test(k)) { if (buf.length < 2) buf += k; return; }
  if (k === 'a' || k === 'b' || k === '.' || k === '?') {
    const tgt = (k === '.' || k === '?') ? 'both' : k;
    if (buf.length > 0) {
      const val = Math.min(25, Math.max(1, parseInt(buf, 10))); buf = '';
      if (tgt === 'a' || tgt === 'both') cfg.la = val;
      if (tgt === 'b' || tgt === 'both') cfg.lb = val;
      tx(OP.LED, [cfg.la, cfg.lb]); syncUi(); refreshSave();
    } else stepTarget = tgt;
    return;
  }
  if (k === '+' || k === '=' || k === '-' || k === '_') {
    buf = ''; const d = (k === '+' || k === '=') ? 1 : -1;
    if (stepTarget === 'a' || stepTarget === 'both') cfg.la = Math.min(25, Math.max(1, cfg.la + d));
    if (stepTarget === 'b' || stepTarget === 'both') cfg.lb = Math.min(25, Math.max(1, cfg.lb + d));
    tx(OP.LED, [cfg.la, cfg.lb]); syncUi(); refreshSave();
  }
});
syncUi(); setOnline(false); autoConnectSaved();
$('telemetryBox').style.cssText = 'white-space:pre-line;background:#0f172a;border:1px solid #334155;border-radius:6px;padding:10px 12px;margin-bottom:12px;font-family:monospace;font-size:13px;line-height:1.5;color:#38bdf8';
refreshSave();
