'use strict';
// Run with node --test tests/rules.test.cjs in a dedicated local emulator.
// This suite resets only the synthetic project demo-vinhcuu, never a live DB.
const { before, after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const {
  collection, deleteDoc, doc, getDoc, getDocs, limit, orderBy, query, setDoc,
  serverTimestamp, startAfter, updateDoc, writeBatch, Timestamp, setLogLevel
} = require('firebase/firestore');

const local = /^(127\.0\.0\.1|localhost):([1-9][0-9]{0,4})$/.exec(process.env.FIRESTORE_EMULATOR_HOST || '');
if (!local || Number(local[2]) > 65535) throw Error('Set FIRESTORE_EMULATOR_HOST to a local Firestore emulator.');
const projectId = 'demo-vinhcuu';
const ports = 'vinhcuu_ports';
const feedback = 'vinhcuu_feedback';
const idx = 'vinhcuu_meta/portIndex';
const catalog = 'vinhcuu_meta/catalog';
const specs = 'vinhcuu_meta/quoteSpecs';
const fixedTime = Timestamp.fromMillis(1700000000000);
const uid = name => 'test-' + name;
let env, serial = 0;
const client = (name = 'user1', extraClaims = {}) =>
  env.authenticatedContext(uid(name), {
    vcName: name, vcRole: name === 'admin' ? 'admin' : 'editor', ...extraClaims
  }).firestore();
const portRef = (db, id = 'p1') => doc(db, ports, id);
const read = async ref => (await getDoc(ref)).data();
const fbRef = db => doc(db, feedback, 'f1');
const event = (action, who = 'user1') => ({
  action, uid: uid(who), username: who, at: serverTimestamp(),
  summary: JSON.stringify({ fields: ['qty'] }), opId: 'op_' + ++serial
});
const previous = num => ({
  ...event('edit', 'user2'), at: Timestamp.fromMillis(1700000000000 + num), opId: 'past_' + num
});
const legacy = (id = 'p1') => ({
  id, name: 'Test ' + id, code: 'ABC', incoterm: 'FOB', containerType: '20DC',
  sellRate: 1, buyRate: 1, invoicePct: 2,
  isDeleted: false, deletedAt: null, note: '', orderIdx: 0,
  fees: [{id: 'test', name: 'Test fee', enabled: true, calcType: 'per_qty', amount: 10, currency: 'VND', vatPct: 0}],
  overrides: {m1: {sellPrice: 4}}, itemIds: ['m1'], clientId: 'test', updatedAt: 1700000000000
});
function port(id = 'p1') {
  return {
    ...legacy(id), locked: false, vcRev: 1, vcLast: previous(1), vcHistory: [],
    extraItems: {}, quoteSpecs: {}, payloadKg: 25000, densityKg: 26
  };
}
function listing(p) {
  return {
    id: p.id, name: p.name, code: p.code || '', incoterm: p.incoterm || '',
    marketGroup: p.marketGroup || '', folder: p.folder || '',
    deletedAt: p.deletedAt ?? null, orderIdx: p.orderIdx ?? 0
  };
}
function change(p, action = 'edit', who = 'user1') {
  const history = p.vcLast ? [...(p.vcHistory || []), p.vcLast].slice(-30) : [];
  return {vcRev: (p.vcRev || 0) + 1, vcHistory: history, vcLast: event(action, who)};
}
function directory(entries, changedId, version = 2, who = 'user1') {
  return {entries, folders: [], version, changedId, actor: uid(who), savedAt: serverTimestamp()};
}
function message(name = 'user1') {
  return {
    uid: uid(name), username: name, portId: 'p1', portName: 'Test p1',
    itemId: 'm1', itemName: 'Sample', text: 'Kiểm tra thông số', done: false, createdAt: serverTimestamp()
  };
}
async function seed(...rows) {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    const b = writeBatch(db);
    const entries = {};
    for (const p of rows) {
      b.set(portRef(db, p.id), p);
      entries[p.id] = listing(p);
    }
    b.set(doc(db, idx), {...directory(entries, '', 1, 'admin'), savedAt: fixedTime});
    b.set(doc(db, catalog), {items: [{id: 'm1', name: 'Sample'}]});
    b.set(doc(db, specs), {specs: {}});
    await b.commit();
  });
}
function commitPair(db, p, index, options = {}) {
  const b = writeBatch(db);
  const ref = portRef(db, options.pathId || p.id);
  if (options.purge) b.delete(ref);
  else b.set(ref, p);
  b.set(doc(db, idx), index);
  return b.commit();
}

