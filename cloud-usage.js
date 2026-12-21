(() => {
  const metrics = [['reads','Đọc'], ['writes','Ghi'], ['deletes','Xóa']];
  const number = new Intl.NumberFormat('vi-VN');
  let cache, fetchedAt, pending;
  function render(report, message) {
    const fields=document.getElementById('cloudUsageMetrics');
    const notice=document.getElementById('cloudUsageNotice');
    const time=document.getElementById('cloudUsageTime');
    if(!fields||!notice||!time)return;
    fields.replaceChildren();
    const warnings=[];
    for(const [key,label] of metrics) {
      const row=document.createElement('span');
      const value=report?.[key];
      const valid=Number.isSafeInteger(value?.count) && value.count>=0;
      const limited=Number.isSafeInteger(value?.limit) && value.limit>0;
      row.textContent=label+' '+(valid?number.format(value.count):'—')+(limited?' / '+number.format(value.limit):'');
      fields.append(row);
      const percent=valid && limited ? Math.floor(100*value.count/value.limit) : 0;
      if(percent>=70)warnings.push(label+' '+percent+'%');
    }
    notice.textContent=message || (warnings.length?'Cảnh báo quota · '+warnings.join(', '):'Chưa có chỉ số nào đạt 70% hạn mức.');
    notice.style.color=warnings.length?'var(--red)':'var(--text-muted)';
    time.textContent=report?.updatedAt?'Cập nhật '+new Date(report.updatedAt).toLocaleString('vi-VN')+' · Ngày quota theo giờ Thái Bình Dương':'';
  }
  async function load(){
    const url=globalThis.VC_USAGE_URL;
    if(!url){render(null,'Chưa kết nối Cloud Monitoring cho web dùng chung.');return;}
    const user=globalThis.VCSecurity?.user();
    if(!user){render(null,'Đăng nhập để xem Usage.');return;}
    if(cache?.uid===user.uid && Date.now()-fetchedAt<300000){render(cache.data);return;}
    if(pending)return pending;
    render(null,'Đang lấy Usage…');
    pending=(async()=>{
      const token=await VCSecurity.getIdToken();
      if(!token)throw Error();
      const response=await fetch(url,{headers:{Authorization:'Bearer '+token},cache:'no-store',redirect:'error'});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(!Number.isFinite(Date.parse(data.updatedAt)))throw Error();
      if(VCSecurity.user()?.uid!==user.uid)return;
      cache={uid:user.uid,data};fetchedAt=Date.now();render(data);
    })().catch(()=>render(null,'Chưa lấy được Usage từ Cloud Monitoring.')).finally(()=>pending=null);
    return pending;
  }
  globalThis.VCCloudUsage={load};
})();
