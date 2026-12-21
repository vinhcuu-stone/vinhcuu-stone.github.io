/* Auth, single-port Firestore sync, lock/audit history, feedback, backup/restore, and usage counter. */
(() => {
  'use strict';

  const USERNAME_DOMAIN = 'vinhcuu.app';
  const ACCOUNTS = ['admin', 'user1', 'user2', 'user3'];
  const USAGE_KEY = 'vc-usage-v1';
  const PORT_BODY_KEYS = [
    'id', 'name', 'code', 'folder', 'incoterm', 'containerType', 'fees',
    'overrides', 'itemIds', 'roundMode', 'sellRate', 'buyRate', 'invoicePct',
    'invoiceFeePct', 'marketGroup', 'note', 'clientId', 'updatedAt', 'orderIdx',
    'isDeleted', 'deletedAt', 'payloadKg', 'densityKg', 'extraItems', 'quoteSpecs',
    'locked', 'vcRev', 'vcLast', 'vcHistory', 'vcCheckpointSlot', 'vcCheckpointId'
  ];
  const LISTING_KEYS = ['id', 'name', 'code', 'marketGroup', 'folder', 'incoterm', 'deletedAt', 'orderIdx'];

  const $ = id => document.getElementById(id);
  const copy = v => JSON.parse(JSON.stringify(v));
  const opId = () => 'op_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const todayKey = () => new Date().toISOString().slice(0, 10);

  let auth = null;
  let db = null;
  let sessionUser = null; // { uid, username, role, email }
  let portIndex = null;   // { entries, folders, version }
  const portCache = new Map(); // id -> cloud port snapshot
  const dirtyPorts = new Set();
  const pendingSaves = new Map();
  const saveTimers = new Map();
  const busyPorts = new Set();
  const usage = { sessionReads: 0, sessionWrites: 0, day: todayKey(), dayReads: 0, dayWrites: 0 };
  let mounted = false;
  let stopPresence = null;

  function loadUsage() {
    try {
      const saved = JSON.parse(localStorage.getItem(USAGE_KEY) || '{}');
      if (saved.day === todayKey()) {
        usage.dayReads = Number(saved.dayReads) || 0;
        usage.dayWrites = Number(saved.dayWrites) || 0;
      }
    } catch { /* ignore */ }
  }

  function trackUsage(reads = 0, writes = 0) {
    if (usage.day !== todayKey()) {
      usage.day = todayKey();
      usage.dayReads = 0;
      usage.dayWrites = 0;
    }
    usage.sessionReads += reads;
    usage.sessionWrites += writes;
    usage.dayReads += reads;
    usage.dayWrites += writes;
    try {
      localStorage.setItem(USAGE_KEY, JSON.stringify({
        day: usage.day, dayReads: usage.dayReads, dayWrites: usage.dayWrites
      }));
    } catch { /* ignore */ }
    renderBar();
  }

  function toEmail(usernameOrEmail) {
    const raw = String(usernameOrEmail || '').trim().toLowerCase();
    if (!raw) return '';
    return raw.includes('@') ? raw : `${raw}@${USERNAME_DOMAIN}`;
  }

  function listingOf(p) {
    return {
      id: p.id,
      name: p.name || '',
      code: p.code || '',
      marketGroup: p.marketGroup || '',
      folder: p.folder || '',
      incoterm: p.incoterm || '',
      deletedAt: p.deletedAt ?? null,
      orderIdx: Number.isFinite(p.orderIdx) ? p.orderIdx : 0
    };
  }

  function sameListing(a, b) {
    const la = listingOf(a), lb = listingOf(b);
    return LISTING_KEYS.every(k => la[k] === lb[k]);
  }

  function buildPortPayload(port, extra = {}) {
    const raw = { ...port, ...extra };
    const out = {};
    for (const k of PORT_BODY_KEYS) {
      if (raw[k] !== undefined) out[k] = copy(raw[k]);
    }
    out.isDeleted = !!out.isDeleted;
    out.deletedAt = out.isDeleted ? (out.deletedAt || Date.now()) : null;
    out.locked = !!out.locked;
    out.fees = Array.isArray(out.fees) ? out.fees : [];
    out.itemIds = Array.isArray(out.itemIds) ? out.itemIds : [];
    out.overrides = out.overrides && typeof out.overrides === 'object' ? out.overrides : {};
    out.extraItems = out.extraItems && typeof out.extraItems === 'object' ? out.extraItems : {};
    out.quoteSpecs = out.quoteSpecs && typeof out.quoteSpecs === 'object' ? out.quoteSpecs : {};
    if (!(Number(out.payloadKg) > 0)) delete out.payloadKg;
    if (!(Number(out.densityKg) > 0)) delete out.densityKg;
    out.updatedAt = Date.now();
    out.clientId = globalThis.CLOUD_CLIENT_ID || 'web';
    return out;
  }

  function buildAudit(prev, action, summary) {
    const prevHist = Array.isArray(prev?.vcHistory) ? prev.vcHistory : [];
    const nextHist = prev?.vcLast ? [...prevHist, prev.vcLast].slice(-30) : [];
    const rev = Number.isInteger(prev?.vcRev) ? prev.vcRev + 1 : 1;
    return {
      vcRev: rev,
      vcHistory: nextHist,
      vcLast: {
        uid: sessionUser.uid,
        username: sessionUser.username,
        at: firebase.firestore.FieldValue.serverTimestamp(),
        action,
        summary: JSON.stringify(summary).slice(0, 31000),
        opId: opId()
      }
    };
  }

  async function ensureInit() {
    if (auth && db) return;
    if (!firebase.apps || !firebase.apps.length) {
      firebase.initializeApp(typeof FIREBASE_CONFIG === 'undefined' ? globalThis.FIREBASE_CONFIG : FIREBASE_CONFIG);
    }
    auth = firebase.auth();
    db = firebase.firestore();
    if (globalThis.VC_EMULATOR_HOST) {
      const [host, port] = String(globalThis.VC_EMULATOR_HOST).split(':');
      if (host && port) db.useEmulator(host, Number(port));
    }
    if (globalThis.VC_AUTH_EMULATOR_URL) {
      auth.useEmulator(globalThis.VC_AUTH_EMULATOR_URL);
    }
  }

  async function signIn(usernameOrEmail, password) {
    await ensureInit();
    const email = toEmail(usernameOrEmail);
    const cred = await auth.signInWithEmailAndPassword(email, password);
    const token = await cred.user.getIdTokenResult(true);
    const vcName = token.claims.vcName;
    const vcRole = token.claims.vcRole;
    if (!ACCOUNTS.includes(vcName) || vcRole !== (vcName === 'admin' ? 'admin' : 'editor')) {
      await auth.signOut();
      throw new Error('Tài khoản chưa được cấp quyền truy cập bảng giá Vinh Cuu.');
    }
    sessionUser = { uid: cred.user.uid, username: vcName, role: vcRole, email: cred.user.email };
    const summary = document.getElementById('vcOnline');
    if (summary && globalThis.VC_PRESENCE_URL && firebase.database) {
      if (stopPresence) await stopPresence().catch(() => {});
      stopPresence = VCCollaboration.presence(firebase.app().database(globalThis.VC_PRESENCE_URL),sessionUser,users=>{
        summary.textContent=users ? users.length+' người online' : 'Chưa kết nối danh sách online';
        for(const user of users||[]){
          const chip=document.createElement('span');
          chip.className='vc-pill';
          chip.style.cssText='background:'+user.color+';color:white;margin-left:6px';
          chip.textContent=user.name;
          summary.append(chip);
        }
      });
    }
    return sessionUser;
  }

  async function signOut() {
    if (stopPresence) await stopPresence().catch(() => {});
    stopPresence = null;
    if (dirtyPorts.size) throw new Error('Còn thay đổi chưa đồng bộ. Hãy chờ lưu trước khi đăng xuất.');
    if (auth) await auth.signOut();
    sessionUser = null;
    portIndex = null;
    portCache.clear();
    dirtyPorts.clear();
    renderBar();
    showLogin(true);
  }

  async function loadInitialFromCloud() {
    if (!db || !sessionUser) return null;
    const [catSnap, specSnap, idxSnap] = await Promise.all([
      db.collection('vinhcuu_meta').doc('catalog').get(),
      db.collection('vinhcuu_meta').doc('quoteSpecs').get(),
      db.collection('vinhcuu_meta').doc('portIndex').get()
    ]);
    trackUsage(3, 0);
    const catalog = catSnap.exists ? catSnap.data() : null;
    const quoteSpecs = specSnap.exists ? specSnap.data() : null;
    portIndex = idxSnap.exists ? idxSnap.data() : { entries: {}, folders: [], version: 0 };
    return { catalog, quoteSpecs, portIndex };
  }

  async function loadPort(portId, force = false) {
    if (!db || !sessionUser || !portId) return null;
    if (!force && portCache.has(portId)) return copy(portCache.get(portId));
    const snap = await db.collection('vinhcuu_ports').doc(portId).get();
    trackUsage(1, 0);
    if (!snap.exists) return null;
    const data = snap.data();
    portCache.set(portId, data);
    return data;
  }

  async function savePort(port, action = 'edit', summary = {}) {
    if (!db || !sessionUser) throw new Error('Chưa đăng nhập.');
    const cached = portCache.get(port.id) || null;
    if (cached?.locked && action !== 'unlock') {
      throw new Error('Cảng đang bị khóa. Hãy mở khóa trước khi lưu.');
    }
    const audit = buildAudit(cached, action, summary);
    const payload = {...buildPortPayload(port), ...audit};
    if (action==='restore' && sessionUser.role!=='admin') throw new Error('Chỉ quản trị viên được khôi phục.');

    const batch = db.batch();
    const portRef = db.collection('vinhcuu_ports').doc(port.id);
    const needIdx = !cached || !sameListing(cached, payload) || action === 'create' || action === 'clone';
    const now=Date.now();
    const slot=Math.floor(now/300000);
    const checkpoint=!!cached && slot>(cached.vcCheckpointSlot ?? -1);
    if(cached){
      delete payload.vcCheckpointSlot;
      delete payload.vcCheckpointId;
      if(cached.vcCheckpointSlot!==undefined)payload.vcCheckpointSlot=cached.vcCheckpointSlot;
      if(cached.vcCheckpointId!==undefined)payload.vcCheckpointId=cached.vcCheckpointId;
    }
    if(!cached){delete payload.vcCheckpointSlot;delete payload.vcCheckpointId;}
    if(checkpoint){
      payload.vcCheckpointSlot=slot;
      payload.vcCheckpointId=String(slot%7);
      batch.set(portRef.collection('privateVersions').doc(payload.vcCheckpointId),{
        at:firebase.firestore.FieldValue.serverTimestamp(),slot,snapshot:cached
      });
    }
    if (!cached) {
      payload.vcRev = 1;
      payload.vcHistory = [];
      payload.vcLast.action = ['create', 'clone', 'merge'].includes(action) ? action : 'create';
      batch.set(portRef, payload);
    } else {
      batch.set(portRef, payload);
    }
    let writes = 1 + Number(checkpoint);
    if (needIdx && portIndex) {
      const nextEntries = { ...(portIndex.entries || {}), [port.id]: listingOf(payload) };
      const idxRef = db.collection('vinhcuu_meta').doc('portIndex');
      const nextVer = (portIndex.version || 0) + 1;
      batch.update(idxRef, {
        entries: nextEntries,
        folders: portIndex.folders || [],
        version: nextVer,
        changedId: port.id,
        actor: sessionUser.uid,
        savedAt: firebase.firestore.FieldValue.serverTimestamp()
      });

      writes += 1;
    }
    await batch.commit();
    if (needIdx && portIndex) {
      portIndex.entries = {...portIndex.entries, [port.id]:listingOf(payload)};
      portIndex.version++;
    }
    trackUsage(0, writes);
    const fresh = await loadPort(port.id, true);
    dirtyPorts.delete(port.id);
    renderBar();
    return fresh;
  }

  async function toggleLock(portId, reason = '') {
    if (!db || !sessionUser) throw new Error('Chưa đăng nhập.');
    const current = await loadPort(portId, true);
    if (!current) throw new Error('Không tìm thấy cảng trên Cloud.');
    const nextLocked = !current.locked;
    const action = nextLocked ? 'lock' : 'unlock';
    const audit = buildAudit(current, action, { reason: reason || (nextLocked ? 'Chốt cảng' : 'Mở khóa sửa') });
    await db.collection('vinhcuu_ports').doc(portId).update({
      locked: nextLocked,
      updatedAt: Date.now(),
      clientId: globalThis.CLOUD_CLIENT_ID || 'web',
      ...audit
    });
    trackUsage(0, 1);
    const fresh = await loadPort(portId, true);
    renderBar();
    return fresh;
  }

  async function submitFeedback(port, item, text) {
    if (!db || !sessionUser) throw new Error('Chưa đăng nhập.');
    const msg = String(text || '').trim();
    if (!msg) throw new Error('Vui lòng nhập nội dung góp ý.');
    const id = 'fb_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    await db.collection('vinhcuu_feedback').doc(id).set({
      uid: sessionUser.uid,
      username: sessionUser.username,
      portId: port?.id || '',
      portName: port?.name || '',
      itemId: item?.id || '',
      itemName: item?.name || '',
      text: msg.slice(0, 4000),
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      done: false
    });
    trackUsage(0, 1);
    return id;
  }

  async function listFeedback() {
    if (!db || sessionUser?.role !== 'admin') throw new Error('Chỉ quản trị viên mới xem được góp ý.');
    const snap = await db.collection('vinhcuu_feedback').orderBy('createdAt', 'desc').limit(50).get();
    trackUsage(snap.size || 1, 0);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }

  async function markFeedbackDone(id, done) {
    if (!db || sessionUser?.role !== 'admin') throw new Error('Chỉ quản trị viên mới cập nhật được góp ý.');
    await db.collection('vinhcuu_feedback').doc(id).update({ done: !!done });
    trackUsage(0, 1);
  }

  function diffPort(current, backup) {
    const diffs = [];
    for (const k of ['name', 'code', 'incoterm', 'folder', 'payloadKg', 'densityKg', 'sellRate', 'buyRate', 'invoicePct']) {
      if ((current?.[k] ?? '') !== (backup?.[k] ?? '')) {
        diffs.push(`${k}: ${current?.[k] ?? '—'} → ${backup?.[k] ?? '—'}`);
      }
    }
    const curIds = new Set(current?.itemIds || []);
    const bakIds = new Set(backup?.itemIds || []);
    const added = [...bakIds].filter(id => !curIds.has(id)).length;
    const removed = [...curIds].filter(id => !bakIds.has(id)).length;
    if (added || removed) diffs.push(`Mã hàng: +${added} / -${removed}`);
    const curOv = JSON.stringify(current?.overrides || {});
    const bakOv = JSON.stringify(backup?.overrides || {});
    if (curOv !== bakOv) diffs.push('Thay đổi giá/quy cách ghi đè (overrides)');
    return diffs;
  }

  function markDirty(portId) {
    const port=globalThis.getActivePort?.();
    if(!portId || port?.id!==portId || !sessionUser || portId==='vc-waiting')return;
    if(portIndex?.entries?.[portId] && !portCache.has(portId)){globalThis.showToast?.('Chờ cảng tải xong trước khi lưu.');return;}
    dirtyPorts.add(portId);
    const draft=copy(port);
    if(typeof state!=='undefined'){
      const known=portCache.get(portId)?.itemIds || [];
      const additions=(draft.itemIds||[]).filter(id=>!known.includes(id));
      draft.extraItems={...draft.extraItems};
      for(const id of additions){
        const item=state.items.find(entry=>entry.id===id);
        if(item)draft.extraItems[id]=copy(item);
      }
      if(typeof loadQuoteItemSpecs==='function'){
        draft.quoteSpecs=Object.fromEntries(Object.entries(loadQuoteItemSpecs()).filter(([key])=>key.startsWith(portId+'::')).map(([key,value])=>[key.slice(portId.length+2),value]));
      }
    }
    pendingSaves.set(portId,draft);
    scheduleSave(portId);
    renderBar();
  }

  function scheduleSave(id) {
    clearTimeout(saveTimers.get(id));
    saveTimers.set(id,setTimeout(async()=>{
      saveTimers.delete(id);
      if (busyPorts.has(id)) {scheduleSave(id);return;}
      const draft=pendingSaves.get(id);
      if(!draft)return;
      busyPorts.add(id);
      try{
        await savePort(draft,'edit',{portName:draft.name});
        if(pendingSaves.get(id)===draft)pendingSaves.delete(id);
      }catch(error){
        dirtyPorts.add(id);
        globalThis.showToast?.('Lưu Cloud chưa thành công. Giữ bản trên máy. '+error.message);
      }finally{
        busyPorts.delete(id);
        if(pendingSaves.has(id))dirtyPorts.add(id);
        renderBar();
      }
    },2000));
  }

  function mountUI() {
    if (mounted) return;
    mounted = true;
    loadUsage();

    const style = document.createElement('style');
    style.textContent = `
      #vcSecBar button[hidden] {display:none!important;}
      #vcLoginOverlay { position:fixed; inset:0; z-index:9999; background:rgba(15,23,42,.88); display:flex; align-items:center; justify-content:center; padding:16px; }
      #vcLoginOverlay[hidden] { display:none; }
      .vc-login-card { width:min(380px,100%); background:var(--surface,#fff); color:var(--text,#0f172a); border-radius:14px; padding:22px; box-shadow:0 20px 50px rgba(0,0,0,.35); border:1px solid var(--border,#cbd5e1); }
      .vc-login-card h2 { margin:0 0 6px; font-size:18px; }
      .vc-login-card label { display:block; font-size:12px; font-weight:600; margin:10px 0 4px; }
      .vc-login-card input { width:100%; padding:9px 11px; border-radius:8px; border:1px solid var(--border-strong,#94a3b8); background:var(--surface,#fff); color:var(--text,#0f172a); box-sizing:border-box; }
      .vc-login-err { color:#dc2626; font-size:12px; min-height:18px; margin-top:8px; }
      #vcSecBar { display:flex; flex-wrap:wrap; align-items:center; gap:6px; padding:6px 12px; background:var(--surface-hover,#f8fafc); border-bottom:1px solid var(--border,#e2e8f0); font-size:12px; }
      .vc-pill { padding:3px 8px; border-radius:999px; font-weight:600; background:var(--primary-soft,#e0e7ff); color:var(--primary,#3730a3); }
      .vc-pill.warn { background:#fef3c7; color:#92400e; }
      .vc-pill.locked { background:#fee2e2; color:#991b1b; }
      #vcSecModal { width:min(680px,calc(100vw - 24px)); border-radius:12px; border:1px solid var(--border,#cbd5e1); padding:16px; background:var(--surface,#fff); color:var(--text,#0f172a); }
    `;
    document.head.appendChild(style);

    const overlay = document.createElement('div');
    overlay.id = 'vcLoginOverlay';
    overlay.innerHTML = `
      <form class="vc-login-card" id="vcLoginForm">
        <h2>Đăng nhập Bảng giá Vinh Cuu</h2>
        <div style="font-size:12px;color:var(--text-muted,#64748b);">Nhập tên tài khoản (admin, user1, user2, user3) và mật khẩu.</div>
        <label for="vcLoginUser">Tên tài khoản</label>
        <input id="vcLoginUser" autocomplete="username" required placeholder="admin / user1 / user2 / user3">
        <label for="vcLoginPass">Mật khẩu</label>
        <input id="vcLoginPass" type="password" autocomplete="current-password" required>
        <div class="vc-login-err" id="vcLoginErr"></div>
        <button type="submit" class="btn btn-primary" style="width:100%;margin-top:8px;">Đăng nhập</button>
      </form>`;
    document.body.appendChild(overlay);

    const bar = document.createElement('div');
    bar.id = 'vcSecBar';
    bar.hidden = true;
    bar.innerHTML = `
      <span class="vc-pill" id="vcUserBadge">—</span>
      <span class="vc-pill" id="vcLockBadge">Đang mở</span>
      <span class="vc-pill warn" id="vcDirtyBadge" hidden>Chưa lưu lên Cloud</span>
      <span class="vc-pill" id="vcUsageBadge" title="Ước tính lượt đọc/ghi Firestore">R: 0 | W: 0</span>

      <button type="button" class="btn btn-sm" id="vcBtnLock">Chốt khóa cảng</button>
      <button type="button" class="btn btn-sm" id="vcBtnHistory">Lịch sử</button>
      <span id="vcOnline" aria-live="polite">Danh sách online chưa kết nối</span>
<button type="button" class="btn btn-sm" id="vcBtnRestorePort" hidden>Phiên bản 30 phút</button>
      <button type="button" class="btn btn-sm" id="vcBtnFeedback">Góp ý</button>
      <button type="button" class="btn btn-sm" id="vcBtnChangePass" hidden>Đổi mật khẩu</button>
      <button type="button" class="btn btn-sm" id="vcBtnAdmin" hidden>Quản trị</button>
      <button type="button" class="btn btn-sm" id="vcBtnSignOut" style="margin-left:auto;">Đăng xuất</button>`;
    document.body.prepend(bar);

    const modal = document.createElement('dialog');
    modal.id = 'vcSecModal';
    modal.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
      <strong id="vcSecModalTitle">Chi tiết</strong>
      <button type="button" class="btn btn-sm" id="vcSecModalClose">Đóng</button>
    </div><div id="vcSecModalBody"></div>`;
    document.body.appendChild(modal);
    $('vcSecModalClose').onclick = () => modal.close();
    bindEvents();
  }

  function openModal(title, html) {
    $('vcSecModalTitle').textContent = title;
    $('vcSecModalBody').innerHTML = html;
    $('vcSecModal').showModal();
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function bindEvents() {
    $('vcLoginForm').addEventListener('submit', async e => {
      e.preventDefault();
      const errEl = $('vcLoginErr');
      errEl.textContent = '';
      try {
        await signIn($('vcLoginUser').value, $('vcLoginPass').value);
        if (typeof api.onAuthenticated === 'function') await api.onAuthenticated(sessionUser);
        showLogin(false);
      } catch (err) {
        errEl.textContent = err?.message || 'Đăng nhập thất bại.';
      }
    });

    $('vcBtnSignOut').onclick = () => signOut();



    $('vcBtnLock').onclick = async () => {
      const port = globalThis.getActivePort?.();
      if (!port) return;
      const locked = api.isLocked(port.id);
      const reason = prompt(locked ? 'Lý do mở khóa cảng để sửa:' : 'Ghi chú chốt khóa cảng:', locked ? 'Mở khóa chỉnh sửa' : 'Chốt bảng giá');
      if (reason === null) return;
      try {
        const fresh = await toggleLock(port.id, reason);
        if (fresh) port.locked = fresh.locked;
        globalThis.renderAll?.();
        globalThis.showToast?.(fresh.locked ? 'Đã chốt khóa cảng.' : 'Đã mở khóa cảng.');
      } catch (err) {
        alert(err?.message || 'Lỗi khóa/mở khóa cảng.');
      }
    };

    $('vcBtnHistory').onclick = async () => {
      const port = globalThis.getActivePort?.();
      if (!port) return;
      const data = portCache.get(port.id) || await loadPort(port.id);
      const events = [...(data?.vcHistory || []), ...(data?.vcLast ? [data.vcLast] : [])].reverse();
      if (!events.length) return openModal(`Lịch sử cảng: ${port.name}`, '<p>Chưa có lịch sử trên Cloud.</p>');
      const rows = events.map(ev => {
        const t = ev.at?.toDate ? ev.at.toDate().toLocaleString('vi-VN') : (ev.at || '—');
        return `<tr><td>${esc(t)}</td><td><strong>${esc(ev.username)}</strong></td><td>${esc(ev.action)}</td><td style="font-size:11px;word-break:break-word;">${esc(ev.summary)}</td></tr>`;
      }).join('');
      openModal(`Lịch sử cảng: ${port.name}`, `<table class="mini-sheet" style="width:100%;"><thead><tr><th>Thời gian</th><th>Người thực hiện</th><th>Thao tác</th><th>Chi tiết</th></tr></thead><tbody>${rows}</tbody></table>`);
    };

    $('vcBtnFeedback').onclick = () => {
      const port = globalThis.getActivePort?.();
      openModal('Gửi góp ý', `
        <p style="font-size:12px;">Cảng đang xem: <strong>${esc(port?.name || '—')}</strong></p>
        <textarea id="vcFbText" rows="4" style="width:100%;padding:8px;" placeholder="Nhập nội dung góp ý hoặc báo lỗi..."></textarea>
        <button type="button" class="btn btn-primary" id="vcFbSend" style="margin-top:8px;">Gửi góp ý</button>
      `);
      $('vcFbSend').onclick = async () => {
        try {
          await submitFeedback(port, null, $('vcFbText').value);
          $('vcSecModal').close();
          globalThis.showToast?.('Đã gửi góp ý.');
        } catch (err) {
          alert(err?.message || 'Lỗi gửi góp ý.');
        }
      };
    };

    $('vcBtnChangePass').onclick = () => {
      if (sessionUser?.role !== 'admin') return;
      openModal('Quản lý mật khẩu', `
        <label for="vcPwAccount">Tài khoản cần đổi</label>
        <select id="vcPwAccount"><option value="admin">Mật khẩu của tôi</option><option value="user1">user1</option><option value="user2">user2</option><option value="user3">user3</option></select>
        <label style="display:block;font-size:12px;margin:6px 0;">Mật khẩu hiện tại</label>
        <input id="vcOldPw" type="password" style="width:100%;padding:7px;">
        <label style="display:block;font-size:12px;margin:6px 0;">Mật khẩu mới (tối thiểu 6 ký tự)</label>
        <input id="vcNewPw" type="password" style="width:100%;padding:7px;">
        <button type="button" class="btn btn-primary" id="vcDoChangePw" style="margin-top:10px;">Cập nhật mật khẩu</button>
      `);
      $('vcDoChangePw').onclick = async () => {
        try {
          const user = auth.currentUser;
          const cred = firebase.auth.EmailAuthProvider.credential(user.email, $('vcOldPw').value);
          await user.reauthenticateWithCredential(cred);
          if (sessionUser?.role !== 'admin') return;
          const target = $('vcPwAccount').value;
          const password = $('vcNewPw').value;
          if(target==='admin')await user.updatePassword(password);
          else{
            const endpoint=globalThis.VC_PASSWORD_RESET_URL;
            if(!endpoint)throw new Error('Máy chủ quản lý mật khẩu người dùng chưa được kết nối.');
            const result=await fetch(endpoint,{
              method:'POST',redirect:'error',cache:'no-store',
              headers:{'Content-Type':'application/json',Authorization:'Bearer '+await user.getIdToken(true)},
              body:JSON.stringify({data:{username:target,password}})
            });
            const payload=await result.json();
            if(!result.ok||payload.result?.updated!==true)throw new Error(payload.error?.message||'Máy chủ chưa xác nhận thay đổi.');
          }
          $('vcSecModal').close();
          globalThis.showToast?.('Đã đổi mật khẩu.');
        } catch (err) {
          alert(err?.message || 'Không đổi được mật khẩu.');
        }
      };
    };

    $('vcBtnRestorePort').onclick = async () => {
      if(sessionUser?.role!=='admin')return;
      const id=globalThis.getActivePort?.()?.id;
      if(!id)return;
      try{
        const current=await loadPort(id,true);
        if(!current)return;
        const cutoff=new Date(Date.now()-30*60000);
        const versions=await db.collection('vinhcuu_ports').doc(id).collection('privateVersions')
          .where('at','>=',cutoff).orderBy('at','desc').limit(7).get({source:'server'});
        trackUsage(Math.max(1,versions.size),0);
        openModal('Phiên bản 30 phút · '+current.name,'<ul id="vcPrivateVersions"></ul>');
        const list=$('vcPrivateVersions');
        if(versions.empty)list.textContent='Chưa có bản sao của cảng trong 30 phút qua.';
        for(const version of versions.docs){
          const entry=version.data();
          const row=document.createElement('li');
          const summary=document.createElement('p');
          const diff=diffPort(current,entry.snapshot);
          summary.textContent=entry.at.toDate().toLocaleString('vi-VN')+' · '+(diff.join(' · ')||'Xem lại bản lưu');
          const button=document.createElement('button');
          button.type='button';
          button.textContent='Khôi phục phiên bản';
          button.onclick=async()=>{
            if(sessionUser?.role!=='admin'||dirtyPorts.has(id))return;
            if(Date.now()-entry.at.toMillis()>=30*60000){alert('Phiên bản đã hết hạn.');return;}
            if(!confirm('Khôi phục cảng '+current.name+' về phiên bản đã chọn?'))return;
            button.disabled=true;
            try{
              const latest=await loadPort(id,true);
              if(!latest||(latest.vcRev||0)!==(current.vcRev||0))throw new Error('Cảng vừa được cập nhật. Hãy mở lại lịch sử.');
              const saved=await savePort({...entry.snapshot,id,locked:false,isDeleted:false,deletedAt:null},'restore',{versionId:version.id});
              const active=globalThis.getActivePort?.();
              if(active?.id===id){
                for(const key of Object.keys(active))delete active[key];
                Object.assign(active,saved);
                globalThis.renderAll?.();
              }
              $('vcSecModal').close();
              globalThis.showToast?.('Đã khôi phục phiên bản.');
            }catch(error){alert(error.message);}
            finally{button.disabled=false;}
          };
          row.append(summary,button);
          list.append(row);
        }
      }catch(error){alert(error.message);}
    };

    $('vcBtnAdmin').onclick = async () => {
      if (sessionUser?.role !== 'admin') return;
      let fbHtml = '<p>Đang tải góp ý...</p>';
      try {
        const items = await listFeedback();
        fbHtml = items.length ? items.map(f => `
          <div style="border:1px solid var(--border,#cbd5e1);padding:8px;border-radius:8px;margin-bottom:6px;">
            <div><strong>${esc(f.username)}</strong> · ${esc(f.portName || 'Chung')} · <em>${f.done ? 'Đã xử lý' : 'Mới'}</em></div>
            <div style="margin:4px 0;">${esc(f.text)}</div>
            <button type="button" class="btn btn-sm vc-fb-toggle" data-id="${esc(f.id)}" data-done="${f.done ? '1' : '0'}">${f.done ? 'Mở lại' : 'Đánh dấu xong'}</button>
          </div>`).join('') : '<p>Chưa có góp ý nào.</p>';
      } catch (err) {
        fbHtml = `<p style="color:#dc2626;">${esc(err?.message || 'Lỗi tải góp ý')}</p>`;
      }
      openModal('Quản trị viên · Tài khoản & Góp ý', `
        <h4 style="margin:0 0 6px;">4 tài khoản hệ thống</h4>
        <div style="font-size:12px;margin-bottom:10px;">Tài khoản: <code>admin</code>, <code>user1</code>, <code>user2</code>, <code>user3</code>.<br>
        Đặt lại mật khẩu qua script cục bộ: <code>node admin-users.cjs reset &lt;username&gt; &lt;newPassword&gt;</code></div>
        <h4 style="margin:10px 0 6px;">Góp ý từ người dùng</h4>
        <div id="vcAdminFbList">${fbHtml}</div>
      `);
      document.querySelectorAll('.vc-fb-toggle').forEach(btn => {
        btn.onclick = async () => {
          const next = btn.dataset.done !== '1';
          await markFeedbackDone(btn.dataset.id, next);
          $('vcBtnAdmin').click();
        };
      });
    };
  }

  function showLogin(show) {
    mountUI();
    $('vcLoginOverlay').hidden = !show;
    $('vcSecBar').hidden = !!show;
  }

  function renderBar() {
    if (!mounted) return;
    if (!sessionUser) {
      $('vcSecBar').hidden = true;
      return;
    }
    $('vcSecBar').hidden = false;
    $('vcUserBadge').textContent = `${sessionUser.username} (${sessionUser.role === 'admin' ? 'Quản trị' : 'Biên tập'})`;
    $('vcBtnAdmin').hidden = sessionUser.role !== 'admin';
    $('vcBtnChangePass').hidden = sessionUser.role !== 'admin';
    $('vcBtnRestorePort').hidden = sessionUser.role !== 'admin';
    $('vcUsageBadge').textContent = `Phiên R:${usage.sessionReads} W:${usage.sessionWrites} · Ngày R:${usage.dayReads} W:${usage.dayWrites}`;
    const port = typeof globalThis.getActivePort === 'function' ? globalThis.getActivePort() : null;
    const cached = port ? portCache.get(port.id) : null;
    const locked = !!(cached?.locked ?? port?.locked);
    $('vcLockBadge').textContent = locked ? 'Đã chốt khóa' : 'Đang mở';
    $('vcLockBadge').className = 'vc-pill ' + (locked ? 'locked' : '');
    $('vcBtnLock').textContent = locked ? 'Mở khóa cảng' : 'Chốt khóa cảng';
    $('vcDirtyBadge').hidden = !port || !dirtyPorts.has(port.id);

  }

  const api = {
    ACCOUNTS,
    user: () => sessionUser,
    ensureInit,
    signIn,
    signOut,
    loadInitialFromCloud,
    loadPort,
    savePort,
    toggleLock,
    submitFeedback,
    listFeedback,
    markFeedbackDone,
    diffPort,
    markDirty,
    mountUI,
    showLogin,
    renderBar,
    getUsage: () => ({ ...usage }),
    getIdToken: () => sessionUser && auth.currentUser ? auth.currentUser.getIdToken() : Promise.resolve(null),
    getPortIndex: () => portIndex,
    isLocked: id => !!(portCache.get(id)?.locked)
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalThis.VCSecurity = api;
  }
})();