before(async () => {
  setLogLevel('silent');
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: local[1], port: Number(local[2]),
      rules: readFileSync(join(__dirname, '..', 'firestore.rules'), 'utf8')
    }
  });
});
beforeEach(async () => env.clearFirestore());
after(async () => { if (env) await env.cleanup(); });

test('anonymous, unprovisioned and mismatched roles have no access', async () => {
  await seed(port());
  const guests = [
    env.unauthenticatedContext().firestore(),
    env.authenticatedContext('registered-without-claims').firestore(),
    client('user4'), client('user1', {vcRole: 'admin'}), client('admin', {vcRole: 'editor'}),
    client('user2', {vcRole: 'viewer'}), client('user1', {vcName: 1})
  ];
  for (const db of guests) {
    await assertFails(getDoc(portRef(db)));
    await assertFails(getDocs(query(collection(db, ports), limit(1))));
    await assertFails(getDoc(doc(db, catalog)));
    await assertFails(getDoc(doc(db, idx)));
    await assertFails(setDoc(fbRef(db), message()));
    await assertFails(updateDoc(portRef(db), change(port())));
  }
});

test('team may read legacy metadata, individual ports and bounded pages, never arbitrary paths or account grants', async () => {
  await seed(legacy(), port('p2'));
  for (const name of ['admin', 'user1', 'user2', 'user3']) {
    const db = client(name);
    for (const path of [catalog, specs, idx]) {
      await assertSucceeds(getDoc(doc(db, path)));
      await assertFails(deleteDoc(doc(db, path)));
    }
    await assertSucceeds(getDoc(portRef(db)));
    const first = await assertSucceeds(getDocs(query(collection(db, ports), limit(1))));
    const next = await assertSucceeds(getDocs(query(collection(db, ports), startAfter(first.docs[0]), limit(150))));
    assert.equal(next.size, 1);
    await assertFails(getDocs(collection(db, ports)));
    await assertFails(getDocs(query(collection(db, ports), limit(151))));
    await assertFails(getDocs(collection(db, 'vinhcuu_meta')));
    await assertFails(setDoc(doc(db, catalog), {items: []}));
    await assertFails(updateDoc(doc(db, specs), {specs: {bad: true}}));
    for (const path of ['users/anything', 'vinhcuu_meta/roles', 'vinhcuu_ports/p1/private/notes', 'unknown/other']) {
      await assertFails(getDoc(doc(db, path)));
      await assertFails(setDoc(doc(db, path), {vcRole: 'admin'}));
    }
  }
});

test('new ports require an atomic matching entry and a fresh start, for create, clone and merge', async () => {
  await seed();
  const db = client();
  await assertFails(setDoc(doc(db, idx), directory({}, '', 2)));
  const entries = {};
  for (const [index, action] of ['create', 'clone', 'merge'].entries()) {
    const id = 'p' + (index + 1);
    const p = {...port(id), vcLast: event(action)};
    entries[id] = listing(p);
    const next = directory(entries, id, index + 2);
    await assertFails(setDoc(portRef(db, id), p));
    await assertFails(setDoc(doc(db, idx), next));
    await assertFails(commitPair(db, {...p, vcRev: 2}, next));
    await assertFails(commitPair(db, {...p, locked: true}, next));
    await assertFails(commitPair(db, {...p, vcHistory: [previous(0)]}, next));
    await assertFails(commitPair(db, {...p, id: 'wrong'}, next, {pathId: id}));
    await assertFails(commitPair(db, {...p, vcLast: event('restore')}, next));
    await assertFails(commitPair(db, {...p, accountRole: 'admin'}, next));
    await assertSucceeds(commitPair(db, p, next));
  }
  assert.equal((await read(doc(db, idx))).version, 4);
});

test('ordinary price edits and undo use one port write, preserved actor, time and incrementing revisions', async () => {
  const p = legacy();
  await seed(p);
  const db = client();
  const ref = portRef(db);
  const next = {
    ...p, ...change(p), locked: false, extraItems: {}, quoteSpecs: {},
    overrides: {m1: {sellPrice: 9, qty: 20}}
  };
  await assertSucceeds(setDoc(ref, next));
  const saved = await read(ref);
  assert.equal(saved.vcLast.username, 'user1');
  assert.equal(saved.vcRev, 1);
  assert.ok(saved.vcLast.at instanceof Timestamp);
  assert.deepEqual(saved.vcHistory, []);
  const other = client('user2');
  await assertFails(setDoc(portRef(other), {...next, vcLast: event('edit', 'user2')}));
  await assertFails(updateDoc(portRef(other), {...change(saved, 'restore', 'user2'), overrides: p.overrides}));
  await assertSucceeds(updateDoc(portRef(client('admin')), {...change(saved, 'restore', 'admin'), overrides: p.overrides}));
  const restored = await read(ref);
  assert.deepEqual(restored.overrides, p.overrides);
  assert.deepEqual(restored.vcHistory, [saved.vcLast]);
  assert.equal(restored.vcLast.uid, uid('admin'));
  await assertSucceeds(updateDoc(ref, {...change(restored, 'sync'), note: 'updated'}));
  assert.equal((await read(doc(db, idx))).version, 1);
});

