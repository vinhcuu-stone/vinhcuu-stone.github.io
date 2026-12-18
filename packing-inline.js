/* Pricing and packing share centimetres, kilograms and one item per container.
   Calculations are pure. Only the explicit Save / Apply actions edit a port. */
(function (host) {
  'use strict';

  const DEFAULT_DENSITY = 26;
  const number = value => {
    const n = typeof value === 'number' ? value : Number(String(value ?? '').trim().replace(',', '.'));
    return Number.isFinite(n) ? n : 0;
  };
  const positive = value => number(value) > 0 ? number(value) : null;
  const density = port => positive(port?.densityKg) || DEFAULT_DENSITY;
  const limit = port => positive(port?.payloadKg);
  const unitOf = item => {
    const unit = String(item?.unit || 'm2').trim().toLowerCase();
    if (['m2', 'm²', 'sqm'].includes(unit)) return 'm2';
    if (['pcs', 'viên', 'vien', 'piece', 'pieces'].includes(unit)) return 'PCS';
    if (['crate', 'crates', 'thùng', 'thung'].includes(unit)) return 'crate';
    if (['plt', 'pallet', 'kiện', 'kien'].includes(unit)) return 'plt';
    return '';
  };
  const byCrate = u => u === 'plt' || u === 'crate';
  const packingOf = item => item?.ov?.packing ?? item?.packing ?? {};
  const whole = n => Number.isFinite(n) && n > 0
    ? Math.floor(n + Number.EPSILON * Math.max(1, n) * 8) : 0;
  const exceeds = (n, max) => n > max + Number.EPSILON * Math.max(1, max) * 16;
  const same = (a, b) => Math.abs(a - b) < 1e-8;
  const roundArea = n => Number(n.toFixed(9));
  const areaPerPiece = dims => dims
    ? (dims.shape === 'circle' ? Math.PI * (dims.L / 2) ** 2 : dims.L * dims.W) / 10000
    : null;

  function validDimensions(d) {
    if (!d || (d.shape && d.shape !== 'box' && d.shape !== 'circle')) return null;
    const L = positive(d.L), W = d.shape === 'circle' ? L : positive(d.W), T = positive(d.T);
    if (!L || !W || !T) return null;
    return { shape: d.shape || 'box', L, W, T };
  }

  // Explicit units take precedence. Legacy names use e.g. 10x20x5 or 300×600×T30.
  // A diameter alone is insufficient to safely infer thickness.
  function parseDimensions(text, defaultMm = false) {
    const name = String(text || '').toUpperCase().replace(/(\d),(\d)/g, '$1.$2');
    const disc = name.match(/(?:^|[^A-Z])(?:D|Ø|Φ|Ф|ĐK)\s*(\d+(?:\.\d+)?)\s*(MM|CM)?\s*(?:[X*×]\s*T?|T)\s*(\d+(?:\.\d+)?)\s*(MM|CM)?/);
    if (disc) {
      const u = disc[2] || disc[4];
      const div = u ? (u === 'MM' ? 10 : 1) : (defaultMm || +disc[1] >= 100 ? 10 : 1);
      const divT = disc[4] ? (disc[4] === 'MM' ? 10 : 1) : div;
      return validDimensions({ shape: 'circle', L: +disc[1] / div, T: +disc[3] / divT });
    }
    const box = name.match(/(\d+(?:\.\d+)?)\s*[X*×]\s*(\d+(?:\.\d+)?)\s*[X*×]\s*T?\s*(\d+(?:\.\d+)?)\s*(MM|CM)?/);
    if (!box) return null;
    const [a, b, c] = box.slice(1, 4).map(Number);
    const mm = box[4] ? box[4] === 'MM'
      : defaultMm || a >= 200 || b >= 200 || (a >= 100 && b >= 100 && c >= 10);
    const div = mm ? 10 : 1;
    return validDimensions({ shape: 'box', L: a / div, W: b / div, T: c / div });
  }

  function dimensions(port, item) {
    const pk = packingOf(item);
    if (pk.shape === 'irregular' || pk.dimensions?.shape === 'irregular') return null;
    return validDimensions(pk.dimensions) || validDimensions(item?.ov?.dimensions)
      || validDimensions(item?.dimensions) || parseDimensions(item?.name);
  }

  function getThickness(item, dims) {
    const name = String(item?.name ?? '');
    const match = name.match(/(?:dày|thickness)\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*(mm|cm)\b/i);
    const t = name.match(/(?:^|\s)(?:T\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*T)\b/i);
    return dims?.T || positive(packingOf(item).dimensions?.T) || positive(item?.thickness)
      || (match && positive(match[1]) / (match[2].toLowerCase() === 'mm' ? 10 : 1))
      || (t && positive(t[1] || t[2]) / 10) || null;
  }

  function metrics(port, item) {
    const pk = packingOf(item);
    const dims = dimensions(port, item), thickness = getThickness(item, dims);
    const unit = unitOf(item), qty = positive(item?.qty), max = limit(port);
    const crates = positive(item?.crates) || (byCrate(unit) ? qty : null);
    const gap = 1 + Math.max(0, number(pk.layGapPct)) / 100;
    const pieceArea = areaPerPiece(dims);
    const pieces = unit === 'PCS' ? qty : (unit === 'm2' && qty && pieceArea ? qty / (pieceArea * gap) : null);
    const savedPieces = whole(number(pk.piecesPerCrate));
    const piecesPerCrate = savedPieces || (pieces && crates ? whole(pieces / crates) : 0);
    const custom = positive(pk.customWeightVal);
    let kgPerM2 = thickness ? density(port) * thickness : null;
    if (custom && pk.weightMode === 'per_m2') kgPerM2 = custom;
    if (custom && pk.weightMode === 'per_piece' && pieceArea) kgPerM2 = custom / pieceArea;
    if (custom && pk.weightMode === 'per_crate' && piecesPerCrate && pieceArea) {
      kgPerM2 = custom / (piecesPerCrate * pieceArea);
    }
    const kgPerPiece = custom && pk.weightMode === 'per_piece' ? custom
      : (pieceArea && kgPerM2 ? pieceArea * kgPerM2 : null);
    const kgPerCrate = custom && pk.weightMode === 'per_crate' ? custom
      : (kgPerPiece && piecesPerCrate ? kgPerPiece * piecesPerCrate : null);
    const kgPerUnit = unit === 'm2' && kgPerM2 ? kgPerM2 / gap
      : unit === 'PCS' ? kgPerPiece : byCrate(unit) ? kgPerCrate : null;
    const tare = Math.max(0, number(pk.crateTareKg));
    const net = custom && pk.weightMode === 'per_crate' && crates ? custom * crates
      : (qty && kgPerUnit ? qty * kgPerUnit : null);
    const kg = net && (!tare || crates) && Number.isFinite(net + tare * crates) ? net + tare * crates : null;
    return {
      kg, thickness, limit: max, over: kg !== null && max !== null && exceeds(kg, max),
      piecesPerCrate, pieceArea, kgPerUnit, kgPerPiece, kgPerCrate, gap, tare,
      unit, crates, qty, dimensions: dims, custom: !!custom
    };
  }

  // A sales quote may intentionally have its own quantity, size or measured weight.
  function quoteMetrics(port, item, ov = {}) {
    const manual = value => positive(typeof value === 'string' ? value.replace(/,/g, '') : value);
    const unit = unitOf(item);
    const qty = manual(ov.qty) || manual(unit === 'm2' ? ov.m2Cont : unit === 'PCS' ? ov.pcsCont : ov.crates) || item.qty;
    const quoteDims = parseDimensions(ov.sizeMm, true);
    const pk = { ...packingOf(item) };
    if (quoteDims) Object.assign(pk, { dimensions: quoteDims, shape: quoteDims.shape });
    if (manual(ov.pcsPallet)) pk.piecesPerCrate = manual(ov.pcsPallet);
    const crates = manual(ov.crates) || (byCrate(unit) ? qty : item.crates);
    const m = metrics(port, { ...item, qty, crates, ov: { ...item.ov, packing: pk } });
    const weight = manual(ov.wtPerUnit);
    return {
      kgPerUnit: weight || m.kgPerUnit,
      kg: manual(ov.kgCont) || (weight && qty ? weight * qty : m.kg)
    };
  }

  function settingsFor(port, item) {
    const pk = packingOf(item), dims = dimensions(port, item);
    const long = /\b40\s*['’]?\s*(?:DC|HC|HQ|FT)?\b/i.test(String(port?.containerType || ''));
    const contPreset = pk.contPreset || (long ? '40dc' : '20dc');
    const upright = dims && dims.shape === 'box' && dims.T <= 2.5 && Math.max(dims.L, dims.W) >= 50;
    return {
      dimensions: dims, shape: dims?.shape || pk.shape || 'box',
      cL: positive(pk.cL) || 100, cW: positive(pk.cW) || 100, cH: positive(pk.cH) || 65,
      contPreset, contL: positive(pk.contL) || (contPreset === '40dc' ? 1203 : 589),
      contW: positive(pk.contW) || 235, contH: positive(pk.contH) || 239,
      outPad: pk.outPad == null ? 4 : Math.max(0, number(pk.outPad)),
      maxStack: whole(number(pk.maxStack)), allowRotate: pk.allowRotate !== false,
      boxStand: pk.boxStand ?? !!upright, circleAlg: pk.circleAlg === 'hex' ? 'hex' : 'grid',
      weightMode: pk.weightMode || (unitOf(item) === 'PCS' ? 'per_piece' : byCrate(unitOf(item)) ? 'per_crate' : 'per_m2'),
      customWeightVal: positive(pk.customWeightVal), crateTareKg: Math.max(0, number(pk.crateTareKg)),
      layGapPct: Math.max(0, number(pk.layGapPct))
    };
  }

  function validGeometry(pk) {
    const d = pk.dimensions;
    if (!d || d.T < 0.2 || !positive(d.T)) return false;
    if (pk.shape !== 'irregular' && !(d.L >= 1 && d.W >= 1)) return false;
    if (!(pk.cL >= 10 && pk.cW >= 10 && pk.cH >= 5 && pk.contL >= 100 && pk.contW >= 100 && pk.contH >= 100)) return false;
    if (pk.cH + pk.outPad > pk.contH) return false;
    // Bound work before the legacy renderer allocates one object per position.
    const approxLayer = pk.shape === 'irregular' ? 4
      : pk.cL * pk.cW / (pk.boxStand ? Math.min(d.L, d.W) * d.T : d.L * d.W);
    return approxLayer <= 10000 && pk.contL * pk.contW / (pk.cL * pk.cW) <= 10000;
  }

  function simulate(port, pk) {
    if (!limit(port) || !validGeometry(pk) || typeof host.computePackMetrics !== 'function') return null;
    const d = pk.dimensions;
    const custom = pk.customWeightVal ? {} : { weightMode: 'per_m2', customWeightVal: density(port) * d.T };
    const res = host.computePackMetrics({ ...pk, ...custom, sL: d.L, sW: d.W, sT: d.T, maxPayloadKg: limit(port) });
    if (!res?.piecesPerCrate || !res?.maxBySpace || !res?.grossWtCrateKg) return null;
    return res;
  }

  function proposal(port, item, startNew) {
    const m = metrics(port, item);
    if (!m.limit) return { error: 'Chưa lưu trần tải của cảng' };
    if (!m.unit) return { error: 'Chưa hỗ trợ đơn vị này' };
    const pk = packingOf(item);
    let pieces = m.piecesPerCrate;
    let maxBySpace = Infinity, packing = { ...pk };
    if (startNew) {
      packing = settingsFor(port, item);
      const result = simulate(port, packing);
      if (!result) return { error: 'Cần kiểm tra kích thước đá hoặc kiện' };
      if (pieces > result.piecesPerCrate) return { error: 'Kiện không đủ chỗ cho số viên đã chọn' };
      pieces ||= result.piecesPerCrate;
      maxBySpace = result.maxBySpace;
    } else if (!m.qty || !whole(m.crates)) {
      return { error: 'Thiếu số lượng hoặc số kiện' };
    }
    const measuredCrate = byCrate(m.unit) && pk.weightMode === 'per_crate' && positive(pk.customWeightVal);
    if (!measuredCrate && (!pieces || !m.kgPerPiece || !m.pieceArea)) {
      return { error: 'Chưa xác định được viên/kiện hoặc kích thước đá' };
    }
    const gross = (pk.weightMode === 'per_crate' && positive(pk.customWeightVal) || pieces * m.kgPerPiece) + m.tare;
    if (!positive(gross)) return { error: 'Thiếu khối lượng một kiện' };
    const perCrate = byCrate(m.unit) ? 1 : m.unit === 'PCS' ? pieces : pieces * m.pieceArea * m.gap;
    const ceiling = startNew ? maxBySpace : Math.min(whole(m.crates), whole(m.qty / perCrate));
    const crates = Math.min(ceiling, whole(m.limit / gross));
    if (!(crates > 0)) return { error: 'Không đủ tải hoặc số lượng để xếp một kiện nguyên' };
    const qty = roundArea(crates * perCrate);
    if (pieces) packing.piecesPerCrate = pieces;
    const after = metrics(port, { ...item, qty, crates, ov: { ...item.ov, packing } });
    if (!after.kg || after.over || (!startNew && exceeds(qty, m.qty))) {
      return { error: 'Cần kiểm tra lại quy cách trước khi áp dụng' };
    }
    return { qty, crates, piecesPerCrate: pieces, packing, kg: after.kg };
  }

  function suggest(port, item) {
    const result = proposal(port, item, !number(item?.qty) && !number(item?.crates));
    return result.error ? null : result;
  }

  const api = { dimensions, parseDimensions, metrics, quoteMetrics, suggest };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  host.VCInline = api;
  if (!host.document) return;

  const $ = id => document.getElementById(id);
  const display = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
  const fmt = value => value == null ? '—' : display.format(value);
  const showKg = kg => kg == null ? 'Chưa đủ thông số' : fmt(kg) + ' kg';
  const status = m => !m.limit ? 'Chưa đặt trần tải' : m.kg === null ? 'Cần quy cách'
    : m.over ? 'Vượt ' + fmt(Math.ceil(m.kg - m.limit)) + ' kg' : 'Trong giới hạn';
  const activeItem = p => {
    const item = getPortItems(p).find(row => row.id === selectedItemId);
    return item ? getEffectiveItem(p, item) : null;
  };
  let ready = false, portKey = '', itemKey = '', pending = null;
  let calculateOriginal, inverseOriginal;

  function editable(port) {
    if (!port || port.id !== getActivePort()?.id || port.locked || port.isDeleted || port.deletedAt) {
      showToast('Hãy mở khóa và chọn đúng cảng trước khi cập nhật.');
      return false;
    }
    return true;
  }

  function reveal() {
    if ($('inspectorCard').style.display === 'none') toggleInspector();
    $('vcPacking').scrollIntoView({ block: 'start' });
    $('vcPackingTitle').focus({ preventScroll: true });
    redraw();
  }

  function renderWeights(port) {
    const body = $('itemsBody');
    if (!body) return;
    const header = body.closest('table').tHead.rows[0];
    if (!header.querySelector('.vc-kg-title')) {
      const th = document.createElement('th');
      th.className = 'vc-kg-title';
      th.scope = 'col';
      th.title = 'Khối lượng theo SL/cont và quy cách của từng mã';
      th.textContent = 'kg / cont';
      header.cells[4].after(th);
    }
    const rows = new Map(getPortItems(port).map(it => [it.id, it]));
    for (const tr of body.rows) {
      if (!tr.id) {
        if (tr.cells.length === 1) tr.cells[0].colSpan = header.cells.length;
        continue;
      }
      const item = rows.get(tr.id.slice(4));
      if (!item) continue;
      const e = getEffectiveItem(port, item), m = metrics(port, e);
      let btn = tr.querySelector('button.vc-kg');
      if (!btn) {
        const cell = document.createElement('td');
        cell.className = 'right num vc-kg-cell';
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'vc-kg';
        btn.addEventListener('click', () => { selectItem(item.id); reveal(); });
        cell.append(btn);
        tr.querySelector('[data-col="crates"]').closest('td').after(cell);
      }
      const label = m.kg === null ? 'Quy cách' : fmt(m.kg);
      const message = status(m);
      btn.dataset.level = m.over ? 'over' : !m.limit || !m.kg ? 'unknown' : 'ok';
      btn.textContent = m.over ? '⚠ ' + label : label;
      btn.title = e.name + ' · ' + message + '. Bấm để xem cách đóng thùng.';
      btn.setAttribute('aria-label', e.name + ' · ' + showKg(m.kg) + ' · ' + message);
    }
  }

  function syncButtons(p, item) {
    const hasLimit = !!limit(p);
    const draft = number($('pkMaxPayloadKg').value) !== (limit(p) || 0)
      || number($('vcDensityKg').value) !== density(p);
    $('pkMaxPayloadKg').disabled = $('vcDensityKg').disabled = !!p.locked;
    $('vcSavePayload').disabled = p.locked || !draft;
    $('vcCalcAll').disabled = p.locked || !item || draft || !hasLimit;
    $('vcCalcSingle').disabled = $('vcCalcAll').disabled;
    $('vcSettingHint').textContent = p.locked ? 'Cảng đã khóa. Bạn vẫn có thể xem mô phỏng.'
      : draft ? 'Bấm Lưu để áp dụng trần tải và hệ số cho cảng này.'
      : !hasLimit ? 'Nhập trần tải của cảng để kiểm tra và tính số kiện.'
      : 'Đá dày 3 cm ≈ ' + fmt(density(p) * 3) + ' kg/m² · 5 cm ≈ ' + fmt(density(p) * 5) + ' kg/m²';
    $('vcSettingHint').classList.toggle('vc-note-warning', draft || !hasLimit);
    return draft;
  }

  function savePayload(event) {
    event.preventDefault();
    const port = getActivePort();
    if (!editable(port)) return;
    const kg = number($('pkMaxPayloadKg').value);
    const factor = number($('vcDensityKg').value);
    if (!(kg >= 1 && kg <= 200000 && factor >= 0.001 && factor <= 500)) {
      return showToast('Hãy kiểm tra trần tải và hệ số khối lượng.');
    }
    if (kg === limit(port) && factor === density(port)) return;
    port.payloadKg = kg;
    port.densityKg = factor;
    saveState();
    renderAll();
    host.VCFeatures?.renderPath?.();
    showToast('Đã cập nhật giới hạn cho ' + port.name + '. SL và số kiện vẫn giữ nguyên.');
  }

  function render() {
    if (!ready) return;
    const p = getActivePort();
    $('vcPacking').hidden = !p;
    if (!p) { itemKey = portKey = ''; return; }
    const e = activeItem(p);
    renderWeights(p);
    const newPortKey = JSON.stringify([p.id, limit(p), density(p), !!p.locked]);
    if (newPortKey !== portKey) {
      $('pkMaxPayloadKg').value = limit(p) ?? '';
      $('vcDensityKg').value = density(p);
      portKey = newPortKey;
      itemKey = '';
    }
    syncButtons(p, e);
    $('vcPackCode').textContent = e?.name || 'Chưa có mã hàng';
    $('vcPackCode').title = (p.name || '') + (e ? ' · ' + e.name : '');
    $('vcLoadCurrent').hidden = $('panelPacking').hidden = !e;
    if (!e) { itemKey = ''; packState.lastResult = null; return; }
    const m = metrics(p, e);
    const level = !m.kg || !m.limit ? 'unknown' : m.over ? 'over' : 'ok';
    $('vcLoadCurrent').dataset.level = level;
    $('vcLoadValue').textContent = showKg(m.kg) + (m.limit ? ' / ' + fmt(m.limit) + ' kg' : '');
    $('vcLoadStatus').textContent = status(m);
    $('vcLoadBar').hidden = level === 'unknown';
    $('vcLoadFill').style.width = Math.min(100, m.kg / (m.limit || 1) * 100) + '%';
    const unit = m.unit === 'm2' ? 'm²' : m.unit;
    $('vcLoadBasis').textContent = [
      fmt(m.qty) + ' ' + unit,
      fmt(m.crates) + ' kiện',
      m.piecesPerCrate ? (packingOf(e).piecesPerCrate ? '' : 'ước tính ') + fmt(m.piecesPerCrate) + ' viên/kiện' : '',
      m.custom ? 'Cân riêng' : m.thickness ? 'Dày ' + fmt(m.thickness) + ' cm' : 'Thiếu độ dày',
      m.tare ? 'Gồm vỏ' : ''
    ].filter(Boolean).join(' · ');
    const key = JSON.stringify([p.id, e.id, e.name, e.unit, e.dimensions, packingOf(e), p.containerType]);
    if (key !== itemKey) {
      itemKey = key;
      loadSimulator(p, e);
    }
  }

  // A recalculation never increases an existing quantity. Values are prepared
  // in memory and the preview is checked again at confirmation.
  function fingerprint(p, items) {
    return JSON.stringify([p.id, p.vcRev, p.payloadKg, p.densityKg, items]);
  }
  function preview(scope) {
    const p = getActivePort(), e = p && activeItem(p);
    if (!e || !editable(p) || !limit(p) || syncButtons(p, e)) return;
    const items = scope === 'all' ? getPortItems(p).map(it => getEffectiveItem(p, it)) : [e];
    const changes = [];
    const rows = items.map(it => {
      const old = metrics(p, it), next = scope === 'simulation' ? simulatedValues(p, it) : proposal(p, it, false);
      const changed = !next.error && (scope === 'simulation' || !same(next.qty, old.qty) || next.crates !== old.crates);
      if (changed) changes.push({ id: it.id, next });
      const label = next.error || (!changed ? 'Giữ nguyên' : (fmt(next.qty) + ' ' + (next.unit || it.unit)
        + ' · ' + fmt(next.crates) + ' kiện'));
      return `<tr><th scope="row">${escHtml(it.name)}</th>
        <td>${fmt(old.qty)} ${escHtml(it.unit)} · ${fmt(old.crates)} kiện
          <small class="${old.over ? 'vc-note-over' : ''}">${showKg(old.kg)}</small></td>
        <td class="${changed ? 'vc-note-ok' : next.error ? 'vc-note-warning' : ''}">${escHtml(label)}
          ${changed ? '<small>' + showKg(next.kg) + (next.piecesPerCrate ? ' · ' + fmt(next.piecesPerCrate) + ' viên/kiện' : '') + '</small>' : ''}</td></tr>`;
    }).join('');
    pending = { scope, key: fingerprint(p, items), changes };
    $('vcPreviewTitle').textContent = p.name + ' · ' + fmt(p.payloadKg) + ' kg/cont';
    $('vcPreviewRows').innerHTML = rows;
    $('vcPreviewNote').textContent = scope === 'simulation'
      ? 'Áp dụng quy cách đang mô phỏng cho riêng mã đã chọn. Kiểm tra đơn vị, số lượng và giá trước khi xuất.'
      : 'Giữ quy cách kiện, làm tròn xuống viên và kiện. Các mã thiếu thông tin hoặc không đủ chỗ cho một kiện sẽ được giữ nguyên.';
    $('vcPreviewSummary').textContent = changes.length + '/' + items.length + ' mã sẽ thay đổi. Các ô báo giá nhập riêng vẫn được giữ.';
    $('vcPreviewApply').disabled = !changes.length;
    $('vcPackPreview').showModal();
  }

  function applyChanges() {
    const p = getActivePort(), e = p && activeItem(p);
    if (!pending || !pending.changes.length || !e || !editable(p)) return;
    const items = pending.scope === 'all' ? getPortItems(p).map(it => getEffectiveItem(p, it)) : [e];
    if (pending.key !== fingerprint(p, items)) {
      $('vcPackPreview').close();
      return showToast('Dữ liệu đã đổi. Hãy tính lại trước khi áp dụng.');
    }
    const updated = { ...p.overrides };
    for (const { id, next } of pending.changes) {
      const entry = { ...updated[id], qty: next.qty, crates: next.crates, packing: next.packing };
      if (next.unit) entry.unit = next.unit;
      updated[id] = entry;
    }
    const count = pending.changes.length;
    p.overrides = updated;
    pending = null;
    $('vcPackPreview').close();
    saveState();
    renderAll();
    showToast('Đã cập nhật cách đóng thùng cho ' + count + ' mã tại ' + p.name + '.');
  }

  // The original controls and canvases are moved, never duplicated.
})(typeof window !== 'undefined' ? window : globalThis);
