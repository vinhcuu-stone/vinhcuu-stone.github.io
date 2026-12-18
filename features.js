/* Pricing workspace. Filtering and drafts stay on this device until the user confirms. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const copy = value => JSON.parse(JSON.stringify(value));
  const packing = () => globalThis.VCInline;
  const currentUser = () => globalThis.VCSecurity?.user?.();
  const normalize = value => String(value ?? '').normalize('NFC').trim().replace(/\s+/g, ' ')
    .toLowerCase().replace(/(\d)\s*[*x×]\s*(?=\d)/g, '$1x');
  const fold = value => normalize(value).normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd');
  const format = n => Number(n).toLocaleString('vi-VN', { maximumFractionDigits: 5 });
  const editable = p => p && !p.isDeleted && !p.deletedAt && !p.locked;
  const units = ['m2', 'PCS', 'plt', 'crate'];

  function limitText(port, isEn) {
    const kg = Number(port?.payloadKg);
    return Number.isFinite(kg) && kg > 0
      ? kg.toLocaleString(isEn ? 'en-US' : 'vi-VN', {maximumFractionDigits: 3}) + ' kg/cont'
      : '';
  }

  function appendPayloadRow(sheet, port, isEn, row, count, lastColumn, style) {
    const limit = limitText(port, isEn);
    if (!limit) return row;
    const caption = (isEn ? 'Maximum payload per container' : 'Tải trọng tối đa mỗi container') + ' · ' + limit;
    for (let column = 1; column <= count; column++) {
      sheet.setCell(row, column, {v: column === 1 ? caption : '', s: style});
    }
    sheet.addMerge(`A${row}:${lastColumn}${row}`);
    sheet.setRowHeight(row, 22);
    return row + 1;
  }

  function renderPath() {
    const port = getActivePort();
    const path = $('vcPortPath');
    if (!path) return;
    path.hidden = !port;
    if (!port) return;
    $('vcFolderPath').textContent = port.folder?.trim() || 'Chưa phân thư mục';
    $('activePortQuickLabel').textContent = port.name || 'Cảng chưa đặt tên';
    $('vcIncotermPath').textContent = port.incoterm || 'Chưa chọn Incoterm';
    const limit = limitText(port, false);
    $('vcPayloadPath').textContent = limit || 'Chưa đặt trần tải';
    $('vcPayloadPath').classList.toggle('vc-unset', !limit);
  }

  function mountPath() {
    const label = $('activePortQuickLabel');
    if (!label || $('vcPortPath')) return;
    const container = label.parentElement;
    container.id = 'vcPortPath';
    container.setAttribute('aria-label', 'Thư mục, cảng, điều kiện giao hàng và trần tải');
    container.setAttribute('role', 'group');
    container.innerHTML = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
      <path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>
      <span id="vcFolderPath"></span><span aria-hidden="true">›</span>
      <strong id="activePortQuickLabel"></strong><span id="vcIncotermPath"></span>
      <span id="vcPayloadPath" class="num" title="Trần tải theo cảng"></span>`;
    for (const name of ['cfgPortName', 'cfgIncoterm', 'cfgPortFolder', 'portQuickFolderSelect']) {
      $(name)?.addEventListener('input', renderPath);
      $(name)?.addEventListener('change', renderPath);
    }
  }

  const preference = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  let theme = 'system';
  let themeKey;

  function applyTheme() {
    const dark = theme === 'dark' || (theme === 'system' && !!preference?.matches);
    document.documentElement.dataset.vcTheme = dark ? 'dark' : 'light';
    const button = $('vcThemeToggle');
    if (!button) return;
    button.title = 'Chuyển sang giao diện ' + (dark ? 'sáng' : 'tối');
    button.setAttribute('aria-label', button.title);
    button.textContent = dark ? '☀ Sáng' : '☾ Tối';
    $('vcThemeAuto').hidden = theme === 'system';
  }

  function chooseTheme(value) {
    if (!themeKey) return;
    theme = value;
    try {
      if (theme === 'system') localStorage.removeItem(themeKey);
      else localStorage.setItem(themeKey, theme);
    } catch { showToast('Chỉ áp dụng được giao diện cho phiên này.'); }
    applyTheme();
  }

  function mountTheme() {
    const uid = currentUser()?.uid;
    themeKey = uid ? 'vc-theme-v1.' + uid : null;
    theme = 'system';
    try {
      const pref = themeKey && localStorage.getItem(themeKey);
      if (pref === 'light' || pref === 'dark') theme = pref;
    } catch { /* System appearance works without local storage. */ }
    if (!$('vcThemeToggle')) {
      const controls = document.createElement('span');
      controls.className = 'vc-theme-controls';
      controls.innerHTML = `<button type="button" id="vcThemeToggle" class="sm"></button>
        <button id="vcThemeAuto" class="sm" type="button" aria-label="Theo giao diện hệ thống" title="Theo giao diện hệ thống" hidden>
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v3M8 20h8"/></svg></button>`;
      ($('vcTools') || document.querySelector('.topbar-actions')).append(controls);
      $('vcThemeToggle').onclick = () => chooseTheme(document.documentElement.dataset.vcTheme === 'dark' ? 'light' : 'dark');
      $('vcThemeAuto').onclick = () => chooseTheme('system');
    }
    applyTheme();
  }

  preference?.addEventListener?.('change', () => { if (theme === 'system') applyTheme(); });

  // Legacy rows have no group field. Use a display-only category if no explicit group exists.
  function groupFor(item, dims) {
    const group = String(item.ov?.group ?? item.group ?? '').trim();
    if (group) return group;
    const key = fold(item.name);
    if (/\b(step\s*stone|buoc dao)\b/.test(key)) return 'Đá bước dạo';
    if (/\b(crazy|irregular|tu do|sv[35q])\b/.test(key)) return 'Đá tự do';
    if (/\b(curbstone|kerbstone|bo via)\b/.test(key)) return 'Đá bó vỉa';
    if (/\b(pebbles?|soi|cuoi)\b/.test(key)) return 'Đá cuội và sỏi';
    if (/\b(cobbles?|cobblestones?)\b/.test(key)) return 'Đá cobble';
    if (dims?.shape === 'circle') return 'Đá tròn';
    if (dims?.shape === 'box') return 'Đá quy cách';
    return 'Chưa phân nhóm';
  }

  const sizeText = dims => !dims ? '' : dims.shape === 'circle'
    ? 'Ø' + dims.L + ' cm' : dims.L + '×' + dims.W;
  function facet(port, item) {
    const dims = packing()?.dimensions(port, item) ?? item.dimensions;
    const group = groupFor(item, dims);
    const thickness = dims?.T || packing()?.metrics(port, item)?.thickness;
    const size = dims ? (dims.shape === 'circle' ? 'D' + dims.L * 10 : [dims.L, dims.W, dims.T].join('x')) : '';
    return {group, thickness: thickness > 0 ? String(+thickness) : '?',
      search: fold([item.name, item.id, group, size].join(' '))};
  }

  let filteredPort;
  const facets = new Map();
  function setOptions(select, title, entries) {
    const key = JSON.stringify(entries);
    if (select.dataset.values === key) return;
    const value = select.value;
    select.replaceChildren(new Option(title, ''), ...entries.map(([label, id]) => new Option(label, id)));
    if (entries.some(([,id]) => id === value)) select.value = value;
    select.dataset.values = key;
  }

  function clearFilters() {
    $('searchInput').value = '';
    $('unitFilter').value = $('statusFilter').value = 'all';
    $('vcThicknessFilter').value = $('vcGroupFilter').value = '';
  }

  function refreshFilters(port) {
    if (!$('vcThicknessFilter') || !port) return;
    if (filteredPort && filteredPort !== port.id) clearFilters();
    filteredPort = port.id;
    facets.clear();
    const thicknesses = new Set();
    const groups = new Map();
    for (const raw of getPortItems(port)) {
      const meta = facet(port, getEffectiveItem(port, raw));
      facets.set(raw.id, meta);
      thicknesses.add(meta.thickness);
      groups.set(normalize(meta.group), meta.group);
    }
    const thicknessRows = [...thicknesses].sort((a,b) => a === '?' ? 1 : b === '?' ? -1 : +a - +b)
      .map(t => [t === '?' ? 'Chưa rõ độ dày' : format(t) + ' cm', t]);
    const groupRows = [...groups].sort((a,b) => a[1].localeCompare(b[1], 'vi')).map(([key, label]) => [label, key]);
    setOptions($('vcThicknessFilter'), 'Mọi độ dày', thicknessRows);
    setOptions($('vcGroupFilter'), 'Mọi nhóm hàng', groupRows);
    $('vcClearFilters').hidden = !$('searchInput').value && !$('vcThicknessFilter').value && !$('vcGroupFilter').value
      && $('unitFilter').value === 'all' && $('statusFilter').value === 'all';
  }

  function matches(port, item, q) {
    const t = $('vcThicknessFilter')?.value;
    const g = $('vcGroupFilter')?.value;
    if (!t && !g && !q) return true;
    const m = (filteredPort === port.id && facets.get(item.id)) || facet(port, item);
    return (!t || m.thickness === t) && (!g || normalize(m.group) === g) && (!q || m.search.includes(fold(q)));
  }

  function mountTools() {
    if ($('vcThicknessFilter')) return;
    const unit = $('unitFilter');
    unit.insertAdjacentHTML('afterend', `
      <select id="vcThicknessFilter" aria-label="Lọc theo độ dày"></select>
      <select id="vcGroupFilter" aria-label="Lọc theo nhóm hàng"></select>
      <button type="button" class="sm" id="vcClearFilters" hidden>Xóa lọc</button>`);
    $('statusFilter').after($('vcClearFilters'));
    $('vcThicknessFilter').onchange = $('vcGroupFilter').onchange = () => renderItemsTable();
    $('vcClearFilters').onclick = () => { clearFilters(); renderItemsTable(); };
    const actions = unit.closest('.toolbar').querySelector('div.toolbar-group');
    actions.insertAdjacentHTML('beforeend', `
      <button type="button" class="sm" id="vcCloneItem">Nhân bản mã</button>
      <button type="button" class="sm cyan" id="vcBulkAdd">Thêm nhiều mã</button>`);
    $('vcBulkAdd').onclick = () => openBatch(false);
    $('vcCloneItem').onclick = () => openBatch(true);
  }

  // Excel pastes tab-separated cells. A single column uses the explicit defaults shown in the dialog.
  function money(raw) {
    const s = String(raw ?? '').trim().replace(/[\u2009\u202f\u00a0]/g, ' ');
    if (!/^\d+$/.test(s) && !/^\d{1,3}([,. ])\d{3}(?:\1\d{3})*$/.test(s)) return null;
    const value = Number(s.replace(/[,. ]/g, ''));
    return Number.isSafeInteger(value) ? value : null;
  }

  function cm(raw) {
    const m = String(raw ?? '').trim().match(/^(\d+(?:[.,]\d+)?)\s*(cm|mm)?$/i);
    return m ? +m[1].replace(',', '.') / (m[2]?.toLowerCase() === 'mm' ? 10 : 1) : 0;
  }

  function dimensionsOf(size, thick) {
    const shape = String(size ?? '').trim();
    const T = cm(thick);
    if (!(T > 0 && T <= 500)) return null;
    const circle = shape.match(/^[DØ⌀]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm)?$/i);
    if (circle) {
      const L = cm(circle[1] + (circle[2] || (cm(circle[1]) >= 100 ? 'mm' : 'cm')));
      return L > 0 && L <= 1000 ? {shape: 'circle', L, W: L, T} : null;
    }
    const rect = shape.match(/^(\d+(?:[.,]\d+)?)\s*[×x*]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm)?$/i);
    if (!rect) return null;
    const L = cm(rect[1] + (rect[3] || ''));
    const W = cm(rect[2] + (rect[3] || ''));
    return L > 0 && W > 0 && L <= 1000 && W <= 1000 ? {shape:'box', L, W, T} : null;
  }

  // Only infer dimensions explicitly present in the name. Never assume a thickness for D400 or a trade name.
  function dimensionsInName(name) {
    return packing()?.dimensions({}, {name}) || null;
  }

  function parseRows(text, defaults = {}) {
    const rows = [];
    let header;
    for (const [index, line] of text.split(/\r\n|\r|\n/).entries()) {
      if (!line.trim()) continue;
      const cells = line.split('\t').map(cell => cell.trim().replace(/^"(.*)"$/, (_, inner) => inner.replace(/""/g,'"')));
      const name = cells[0];
      if (!rows.length && !header && /^(ma( hang)?|ten( ma| hang| ma hang)?|item|code|sku)$/.test(fold(name))
          && (cells.length === 1 || /^(dvt|don vi( tinh)?|unit)$/.test(fold(cells[1])))) {
        header = cells;
        continue;
      }
      let [ , unit, size, thickness, price, group, pieces ] = cells;
      const issue = cells.length > 7 ? 'Dư cột. Kiểm tra lại dữ liệu đã dán.' : '';
      if (cells.length === 1 && (!header || header.length === 1)) {
        const parsed = dimensionsInName(name);
        unit = defaults.unit;
        size = parsed ? sizeText(parsed) : defaults.size;
        thickness = parsed ? String(parsed.T) : defaults.thickness;
        price = defaults.price;
        group = defaults.group;
        pieces = defaults.pieces;
      } else {
        if (/\bmm\b/i.test(header?.[2]) && size && !/(?:cm|mm)$/i.test(size)) size += ' mm';
        if (/\bmm\b/i.test(header?.[3]) && thickness && !/(?:cm|mm)$/i.test(thickness)) thickness += ' mm';
      }
      rows.push({line:index+1, name, unit:unit || '', size:size || '', thickness:thickness || '',
        price:price || '', group:group || '', pieces:pieces || '', issue});
    }
    return rows;
  }

  function sameDims(a,b) {
    return (!a && !b) || !!(a && b && ['shape','L','W','T'].every(key => a[key] === b[key]));
  }

  function makeCloneRow(port, original, names) {
    const dims = packing().dimensions(port, original);
    const known = new Set(names.map(normalize));
    const label = original.name + ' · bản sao';
    let name = label;
    for (let n=2; known.has(normalize(name)); n++) name = label + ' ' + n;
    return {line:1, name, unit:original.unit, size:sizeText(dims), thickness:dims?.T || '',
      price:String(original.basePrice), group:original.ov?.group || original.group || '',
      pieces:'', source:copy(original), originalDims:copy(dims || null)};
  }

  function prepare(row, port, profit) {
    const name = row.name.trim();
    const unit = row.unit && normalizeUnit(row.unit);
    const basePrice = money(row.price);
    const dimensions = dimensionsOf(row.size, row.thickness);
    const group = row.group.trim();
    const source = row.source;
    const keepPacking = !!source && sameDims(row.originalDims, dimensions)
      && (dimensions || (!row.size.trim() && !String(row.thickness).trim()));
    const errors = [];
    if (row.issue) errors.push(row.issue);
    if (!name || name.length > 200 || /[\x00-\x1F]/.test(name)) errors.push('Cần tên mã hợp lệ, tối đa 200 ký tự.');
    if (!units.includes(unit)) errors.push('Chọn ĐVT.');
    if (group.length > 80) errors.push('Tên nhóm quá 80 ký tự.');
    if (!source && !(basePrice > 0)) errors.push('Nhập giá gốc bằng số nguyên dương.');
    if (!source && profit === null) errors.push('Kiểm tra lại lãi mong muốn.');
    if (!keepPacking && !dimensions) errors.push('Điền kích thước và độ dày theo cm.');
    if (!keepPacking && !limitText(port, false)) errors.push('Cần đặt trần tải của cảng.');
    const pieces = row.pieces ? Number(row.pieces) : null;
    if (row.pieces && (!/^\d+$/.test(row.pieces) || !(pieces > 0) || !Number.isSafeInteger(pieces))) errors.push('Viên/kiện cần là số nguyên dương.');
    const inName = dimensionsInName(name);
    if (!keepPacking && dimensions && inName && !sameDims(inName, dimensions)) errors.push('Kích thước khác với tên mã.');
    if (errors.length) return {errors};
    const item = {name,unit,qty:0,crates:0,basePrice:source ? source.basePrice : basePrice,
      targetProfit:source ? source.targetProfit : profit};
    if (group) item.group = group;
    if (dimensions) item.dimensions = dimensions;
    const originalPacking = source?.ov?.packing || source?.packing;
    if (originalPacking) item.packing = copy(originalPacking);
    if (keepPacking) {
      item.qty = source.qty;
      item.crates = source.crates;
    } else {
      if (item.packing) {
        item.packing.shape = dimensions.shape;
        item.packing.dimensions = copy(dimensions);
        if (item.packing.weightMode !== 'per_m2') delete item.packing.customWeightVal;
        delete item.packing.piecesPerCrate;
      }
      if (pieces) item.packing = {...item.packing, piecesPerCrate:pieces};
      const estimate = packing().suggest(port, item);
      if (!estimate || !(estimate.qty > 0 && Number.isFinite(estimate.qty)) ||
          !(estimate.crates > 0 && Number.isInteger(estimate.crates)) ||
          estimate.kg > Number(port.payloadKg) + 1e-6) {
        return {errors:['Chưa tính được kiện vừa tải. Kiểm tra quy cách hoặc nhập viên/kiện.']};
      }
      item.qty = estimate.qty;
      item.crates = estimate.crates;
      if (estimate.packing) item.packing = copy(estimate.packing);
    }
    const override = {enabled:source ? source.enabled !== false : true, sellPrice:source?.sellPrice ?? null};
    const detail = packing().metrics(port, item);
    if (!keepPacking && detail.over) return {errors:['Vượt trần tải của cảng.']};
    return {errors, item, override, kg:detail.kg, over:detail.over};
  }

  function validateRows(rows, port, names, profit, cache) {
    const existing = new Set(names.map(normalize));
    const seen = new Map();
    const plans = rows.map(row => {
      if (!cache) return prepare(row, port, profit);
      const fingerprint = JSON.stringify([row, port.payloadKg, port.densityKg, port.containerType, profit]);
      const saved = cache.get(row);
      const plan = saved?.fingerprint === fingerprint ? saved.plan : prepare(row, port, profit);
      cache.set(row, {fingerprint, plan});
      return {...plan, errors:[...plan.errors]};
    });
    rows.forEach((row,i) => {
      const name = normalize(row.name);
      if (!name) return;
      if (existing.has(name)) plans[i].errors.push('Mã đã có ở cảng này.');
      if (seen.has(name)) {
        const first = seen.get(name);
        plans[i].errors.push('Trùng dòng ' + rows[first].line + '.');
        if (!plans[first].errors.some(x => x.startsWith('Trùng dòng '))) {
          plans[first].errors.push('Trùng dòng ' + row.line + '.');
        }
      } else seen.set(name,i);
    });
    return plans;
  }

  // Build the entire mutation before touching state. Existing items, even if shared, are never edited.
  function commitBatch(store, port, plans, persist, key = () => 'item_' + crypto.randomUUID().replaceAll('-', '')) {
    if (!editable(port) || !plans.length || plans.some(plan => plan.errors.length || !plan.item)) {
      throw Error('Không thể thêm. Kiểm tra quyền sửa và các dòng được đánh dấu.');
    }
    const reserved = new Set(store.items.map(item => item.id));
    const ids = port.itemIds ? [...port.itemIds] : [...reserved];
    const overrides = {...port.overrides};
    const added = plans.map(({item, override}) => {
      const id = key();
      if (reserved.has(id)) throw Error('Mã định danh bị trùng. Hãy thử lại.');
      reserved.add(id);
      ids.push(id);
      overrides[id] = copy(override);
      return {...copy(item), id};
    });
    const old = {items:store.items, itemIds:port.itemIds, overrides:port.overrides};
    store.items = old.items.concat(added);
    port.itemIds = ids;
    port.overrides = overrides;
    try {
      if (persist() === false) throw Error('Chưa thể lưu thay đổi.');
    } catch (e) {
      store.items = old.items;
      if (old.itemIds === undefined) delete port.itemIds;
      else port.itemIds = old.itemIds;
      if (old.overrides === undefined) delete port.overrides;
      else port.overrides = old.overrides;
      throw e;
    }
    return added;
  }

  function mountDialog() {
    if ($('vcBatchDialog')) return;
    const dialog = document.createElement('dialog');
    dialog.id = 'vcBatchDialog';
    dialog.className = 'app-dialog wide';
    dialog.setAttribute('aria-labelledby', 'vcBatchTitle');
    dialog.innerHTML = `
      <header class="dialog-header">
        <div><h2 class="dialog-title" id="vcBatchTitle"></h2><div id="vcBatchPort"></div></div>
        <button type="button" class="sm" id="vcCancelBatch">Đóng</button>
      </header>
      <div class="dialog-body">
        <section id="vcPasteStep">
          <label class="vc-field-label" for="vcPasteRows">Dán danh sách từ Excel</label>
          <p>Mỗi dòng một tên mã, hoặc dán các cột liền nhau theo thứ tự dưới đây. Có thể kèm dòng tiêu đề.</p>
          <div class="vc-column-guide"><strong>Mã hàng</strong> · ĐVT · Dài × rộng (cm) · Dày (cm) · Giá gốc (VND) <span>· Nhóm hàng · Viên/kiện</span></div>
          <textarea rows="6" id="vcPasteRows" spellcheck="false" autofocus
            placeholder="Đá A&#9;m2&#9;30x60&#9;3&#9;250000&#10;Đá B&#9;PCS&#9;D400&#9;5&#9;150000"></textarea>
          <p>Hai cột cuối tùy chọn. Với đá tròn, D400 là đường kính 400 mm. Với tấm chữ nhật, nhập 30×60 hoặc 300×600 mm.</p>
          <fieldset class="vc-common">
            <legend>Dùng chung khi dán mỗi dòng một tên mã</legend>
            <label>ĐVT<select id="vcPasteUnit"><option>m2</option><option>PCS</option><option>plt</option><option>crate</option></select></label>
            <label>Kích thước (cm)<input type="text" id="vcPasteSize" placeholder="30×60"></label>
            <label>Độ dày (cm)<input type="text" id="vcPasteThickness" inputmode="decimal" placeholder="3"></label>
            <label>Giá gốc (VND)<input type="text" id="vcPastePrice" inputmode="numeric" placeholder="250.000"></label>
            <label>Nhóm hàng<input type="text" id="vcPasteGroup" placeholder="Tùy chọn"></label>
            <label>Viên/kiện<input type="text" id="vcPastePieces" inputmode="numeric" placeholder="Tự tính"></label>
          </fieldset>
          <p>Nếu tên có đủ ba kích thước như 30×60×3, hệ thống dùng số đo trong tên. Có thể bổ sung từng ô ở bước xem trước.</p>
          <label class="vc-profit">Lãi mong muốn mỗi container (VND) <input type="text" id="vcPasteProfit" inputmode="numeric" value="15.000.000"></label>
        </section>
        <section id="vcPreviewStep" hidden>
          <p id="vcPreviewGuide"></p>
          <div class="vc-preview-wrap" tabindex="0" role="region" aria-label="Xem trước danh sách mã">
            <table>
              <thead><tr><th>Dòng</th><th>Mã hàng</th><th>ĐVT</th><th>Kích thước<br>(cm)</th><th>Dày<br>(cm)</th>
                <th>Giá gốc<br>(VND)</th><th>Nhóm</th><th>Viên/<br>kiện</th><th>SL/cont</th><th>Kiện</th><th>kg/cont</th></tr></thead>
              <tbody id="vcPreviewRows"></tbody>
            </table>
          </div>
          <p id="vcBatchFootnote"></p>
        </section>
      </div>
      <footer class="dialog-footer">
        <div id="vcBatchMessage" role="status" aria-live="polite"></div>
        <button type="button" id="vcBackPaste" hidden>Sửa danh sách</button>
        <button type="button" class="primary" id="vcShowPreview">Xem trước</button>
        <button type="button" class="primary" id="vcApplyBatch" hidden>Thêm mã</button>
      </footer>`;
    document.body.append(dialog);
    dialog.onclose = clearDialog;
    $('vcCancelBatch').onclick = () => dialog.close();
    $('vcShowPreview').onclick = showPreview;
    $('vcBackPaste').onclick = () => showStep(false);
    $('vcApplyBatch').onclick = confirmBatch;
  }

  let draft;
  function clearDialog() {
    draft = null;
    $('vcPreviewRows').replaceChildren();
    for (const input of $('vcPasteStep').querySelectorAll('input, textarea')) input.value = input.defaultValue;
    $('vcPasteUnit').value = 'm2';
    for (const id of ['vcBatchTitle','vcBatchPort','vcBatchMessage','vcBatchFootnote']) $(id).textContent = '';
  }

  function showStep(preview) {
    $('vcPasteStep').hidden = $('vcShowPreview').hidden = preview;
    $('vcPreviewStep').hidden = $('vcApplyBatch').hidden = !preview;
    $('vcBackPaste').hidden = !preview || draft.clone;
    $('vcBatchMessage').textContent = '';
    $('vcBatchDialog').querySelector('.dialog-body').scrollTop = 0;
    if (!preview) $('vcPasteRows').focus();
  }

  const namesOf = port => getPortItems(port).map(item => getEffectiveItem(port,item).name);

  function openBatch(cloneItem) {
    const port = getActivePort();
    if (!editable(port) || !currentUser()?.uid) return showToast('Cần mở khóa cảng để thêm mã.');
    const src = cloneItem && getPortItems(port).find(item => item.id === selectedItemId);
    if (cloneItem && !src) return showToast('Chọn mã cần nhân bản trong bảng giá.');
    if (!cloneItem && !limitText(port,false)) return showToast('Đặt trần tải cho cảng trước khi thêm nhiều mã.');
    const dialog = $('vcBatchDialog');
    clearDialog();
    draft = {uid:currentUser().uid, portId:port.id, clone:cloneItem, rows:[], cache:new WeakMap()};
    $('vcBatchPort').textContent = [port.name, port.incoterm, limitText(port,false)].filter(Boolean).join(' · ');
    $('vcBatchTitle').textContent = cloneItem ? 'Nhân bản mã hàng' : 'Thêm nhiều mã';
    $('vcPreviewGuide').textContent = cloneItem
      ? 'Đặt tên cho bản sao. Giá và quy cách được giữ nguyên. Nếu thay kích thước, số viên và số kiện sẽ được tính lại.'
      : 'Kiểm tra từng dòng. Có thể sửa trực tiếp trong bảng. Chỉ thêm khi toàn bộ danh sách hợp lệ.';
    $('vcBatchFootnote').textContent = cloneItem
      ? 'Bản sao độc lập với mã gốc. Ảnh và các ô nhập riêng trên báo giá khách không được sao chép.'
      : 'Để trống viên/kiện để tính theo kích thước. Những mã mới chỉ được thêm vào cảng đang mở.';
    if (cloneItem) {
      const original = getEffectiveItem(port, src);
      draft.rows = [makeCloneRow(port, original, namesOf(port))];
      $('vcBatchFootnote').textContent += ' Mã gốc là ' + original.name + '.';
      buildGrid();
    } else showStep(false);
    dialog.showModal();
    if (cloneItem) $('vcPreviewRows').querySelector('input').select();
    else $('vcPasteRows').focus();
  }

  function message(text, error) {
    $('vcBatchMessage').textContent = text;
    $('vcBatchMessage').classList.toggle('vc-invalid', !!error);
  }

  function showPreview() {
    const source = $('vcPasteRows').value;
    const defaults = Object.fromEntries(['unit','size','thickness','price','group','pieces'].map(key =>
      [key, $('vcPaste'+key[0].toUpperCase()+key.slice(1)).value.trim()]));
    const profit = money($('vcPasteProfit').value);
    if (profit === null) return message('Lãi mong muốn cần là số nguyên từ 0 trở lên.', true);
    const input = JSON.stringify([source, defaults]);
    if (draft.input !== input) {
      draft.rows = parseRows(source,defaults);
      draft.input = input;
    }
    if (!draft.rows.length) return message('Dán ít nhất một mã hàng để xem trước.',true);
    draft.profit = profit;
    buildGrid();
    $('vcPreviewRows').querySelector('input')?.focus();
  }

  const editColumns = [
    ['name','Mã hàng'], ['unit','ĐVT'], ['size','Kích thước'], ['thickness','Độ dày'],
    ['price','Giá gốc'], ['group','Nhóm'], ['pieces','Viên mỗi kiện']
  ];
  function buildGrid() {
    showStep(true);
    const body = $('vcPreviewRows');
    body.replaceChildren();
    draft.views = draft.rows.map(row => {
      const tr = body.insertRow();
      tr.insertCell().textContent = row.line;
      for (const [key, label] of editColumns) {
        const cell = tr.insertCell();
        if (draft.clone && ['unit','price','pieces'].includes(key)) {
          cell.textContent = key === 'pieces' ? 'Theo kiện' : key === 'price' ? format(row.price) : row.unit;
          continue;
        }
        const field = document.createElement(key === 'unit' ? 'select' : 'input');
        field.setAttribute('aria-label', `${label}, dòng ${row.line}`);
        field.className = 'vc-input-' + key;
        if (key === 'unit') {
          field.add(new Option('—',''));
          for (const u of units) field.add(new Option(u,u));
          row.unit = row.unit && normalizeUnit(row.unit);
          if (!units.includes(row.unit)) row.unit = '';
        }
        if (key === 'pieces') field.placeholder = 'Tự tính';
        if (key === 'price' || key === 'pieces') field.inputMode = 'numeric';
        if (key === 'thickness') field.inputMode = 'decimal';
        field.value = row[key];
        field.oninput = () => { row[key] = field.value; updateGrid(); };
        cell.append(field);
      }
      const qty = tr.insertCell(), crates = tr.insertCell(), kg = tr.insertCell();
      const warning = body.insertRow();
      warning.className = 'vc-line-warning';
      const error = warning.insertCell();
      error.colSpan = 11;
      return {tr,qty,crates,kg,warning,error};
    });
    updateGrid();
  }

  function contextValid(port) {
    if (!draft || !editable(port) || port.id !== draft.portId || draft.uid !== currentUser()?.uid) return false;
    if (draft.clone) {
      const source = draft.rows[0].source;
      const raw = getPortItems(port).find(it => it.id === source.id);
      if (!raw || JSON.stringify(getEffectiveItem(port,raw)) !== JSON.stringify(source)) return false;
    }
    return true;
  }

  function updateGrid() {
    const port = getActivePort();
    const apply = $('vcApplyBatch');
    apply.disabled = true;
    if (!contextValid(port)) return message('Cảng hoặc mã hàng đã đổi. Mở lại cửa sổ để kiểm tra.', true);
    const plans = validateRows(draft.rows, port, namesOf(port), draft.profit, draft.cache);
    draft.preview = JSON.stringify(plans);
    let invalid = 0;
    plans.forEach((plan, i) => {
      const view = draft.views[i];
      const row = draft.rows[i];
      const bad = plan.errors.length > 0;
      if (bad) invalid++;
      view.tr.classList.toggle('vc-row-error',bad);
      view.warning.hidden = !bad && !plan.over;
      view.error.textContent = view.warning.hidden ? '' :
        `Dòng ${row.line} · ${bad ? plan.errors.join(' ') : 'Bản sao giữ số lượng gốc đang vượt trần tải.'}`;
      view.qty.textContent = bad ? '—' : format(plan.item.qty);
      view.crates.textContent = bad ? '—' : format(plan.item.crates);
      view.kg.textContent = bad || !plan.kg ? '—' : format(Math.ceil(plan.kg - 1e-8));
      view.kg.classList.toggle('vc-invalid', !!plan.over);
    });
    message(invalid ? `Cần sửa ${invalid}/${plans.length} dòng. Chưa thêm mã nào.` :
      `${plans.length} mã hợp lệ · ${port.name}`, invalid);
    apply.textContent = draft.clone ? 'Tạo bản sao' : `Thêm ${plans.length} mã`;
    apply.disabled = invalid > 0;
  }

  function confirmBatch() {
    const port = getActivePort();
    if (!contextValid(port)) return message('Cảng hoặc mã hàng đã đổi. Mở lại cửa sổ để kiểm tra.', true);
    const plans = validateRows(draft.rows, port, namesOf(port), draft.profit);
    if (plans.some(plan => plan.errors.length) || draft.preview !== JSON.stringify(plans)) {
      updateGrid();
      return message('Dữ liệu đã thay đổi. Hãy kiểm tra lại trước khi thêm.',true);
    }
    $('vcApplyBatch').disabled = true;
    let added;
    try {
      added = commitBatch(state, port, plans, () => saveState());
    } catch (e) {
      message(e.message,true);
      $('vcApplyBatch').disabled = false;
      return;
    }
    selectedItemId = added[0].id;
    $('vcBatchDialog').close();
    clearFilters();
    renderAll();
    $('row_' + selectedItemId)?.scrollIntoView({block:'nearest'});
    showToast(`Đã thêm ${added.length} mã vào cảng ${port.name}.`);
  }

  function init() {
    mountTheme();
    mountPath();
    mountTools();
    mountDialog();
  }

  function render() {
    if (!$('vcBulkAdd')) return;
    const port = getActivePort();
    $('vcBulkAdd').disabled = !editable(port);
    $('vcCloneItem').disabled = !editable(port) || !getPortItems(port).length;
    renderPath();
  }

  function reset() {
    if ($('vcBatchDialog')) {
      $('vcBatchDialog').close();
      clearDialog();
    }
    if ($('vcThicknessFilter')) {
      clearFilters();
      for (const id of ['vcThicknessFilter','vcGroupFilter']) {
        $(id).replaceChildren();
        delete $(id).dataset.values;
      }
    }
    for (const id of ['vcFolderPath','activePortQuickLabel','vcIncotermPath','vcPayloadPath']) {
      if ($(id)) $(id).textContent = '';
    }
    facets.clear();
    filteredPort = themeKey = null;
    theme = 'system';
    applyTheme();
  }

  const api = {init, render, renderPath, reset, refreshFilters, matches, limitText, appendPayloadRow};
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {...api, normalize, fold, groupFor, facet, money, parseRows, dimensionsOf, validateRows, makeCloneRow, commitBatch};
  } else {
    globalThis.VCFeatures = api;
  }
})();