test('one save can carry many items, including old Vietnamese identifiers', async () => {
  const p = port();
  await seed(p);
  const ref = portRef(client());
  const ids = ['mẻ_1', 'bê-2', 'đá3'.normalize('NFD'), ...Array.from({length: 100}, (_, i) => 'm_' + i)];
  const overrides = Object.fromEntries(ids.map(id => [id, {qty: 11, sellPrice: 23}]));
  const extraItems = Object.fromEntries(ids.map(id => [id, {id, name: 'Test ' + id}]));
  const quoteSpecs = {mẻ_1: {pcsCont: '180'}};
  await assertSucceeds(updateDoc(ref, {...change(p), itemIds: ids, overrides, extraItems, quoteSpecs}));
  assert.deepEqual((await read(ref)).itemIds, ids);
});

test('body validation rejects omitted, oversized, malformed or unsafe values and forged audit fields', async () => {
  const p = port();
  await seed(p);
  const ref = portRef(client());
  const next = {...p, ...change(p), note: 'Test'};
  for (const field of ['name', 'fees', 'itemIds', 'extraItems', 'quoteSpecs', 'overrides', 'locked', 'isDeleted', 'deletedAt', 'vcLast', 'vcHistory']) {
    const bad = {...next};
    delete bad[field];
    await assertFails(setDoc(ref, bad));
  }
  for (const bad of [
    {id: 'wrong'}, {vcRev: 1}, {vcRev: 3}, {vcRev: '2'}, {vcHistory: []}, {vcHistory: [previous(2)]},
    {locked: true}, {isDeleted: true}, {name: 2}, {name: 'x'.repeat(513)},
    {fees: {}}, {fees: Array(257).fill({})}, {quoteSpecs: []}, {extraItems: false},
    {itemIds: ['m1', 'm1']}, {itemIds: [7]}, {itemIds: ['m1|m2']}, {itemIds: ['bad/id']},
    {itemIds: ['__proto__']}, {overrides: {constructor: {}}},
    {payloadKg: -1}, {payloadKg: 300000}, {densityKg: 0}, {invoicePct: 101},
    {buyRate: -1}, {note: 'x'.repeat(8193)}, {admin: true}
  ]) {try {await assertFails(setDoc(ref, {...next, ...bad}));} catch(error){throw new Error("Rejected case failed: "+Object.keys(bad).join(","),{cause:error});}}
  for (const bad of [
    {uid: uid('admin')}, {username: 'user2'}, {at: fixedTime}, {at: 2},
    {opId: p.vcLast.opId}, {opId: ''}, {summary: 'x'.repeat(32001)},
    {action: 'clone'}, {action: 'unknown'}, {role: 'admin'}
  ]) await assertFails(setDoc(ref, {...next, vcLast: {...next.vcLast, ...bad}}));
  assert.deepEqual(await read(ref), p);
});

test('history retains the last 30 exact earlier events and rejects a rewritten or truncated tail', async () => {
  const p = {...port(), vcRev: 31, vcHistory: Array.from({length: 30}, (_, i) => previous(i)), vcLast: previous(30)};
  await seed(p);
  const ref = portRef(client());
  const patch = change(p);
  await assertFails(updateDoc(ref, {...patch, vcHistory: [...p.vcHistory, p.vcLast]}));
  await assertFails(updateDoc(ref, {...patch, vcHistory: patch.vcHistory.slice(1)}));
  await assertFails(updateDoc(ref, {...patch, vcHistory: [...p.vcHistory.slice(1), previous(77)]}));
  await assertSucceeds(updateDoc(ref, patch));
  const current = await read(ref);
  assert.deepEqual(current.vcHistory, [...p.vcHistory.slice(1), p.vcLast]);
  assert.equal(current.vcRev, 32);
});

