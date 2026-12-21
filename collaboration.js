/* Shared recovery and presence use separate Firebase services. */
(function(root) {
  const fields=['name','code','folder','incoterm','containerType','fees','overrides','itemIds','roundMode','sellRate','buyRate','invoicePct','invoiceFeePct','marketGroup','note','payloadKg','densityKg','extraItems','quoteSpecs'];
  const copy=value=>JSON.parse(JSON.stringify(value));
  const windowMs=30*60*1000, intervalMs=5*60*1000;
  function checkpoints(previous, now) {
    const recent=(previous?.vcVersions||[]).filter(v=>v.at>now-windowMs && v.at<=now);
    if(!previous || recent.some(v=>Math.floor(v.at/intervalMs)===Math.floor(now/intervalMs))) return recent;
    const data=Object.fromEntries(fields.filter(key=>previous[key]!==undefined).map(key=>[key,copy(previous[key])]));
    const next=[...recent,{at:now,revision:previous.vcRev||0,data}].slice(-7);
    if(new TextEncoder().encode(JSON.stringify(next)).length>350000) throw new Error('Lịch sử cảng quá lớn. Hãy xuất JSON trước khi lưu.');
    return next;
  }
  function restore(current, at, now) {
    const version=(current.vcVersions||[]).find(v=>v.at===at && v.at>now-windowMs && v.at<=now);
    if(!version)throw new Error('Phiên bản đã hết thời hạn 30 phút.');
    const result={...current};
    for(const key of fields) delete result[key];
    return Object.assign(result,copy(version.data));
  }
  const colors={admin:'#7c3aed',user1:'#047857',user2:'#2563eb',user3:'#b45309'};
  function onlineUsers(sessions) {
    return [...new Set(Object.values(sessions||{}).flatMap(tabs=>Object.values(tabs||{}).map(tab=>tab.name)))].filter(name=>Object.hasOwn(colors,name)).map(name=>({name,color:colors[name]}));
  }
  function presence(database,user,onUsers) {
    const sessions=database.ref('pricingPresence');
    const connection=database.ref('.info/connected');
    const tab=sessions.child(user.uid).push();
    let closed=false;
    const connected=async snap=>{
      if(!snap.val()||closed)return;
      await tab.onDisconnect().remove();
      if(!closed)await tab.set({name:user.username});
    };
    const update=snap=>onUsers(onlineUsers(snap.val()));
    connection.on('value',connected);
    sessions.on('value',update,()=>onUsers(null));
    return async()=>{closed=true;connection.off('value',connected);sessions.off('value',update);await tab.remove();};
  }
  const api={checkpoints,restore,onlineUsers,presence};
  if(typeof module!=='undefined')module.exports=api;
  else root.VCCollaboration=api;
})(globalThis);
