/* Shared, pure operations used by the browser and backup/restore tests. */
const VCData = (function createPricingData(){
  'use strict';
  const deepCopy = data => JSON.parse(JSON.stringify(data));
  const mapObject = (o, fn) => Object.fromEntries(Object.entries(o || {}).map(([k,v]) => [k, fn(v,k)]));
  const safeId = id => typeof id === 'string' && /^[\p{L}\p{M}0-9_-]{1,200}$/u.test(id)
    && !['__proto__','prototype','constructor'].includes(id);
  function check(ok, msg) { if (!ok) throw new Error(msg); }
  function checkMap(m) {
    check(m && typeof m==='object' && !Array.isArray(m) && Object.keys(m).every(safeId), 'Mã trong dữ liệu không hợp lệ.');
  }
  function validateObject(o) {
    if (!o || typeof o !== 'object') return;
    for (const [k,v] of Object.entries(o)) {
      check(!['__proto__','prototype','constructor'].includes(k),'Tệp chứa trường không hợp lệ.');
      validateObject(v);
    }
  }
  function decode(v) {
    if ('mapValue' in v) return decodeMap(v.mapValue.fields);
    if ('arrayValue' in v) return (v.arrayValue.values||[]).map(decode);
    if ('nullValue' in v) return null;
    if ('integerValue' in v) {
      const n=Number(v.integerValue);
      check(Number.isSafeInteger(n),'Số quá lớn, cần kiểm tra lại dữ liệu.');
      return n;
    }
    for (const key of ['stringValue','booleanValue','doubleValue','timestampValue']) if(key in v) return v[key];
    throw Error('Kiểu dữ liệu Cloud chưa được hỗ trợ. Đã dừng để bảo vệ bản gốc.');
  }
  const decodeMap = fields => mapObject(fields, decode);
  function encode(v, field) {
    if (v===null) return {nullValue:null};
    if (typeof v==='number') {
      check(Number.isFinite(v),'Số nhập vào không hợp lệ.');
      return Number.isSafeInteger(v)?{integerValue:String(v)}:{doubleValue:v};
    }
    if (typeof v==='boolean') return {booleanValue:v};
    if (typeof v==='string') {
      // Preserve all digits of Firestore server timestamps in audit entries.
      if (['at','createdAt','savedAt'].includes(field) && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v)) return {timestampValue:v};
      return {stringValue:v};
    }
    if (Array.isArray(v)) return {arrayValue:{values:v.map(x=>encode(x))}};
    if (v && typeof v==='object') return {mapValue:{fields:encodeMap(v)}};
    throw Error('Chưa có giá trị cho trường '+field);
  }
  const encodeMap = obj => mapObject(obj, encode);
  function stable(x) {
    if (Array.isArray(x)) return '['+x.map(stable).join(',')+']';
    if (x && typeof x==='object') return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}';
    return JSON.stringify(x);
  }
  const same = (a,b) => stable(a)===stable(b);
  function directoryEntry(p) {
    return {id:p.id, name:p.name, code:p.code||'', folder:p.folder||'', marketGroup:p.marketGroup||'',
      incoterm:p.incoterm||'', deletedAt:p.deletedAt??null, orderIdx:p.orderIdx??0};
  }
  function makeDirectory(ports, actor) {
    check(ports.length>0 && new Set(ports.map(p=>p.id)).size===ports.length, 'Danh sách cảng trùng hoặc trống.');
    const ordered=ports.slice().sort((a,b)=>(a.orderIdx??0)-(b.orderIdx??0));
    ordered.forEach(validatePort);
    return {entries:Object.fromEntries(ordered.map(p=>[p.id,directoryEntry(p)])),
      folders:[...new Set(ordered.map(p=>p.folder).filter(Boolean))],version:1,actor,changedId:''};
  }
  function validateItem(i) {
    check(i && safeId(i.id) && typeof i.name==='string' && i.name.trim() && i.name.length<=512, 'Mã hàng không hợp lệ.');
    check(typeof i.unit==='string' && i.unit.length<=60, 'Đơn vị tính chưa hợp lệ.');
    for(const field of ['qty','crates','basePrice','targetProfit']) if (i[field]!=null) check(Number.isFinite(i[field]),'Thông số số lượng hoặc giá chưa hợp lệ.');
  }
  function validatePort(p) {
    validateObject(p);
    check(p && safeId(p.id) && /^[a-zA-Z0-9_-]+$/.test(p.id) && typeof p.name==='string' && p.name.trim() && p.name.length<=512, 'Tên hoặc mã cảng không hợp lệ.');
    check(Array.isArray(p.itemIds) && p.itemIds.every(safeId) && new Set(p.itemIds).size===p.itemIds.length,'Cảng có mã hàng trùng hoặc không hợp lệ.');
    check(Array.isArray(p.fees) && p.fees.every(f=>f && safeId(f.id) && typeof f.name==='string' && Number.isFinite(f.amount)), 'Chi phí cảng không hợp lệ.');
    checkMap(p.overrides);
    checkMap(p.extraItems||{});
    checkMap(p.quoteSpecs||{});
    for (const [id,i] of Object.entries(p.extraItems||{})) { validateItem(i); check(i.id===id,'Mã hàng mới bị lệch ID.'); }
    for (const o of Object.values(p.overrides)) {
      check(o && typeof o==='object' && !Array.isArray(o),'Giá thay đổi không hợp lệ.');
      for (const k of ['basePrice','qty','sellPrice','crates','targetProfit']) if (o[k]!=null) check(Number.isFinite(o[k]),'Giá hoặc số lượng không hợp lệ.');
    }
    if(p.payloadKg!=null) check(Number.isFinite(p.payloadKg) && p.payloadKg>=1 && p.payloadKg<=200000,'Kiểm tra lại trần tải.');
    if(p.densityKg!=null) check(Number.isFinite(p.densityKg) && p.densityKg>=0.001 && p.densityKg<=500,'Kiểm tra lại hệ số khối lượng.');
    return p;
  }
  function specsFor(id,map) {
    const prefix=id+'::';
    return Object.fromEntries(Object.entries(map||{}).filter(([key])=>key.startsWith(prefix)).map(([key,v])=>[key.slice(prefix.length),v]));
  }
  function replaceSpecs(map,id,values) {
    const prefix=id+'::';
    for(const k of Object.keys(map)) if(k.startsWith(prefix)) delete map[k];
    for(const [k,v] of Object.entries(values||{})) map[prefix+k]=deepCopy(v);
    return map;
  }
  function business(port) {
    const p=deepCopy(port);
    for (const key of ['vcRev','vcLast','vcHistory','updatedAt','clientId','_localModifiedAt','_stub','_localSavedAt']) delete p[key];
    return p;
  }
  function hydrate(raw, legacySpecs) {
    const p=business(raw);
    p.locked=!!p.locked;
    p.isDeleted=!!(p.isDeleted||p.deletedAt);
    p.deletedAt=p.deletedAt??null;
    p.extraItems??={};
    p.quoteSpecs??=deepCopy(specsFor(p.id,legacySpecs));
    return validatePort(p);
  }
  function materialize(port,items,catalog,specs) {
    const p=business(port);
    const itemMap=new Map(items.map(i=>[i.id,i]));
    p.extraItems={...(p.extraItems||{})};
    for(const id of p.itemIds) {
      check(itemMap.has(id),'Thiếu mã hàng, đã dừng lưu để bảo vệ dữ liệu.');
      if(!catalog.has(id)) p.extraItems[id]=deepCopy(itemMap.get(id));
    }
    p.quoteSpecs=deepCopy(specsFor(p.id,specs));
    return validatePort(p);
  }
  function mergeItems(items, additions) {
    const map = new Map(items.map(i=>[i.id,i]));
    for (const i of Object.values(additions||{})) {
      validateItem(i);
      if(map.has(i.id)) check(same(map.get(i.id),i),'Trùng mã nội bộ với dữ liệu khác. Đã dừng để tránh ghi đè.');
      else {items.push(deepCopy(i));map.set(i.id,i);}
    }
    return items;
  }
  // The catalog and legacy quote specs stay untouched. A full export restores
  // the old portable JSON shape plus the newer per-port fields.
  function fullExport(rawPorts, catalog, specs, images, folders) {
    const out={version:3,items:deepCopy(catalog),ports:[],deletedPorts:[],quoteItemSpecs:deepCopy(specs),
      itemImages:deepCopy(images||{}),folders:[...(folders||[])]};
    const seen=new Set();
    for(const p of rawPorts.slice().sort((a,b)=>a.orderIdx-b.orderIdx)) {
      validatePort(p); check(!seen.has(p.id),'Dữ liệu trùng cảng.');seen.add(p.id);
      mergeItems(out.items,p.extraItems);
      if (p.quoteSpecs) replaceSpecs(out.quoteItemSpecs,p.id,p.quoteSpecs);
      (p.isDeleted||p.deletedAt?out.deletedPorts:out.ports).push(deepCopy(p));
    }
    const ids=new Set(out.items.map(i=>i.id));
    check(rawPorts.every(p=>p.itemIds.every(id=>ids.has(id))), 'Thiếu mã trong bản sao lưu.');
    return out;
  }
  function singleExport(p,items,images) {
    const port=deepCopy(p);
    const byId=new Map(items.map(i=>[i.id,i]));
    const selected=[...new Set([...port.itemIds,...Object.keys(port.overrides),...Object.keys(port.quoteSpecs||{})])].filter(id=>byId.has(id));
    const out={version:3,type:'single_port',port,items:selected.map(id=>deepCopy(byId.get(id))),
      quoteItemSpecs:replaceSpecs({},p.id,port.quoteSpecs),itemImages:{}};
    for (const id of selected) if (images?.[id]) out.itemImages[id]=images[id];
    return out;
  }
  const names={qty:'SL/cont',crates:'Kiện/cont',basePrice:'Giá gốc',sellPrice:'Giá bán',targetProfit:'Lãi mục tiêu',unit:'ĐVT',enabled:'Sử dụng',name:'Tên',packing:'Quy cách',incoterm:'Incoterm',payloadKg:'Trần tải (kg)',densityKg:'Hệ số',folder:'Thư mục',code:'Mã cảng',containerType:'Loại cont',buyRate:'Tỷ giá mua',sellRate:'Tỷ giá bán',invoicePct:'Hóa đơn (%)',note:'Ghi chú',fees:'Chi phí',amount:'Số tiền',vatPct:'VAT (%)',currency:'Tiền tệ',calcType:'Cách tính',quoteSpecs:'Thông số báo giá',orderIdx:'Thứ tự'};
  function changes(before,after,items) {
    if(!before)return [['Cảng mới',null,after.name],['Số mã',0,after.itemIds.length]];
    const rows=[],byId=new Map(items.map(i=>[i.id,i]));
    const add=(label,old,now)=>{ if(!same(old,now)) rows.push([label,old??null,now??null]); };
    const eachKey=(a,b,cb)=>new Set([...Object.keys(a||{}),...Object.keys(b||{})]).forEach(cb);
    const omit=new Set(['overrides','quoteSpecs','extraItems','itemIds','fees','isDeleted','deletedAt','locked','id']);
    eachKey(before,after,k=>{if(!omit.has(k))add(names[k]||k,before[k],after[k]);});
    const a=new Set(before.itemIds),b=new Set(after.itemIds);
    for (const id of new Set([...a,...b])) {
      const item=byId.get(id)||after.extraItems?.[id]||before.extraItems?.[id]||{};
      const old=before.overrides[id]||{},now=after.overrides[id]||{};
      const name=now.name||old.name||item.name||id;
      if(!a.has(id)||!b.has(id)) {
        add(name+' · Mã hàng',a.has(id)?'Có':null,b.has(id)?'Có':null);
        if(!b.has(id)) continue;
      }
      eachKey(old,now,k=>add(name+' · '+(names[k]||k),a.has(id)?(old[k]===undefined?item[k]:old[k]):null,now[k]===undefined?item[k]:now[k]));
      if(!a.has(id) && item.basePrice!=null && !('basePrice' in now))add(name+' · Giá gốc',null,item.basePrice);
      const s=before.quoteSpecs?.[id]||{},t=after.quoteSpecs?.[id]||{};
      eachKey(s,t,k=>add(name+' · Báo giá '+(names[k]||k),s[k],t[k]));
    }
    const fees=p=>Object.fromEntries(p.fees.map(f=>[f.id,f])),x=fees(before),y=fees(after);
    eachKey(x,y,k=>eachKey(x[k],y[k],f=>{if(f!=='id')add('Phí '+(y[k]?.name||x[k]?.name)+' · '+(names[f]||f),x[k]?.[f],y[k]?.[f]);}));
    if (!rows.length && !same(before.itemIds,after.itemIds))rows.push(['Thứ tự mã hàng','Cũ','Mới']);
    return rows;
  }
  function summarize(rows) {
    const trim=x=>typeof x==='string' && x.length>320?x.slice(0,318)+'…':(x&&typeof x==='object'?JSON.stringify(x).slice(0,320):x);
    const ordered=rows.slice().sort((a,b)=>Number(/Giá gốc|Giá bán/.test(b[0]))-Number(/Giá gốc|Giá bán/.test(a[0])));
    const shown=[]; let length=0;
    for (const r of ordered) {
      const parts=r.map(trim);length+=JSON.stringify(parts).length+1;
      if(length>12000)break;
      shown.push(parts);
    }
    return JSON.stringify({rows:shown,more:rows.length-shown.length});
  }
  function nextPort(raw, p, action, user, opId, rows, now=Date.now()) {
    const before=raw||{};
    const history=[...(before.vcHistory||[]),...(before.vcLast?[before.vcLast]:[])].slice(-30);
    let next;
    if(action==='lock'||action==='unlock')next={...before,locked:action==='lock'};
    else if(action==='trash'||action==='untrash')next={...before,isDeleted:action==='trash',deletedAt:action==='trash'?now:null};
    else next={...business(p),isDeleted:false,deletedAt:null,locked:false};
    next.vcRev=(before.vcRev||0)+1;
    next.vcLast={uid:user.uid,username:user.username,action,opId,summary:summarize(rows)};
    next.vcHistory=history;
    next.updatedAt=now;
    check(new TextEncoder().encode(JSON.stringify(next)).length<950000,'Cảng vượt dung lượng an toàn cho một lần lưu. Hãy xuất JSON trước khi giảm dữ liệu.');
    validatePort(next);
    return next;
  }
  function write(root,path,data,version,timeField) {
    const w={update:{name:root+'/'+path,fields:encodeMap(data)},currentDocument:version?{updateTime:version}:{exists:false}};
    if(timeField)w.updateTransforms=[{fieldPath:timeField,setToServerValue:'REQUEST_TIME'}];
    return w;
  }
  function indexWrite(root,record,user,entry,id,folders) {
    const data={version:record.data.version+1,changedId:id,actor:user.uid};
    const mask=['version','changedId','actor'];
    if(id) {
      check(safeId(id),'Mã cảng không hợp lệ.');
      data.entries=entry?{[id]:entry}:{};
      mask.push('entries.`'+id+'`');
    } else {data.folders=folders;mask.push('folders');}
    const w=write(root,'vinhcuu_meta/portIndex',data,record.time,'savedAt');
    w.updateMask={fieldPaths:mask};
    return w;
  }
  function conflict(e) {
    return ['ABORTED','FAILED_PRECONDITION','ALREADY_EXISTS','NOT_FOUND'].includes(e?.code);
  }
  return {check,deepCopy,safeId,validateObject,validateItem,validatePort,encodeMap,decodeMap,stable,same,directoryEntry,makeDirectory,business,
    hydrate,materialize,mergeItems,replaceSpecs,specsFor,fullExport,singleExport,changes,summarize,nextPort,write,indexWrite,conflict};
})();
if (typeof module !== 'undefined') module.exports=VCData;