test('a lock is a separate legacy-compatible operation and all four members can unlock', async () => {
  const original = legacy();
  await seed(original);
  let p = original;
  for (const name of ['user1', 'user2', 'user3', 'admin']) {
    const db = client(name);
    const ref = portRef(db);
    const lock = {...change(p, 'lock', name), locked: true};
    await assertFails(updateDoc(ref, {...lock, note: 'combined change'}));
    await assertSucceeds(updateDoc(ref, lock));
    const locked = await read(ref);
    assert.equal(locked.locked, true);
    const unlock = {...change(locked, 'unlock', name), locked: false};
    await assertFails(updateDoc(ref, {...unlock, overrides: {m1: {qty: 0}}}));
    await assertFails(updateDoc(ref, {...change(locked, 'edit', name), locked: false, quoteSpecs: {}, extraItems: {}}));
    await assertFails(updateDoc(ref, {...change(locked, 'lock', name), locked: true}));
    await assertFails(deleteDoc(ref));
    await assertSucceeds(updateDoc(ref, unlock));
    p = await read(ref);
    assert.equal(p.locked, false);
    assert.equal(p.vcLast.username, name);
    assert.deepEqual(p.overrides, original.overrides);
    assert.equal('extraItems' in p, false);
  }
});

test('index updates can touch only one matching ID, atomically in both directions', async () => {
  const p = port(), other = port('p2');
  await seed(p, other);
  const db = client();
  const changed = {...p, ...change(p), code: 'NEW', incoterm: 'CIF', name: 'Renamed', marketGroup: 'intl', folder: 'Nhóm'};
  const entries = {p1: listing(changed), p2: listing(other)};
  const next = directory(entries, 'p1');
  await assertFails(setDoc(portRef(db), changed));
  await assertFails(setDoc(doc(db, idx), next));
  for (const bad of [
    {actor: uid('user2')}, {changedId: ''}, {changedId: 'p2'}, {version: 3}, {version: 1},
    {savedAt: fixedTime}, {folders: ['Another']}, {admin: true},
    {entries: {p1: listing(changed)}},
    {entries: {...entries, p1: {...entries.p1, code: 'other'}}},
    {entries: {...entries, p1: {...entries.p1, note: 'bad'}}},
    {entries: {...entries, p2: {...entries.p2, name: 'other'}}}
  ]) await assertFails(commitPair(db, changed, {...next, ...bad}));
  assert.deepEqual(await read(portRef(db)), p);
  await assertSucceeds(commitPair(db, changed, next));
  assert.deepEqual((await read(doc(db, idx))).entries, entries);
});

test('folder-only operations require unchanged entries, current version and a real folder change', async () => {
  const p = port();
  await seed(p);
  const db = client();
  const ref = doc(db, idx);
  const next = {...directory({p1: listing(p)}, ''), folders: ['Giá cũ', 'Nhóm 1']};
  await assertFails(setDoc(ref, {...next, entries: {}}));
  await assertFails(setDoc(ref, {...next, folders: ['same', 'same']}));
  await assertFails(setDoc(ref, {...next, folders: [4]}));
  await assertFails(setDoc(ref, {...next, folders: ['bad\nentry']}));
  await assertFails(setDoc(ref, {...next, folders: []}));
  await assertSucceeds(setDoc(ref, next));
  await assertFails(setDoc(ref, {...next, folders: ['stale']}));
  assert.deepEqual((await read(ref)).folders, next.folders);
});

test('trash, restore from trash and permanent removal require paired directory changes and an unlocked port', async () => {
  const p = legacy();
  await seed(p);
  const db = client();
  const ref = portRef(db);
  const purged = directory({}, 'p1');
  await assertFails(commitPair(db, p, purged, {purge: true}));
  const trashed = {...p, ...change(p, 'trash'), isDeleted: true, deletedAt: 1700000000000};
  const index = directory({p1: listing(trashed)}, 'p1');
  await assertFails(setDoc(ref, trashed));
  await assertFails(commitPair(db, {...trashed, overrides: {}}, index));
  await assertSucceeds(commitPair(db, trashed, index));
  const inTrash = await read(ref);
  await assertFails(deleteDoc(ref));
  await assertFails(setDoc(doc(db, idx), {...purged, version: 3}));
  await assertFails(updateDoc(ref, {...change(inTrash, 'lock'), locked: true}));
  await assertFails(updateDoc(ref, {...change(inTrash, 'edit'), note: 'pending'}));
  const restored = {...inTrash, ...change(inTrash, 'untrash'), isDeleted: false, deletedAt: null};
  await assertSucceeds(commitPair(db, restored, directory({p1: listing(restored)}, 'p1', 3)));
  const active = await read(ref);
  assert.deepEqual(active.overrides, p.overrides);
  const deletedAgain = {...active, ...change(active, 'trash'), isDeleted: true, deletedAt: 1700000000001};
  await assertSucceeds(commitPair(db, deletedAgain, directory({p1: listing(deletedAgain)}, 'p1', 4)));
  await assertSucceeds(commitPair(db, p, {...purged, version: 5}, {purge: true}));
  assert.equal((await getDoc(ref)).exists(), false);
  assert.deepEqual((await read(doc(db, idx))).entries, {});
});

