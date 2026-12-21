'use strict';
const {initializeApp}=require('firebase-admin/app');
const {getAuth}=require('firebase-admin/auth');
const {onCall,HttpsError}=require('firebase-functions/v2/https');
initializeApp();
const users=new Set(['user1','user2','user3']);

exports.resetPricingUserPassword=onCall({
  region:'asia-southeast1',
  cors:['https://vinhcuu-stone.github.io'],
  maxInstances:2
},async request=>{
  const token=request.auth?.token;
  if(token?.vcRole!=='admin'||token.vcName!=='admin'){
    throw new HttpsError('permission-denied','Chỉ quản trị viên được đổi mật khẩu người dùng.');
  }
  const authAge=Math.floor(Date.now()/1000)-Number(token.auth_time);
  if(!Number.isFinite(authAge)||authAge<0||authAge>300){
    throw new HttpsError('failed-precondition','Hãy xác nhận lại mật khẩu quản trị.');
  }
  const {username,password}=request.data||{};
  if(!users.has(username)||typeof password!=='string'||password.length<6||password.length>128){
    throw new HttpsError('invalid-argument','Chọn người dùng và nhập mật khẩu dài từ 6 đến 128 ký tự.');
  }
  const auth=getAuth();
  const admin=await auth.getUser(request.auth.uid);
  if(admin.disabled||admin.customClaims?.vcRole!=='admin'||admin.customClaims?.vcName!=='admin'){
    throw new HttpsError('permission-denied','Tài khoản quản trị không còn quyền.');
  }
  const target=await auth.getUserByEmail(username+'@vinhcuu.app');
  if(target.customClaims?.vcRole!=='editor'||target.customClaims?.vcName!==username){
    throw new HttpsError('failed-precondition','Không tìm thấy tài khoản người dùng phù hợp.');
  }
  await auth.updateUser(target.uid,{password});
  await auth.revokeRefreshTokens(target.uid);
  return {updated:true};
});