test('locked records cannot be trashed, purged or restored in a combined commit', async () => {
  const p = {...port(), locked: true};
  await seed(p);
  const db = client();
  const erased = {...p, ...change(p, 'trash'), isDeleted: true, deletedAt: 1700000000000};
  await assertFails(commitPair(db, erased, directory({p1: listing(erased)}, 'p1')));
  await assertFails(updateDoc(portRef(db), {...change(p, 'restore'), locked: false, note: 'bad'}));
  await seed({...p, isDeleted: true, deletedAt: 1700000000000});
  await assertFails(commitPair(db, p, directory({}, 'p1'), {purge: true}));
});

test('members can submit attributed feedback; only admin can read and change done', async () => {
  const db = client(), admin = client('admin');
  const ref = fbRef(db), adminRef = fbRef(admin);
  for (const bad of [
    {uid: 'other'}, {username: 'admin'}, {createdAt: fixedTime}, {text: ''}, {text: 'a'.repeat(4001)},
    {done: true}, {done: 0}, {itemId: '../x'}, {portId: 'a/b'}, {userRole: 'admin'}
  ]) await assertFails(setDoc(ref, {...message(), ...bad}));
  const sample = {...message(), itemId: 'mẻ_bê'};
  await assertSucceeds(setDoc(ref, sample));
  await assertFails(getDoc(ref));
  await assertFails(getDocs(query(collection(db, feedback), limit(25))));
  await assertFails(updateDoc(ref, {done: true}));
  await assertSucceeds(getDoc(adminRef));
  await assertFails(getDocs(collection(admin, feedback)));
  await assertFails(getDocs(query(collection(admin, feedback), limit(51))));
  await assertSucceeds(getDocs(query(collection(admin, feedback), orderBy('createdAt', 'desc'), limit(50))));
  for (const bad of [{done: 1}, {done: true, uid: uid('admin')}, {done: true, text: 'changed'}, {done: true, createdAt: fixedTime}]) {
    await assertFails(updateDoc(adminRef, bad));
  }
  await assertSucceeds(updateDoc(adminRef, {done: true}));
  await assertSucceeds(updateDoc(adminRef, {done: false}));
  await assertFails(deleteDoc(adminRef));
  await assertFails(deleteDoc(ref));
});

test('private version captures the original in one atomic batch and only admin can read or restore', async()=>{
 const path=process.env.VC_COPY_JSON;
 const p=path ? {...JSON.parse(readFileSync(path,'utf8')).ports[0],locked:false,extraItems:{},quoteSpecs:{}} : port();
 await seed(p);
 const editor=client(), admin=client('admin');
 const slot=Math.floor(Date.now()/300000);
 const patch=change(p);
 const version=String(slot%7);
 const target=(db,id=version)=>doc(db,ports,p.id,'privateVersions',id);
 const edited={...p,...patch,note:'isolated test only',vcCheckpointSlot:slot,vcCheckpointId:version};
 await assertFails(setDoc(portRef(editor,p.id),edited));
 const checkpoint=(db,snapshot)=>{
  const b=writeBatch(db);
  b.set(portRef(db,p.id),edited);
  b.set(target(db),{at:serverTimestamp(),slot,snapshot});
  return b.commit();
 };
 await assertFails(checkpoint(editor,{...p,note:'changed preimage'}));
 await assertSucceeds(checkpoint(editor,p));
 const versionData=await read(target(admin));
 assert.deepEqual(versionData.snapshot,p);
 const current=await read(portRef(admin,p.id));
 for(const name of ['user1','user2','user3']){
  const db=client(name);
  assert.equal((await read(portRef(db,p.id))).note,edited.note);
  await assertFails(getDoc(target(db)));
  await assertFails(getDocs(query(collection(db,ports,p.id,'privateVersions'),limit(7))));
  await assertFails(updateDoc(portRef(db,p.id),{...change(current,'restore',name),note:p.note}));
 }
 await assertSucceeds(updateDoc(portRef(admin,p.id),{...change(current,'restore','admin'),note:p.note}));
 assert.equal((await read(portRef(admin,p.id))).note,p.note);
 await assertFails(deleteDoc(target(admin)));
 const list=await assertSucceeds(getDocs(query(collection(admin,ports,p.id,'privateVersions'),limit(7))));
 assert.equal(list.size,1);
});
