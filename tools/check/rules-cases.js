// ② Firestore 規則實測（由 rules-test.sh 在模擬器裡跑，不碰正式資料）：REST＋alg:none JWT；Bearer owner＝Admin 跳過規則
// 2026-10-15 收緊時建立：舊規則這 24 項有 13 項是漏洞。改 firestore.rules 一定要先跑這支，新增規則就在 T 裡加案例。
const H=process.env.FIRESTORE_EMULATOR_HOST,P='demo-rt',B=`http://${H}/v1/projects/${P}/databases/(default)/documents`;
const jwt=uid=>{const b=o=>Buffer.from(JSON.stringify(o)).toString('base64url');return b({alg:'none',typ:'JWT'})+'.'+b({iss:'https://securetoken.google.com/'+P,aud:P,sub:uid,user_id:uid,iat:1,exp:9999999999,auth_time:1,firebase:{sign_in_provider:'password'}})+'.'};
const tv=v=>typeof v==='string'?{stringValue:v}:typeof v==='number'?{integerValue:String(v)}:typeof v==='boolean'?{booleanValue:v}:{mapValue:{fields:Object.fromEntries(Object.entries(v).map(([k,x])=>[k,tv(x)]))}};
const F=o=>({fields:Object.fromEntries(Object.entries(o).map(([k,v])=>[k,tv(v)]))});
const enc=p=>p.split('/').map(encodeURIComponent).join('/');
async function call(method,path,uid,body,mask){const h={'Content-Type':'application/json'};h.Authorization=uid==='ADMIN'?'Bearer owner':'Bearer '+jwt(uid);
 const u=B+'/'+enc(path)+(mask?'?'+mask.map(m=>'updateMask.fieldPaths='+encodeURIComponent(m)).join('&'):'');const r=await fetch(u,{method,headers:h,body:body?JSON.stringify(body):undefined});return r.status;}
const seed=async()=>{await call('PATCH','users/pre1','ADMIN',{fields:{permission:{stringValue:'employee'},store:{stringValue:'美德'},preStartUntil:{timestampValue:'2099-01-01T00:00:00Z'}}});await call('PATCH','users/pre2','ADMIN',{fields:{permission:{stringValue:'employee'},store:{stringValue:'美德'},preStartUntil:{timestampValue:'2020-01-01T00:00:00Z'}}});await call('PATCH','storeMemos/m1','ADMIN',F({store:'美德',status:0}));await call('PATCH','cityRecipes/r1','ADMIN',F({x:'1'}));await call('PATCH','gb_orders/o1','ADMIN',F({store:'x'}));await call('PATCH','users/emp1/notifications/n1','ADMIN',F({title:'t',read:false}));for(const [uid,perm,store] of [['emp1','employee','美德'],['mgr1','manager','美德'],['mgr2','manager','錦花'],['own1','owner','美德']])await call('PATCH',`users/${uid}`,'ADMIN',F({permission:perm,store,empName:uid}));await call('PATCH','users/emp2','ADMIN',F({permission:'employee',store:'美德',empName:'emp2'}));await call('PATCH','users/tr1','ADMIN',F({permission:'employee',store:'美德',empName:'tr1',pendingStore:'錦花',transferDate:'2026-01-01'}));
 await call('PATCH','employees/員工甲/leaveLog/2026-10','ADMIN',F({x:'1'}));await call('PATCH','settings/holidays/years/2026','ADMIN',F({x:'1'}));
 await call('PATCH','settings/globalConfig','ADMIN',F({stores:'美德',clockIn:{geo:{lat:'1'},tolByStore:{美德:5}}}));
 await call('PATCH','salaryAck/emp1_2026-09','ADMIN',F({m:'1'}));await call('PATCH','salaryAck/mgr1_2026-09','ADMIN',F({m:'1'}));await call('PATCH','todos/t1','ADMIN',F({x:'1'}));await call('PATCH','stores/美德/attRelease/2026-10','ADMIN',F({names:{x:{by:'s'}}}));await call('PATCH','stores/美德/attendance/a1','ADMIN',F({x:'1'}));
 await call('PATCH','salaryEditLog/美德__2026-10','ADMIN',F({store:'美德',month:'2026-10'}));await call('PATCH','salaryEditLog/錦花__2026-10','ADMIN',F({store:'錦花',month:'2026-10'}));};
// 聖誕歡樂抽 promo_*（2026-11-29）
const seedPromo=async()=>{for(const [p,o] of [['promo_campaigns/x26',{storeName:'美德',status:'active'}],['promo_tickets/x26_0001',{campaignId:'x26',storeName:'美德',userId:'U1',ticketNo:1}],['promo_users/x26_U1',{campaignId:'x26',storeName:'美德',userId:'U1',displayName:'客人'}],['promo_cards/AAAABBBBCCCCDDDD',{campaignId:'x26',storeName:'美德',status:'unused'}],['promo_wins/x26_000',{campaignId:'x26',storeName:'美德',userId:'U1'}],['promo_settings/current',{campaignId:'x26'}],['promo_grp/g1',{at:1}],['promo_daily/x26_2026-12-01',{campaignId:'x26',storeName:'美德',date:'2026-12-01',enteredBy:'mgr1'}],['promo_phones/x26_U1',{campaignId:'x26',storeName:'美德',userId:'U1',phone:'0912345678'}]])await call('PATCH',p,'ADMIN',F(o));};
async function q(uid,coll,filters){const h={'Content-Type':'application/json'};if(uid)h.Authorization='Bearer '+jwt(uid);
 const where=filters.length?{compositeFilter:{op:'AND',filters:filters.map(([f,v])=>({fieldFilter:{field:{fieldPath:f},op:'EQUAL',value:tv(v)}}))}}:undefined;
 const r=await fetch(B+':runQuery',{method:'POST',headers:h,body:JSON.stringify({structuredQuery:{from:[{collectionId:coll}],...(where?{where}:{})}})});return r.status;}
const QT=[ // [說明, uid, collection, 篩選, 預期通過?]
 ['promo 店長查本店摸彩券(帶storeName)','mgr1','promo_tickets',[['campaignId','x26'],['storeName','美德']],true],
 ['promo 店長查摸彩券不帶storeName','mgr1','promo_tickets',[['campaignId','x26']],false],
 ['promo 別店店長查美德摸彩券','mgr2','promo_tickets',[['campaignId','x26'],['storeName','美德']],false],
 ['promo 員工查摸彩券','emp1','promo_tickets',[['campaignId','x26'],['storeName','美德']],false],
 ['promo 加盟主查全部參加者','own1','promo_users',[['campaignId','x26']],true],
 ['promo 加盟主查卡片代碼','own1','promo_cards',[['campaignId','x26']],true],
 ['promo 店長查卡片代碼','mgr1','promo_cards',[['campaignId','x26'],['storeName','美德']],false],
 ['promo 未登入查得獎名單',null,'promo_wins',[['campaignId','x26']],false],
 ['promo 店長查本店立即獎紀錄','mgr1','promo_instant_draws',[['campaignId','x26'],['storeName','美德']],true],
 ['promo 員工查立即獎紀錄','emp1','promo_instant_draws',[['campaignId','x26'],['storeName','美德']],false],
];
const T=[ // [說明, method, path, uid, body, mask, 預期通過?]
 ['promo 未登入讀活動代號','GET','promo_settings/current',null,null,null,true],
 ['promo 未登入讀防洗版紀錄','GET','promo_grp/g1',null,null,null,false],
 ['promo 員工讀活動','GET','promo_campaigns/x26','emp1',null,null,false],
 ['promo 店長讀本店活動','GET','promo_campaigns/x26','mgr1',null,null,true],
 ['promo 別店店長讀活動','GET','promo_campaigns/x26','mgr2',null,null,false],
 ['promo 加盟主改活動(只能走函式)','PATCH','promo_campaigns/x26','own1',F({storeName:'美德',status:'drawn'}),null,false],
 ['promo 店長讀卡片代碼','GET','promo_cards/AAAABBBBCCCCDDDD','mgr1',null,null,false],
 ['promo 員工讀卡片代碼','GET','promo_cards/AAAABBBBCCCCDDDD','emp1',null,null,false],
 ['promo 加盟主讀卡片代碼','GET','promo_cards/AAAABBBBCCCCDDDD','own1',null,null,true],
 ['promo 加盟主自己把卡改成已用','PATCH','promo_cards/AAAABBBBCCCCDDDD','own1',F({status:'used'}),null,false],
 ['promo 員工偽造摸彩券','PATCH','promo_tickets/x26_0099','emp1',F({campaignId:'x26',storeName:'美德',userId:'emp1'}),null,false],
 ['promo 店長偽造摸彩券','PATCH','promo_tickets/x26_0099','mgr1',F({campaignId:'x26',storeName:'美德',userId:'mgr1'}),null,false],
 ['promo 店長改得獎紀錄','PATCH','promo_wins/x26_000','mgr1',F({campaignId:'x26',storeName:'美德',userId:'mgr1'}),null,false],
 ['promo 店長讀得獎紀錄','GET','promo_wins/x26_000','mgr1',null,null,true],
 ['promo 員工讀參加者','GET','promo_users/x26_U1','emp1',null,null,false],
 ['promo 加盟主直接讀電話（只能走函式）','GET','promo_phones/x26_U1','own1',null,null,false],
 ['promo 店長直接讀電話','GET','promo_phones/x26_U1','mgr1',null,null,false],
 ['promo 員工直接讀電話','GET','promo_phones/x26_U1','emp1',null,null,false],
 ['promo 員工寫電話','PATCH','promo_phones/x26_U9','emp1',F({campaignId:'x26',storeName:'美德',userId:'U9',phone:'0900000000'}),null,false],
 ['promo 店長填本店每日對帳','PATCH','promo_daily/x26_2026-12-02','mgr1',F({campaignId:'x26',storeName:'美德',date:'2026-12-02',enteredBy:'mgr1',cardsGiven:10}),null,true],
 ['promo 店長代別人名義填對帳','PATCH','promo_daily/x26_2026-12-03','mgr1',F({campaignId:'x26',storeName:'美德',date:'2026-12-03',enteredBy:'own1'}),null,false],
 ['promo 別店店長填美德對帳','PATCH','promo_daily/x26_2026-12-04','mgr2',F({campaignId:'x26',storeName:'美德',date:'2026-12-04',enteredBy:'mgr2'}),null,false],
 ['promo 店長填對帳但文件編號不符','PATCH','promo_daily/x26_2026-12-09','mgr1',F({campaignId:'x26',storeName:'美德',date:'2026-12-05',enteredBy:'mgr1'}),null,false],
 ['promo 員工填對帳','PATCH','promo_daily/x26_2026-12-06','emp1',F({campaignId:'x26',storeName:'美德',date:'2026-12-06',enteredBy:'emp1'}),null,false],
 ['promo 店長刪對帳','DELETE','promo_daily/x26_2026-12-01','mgr1',null,null,false],

 ['到職前讀門市備忘','GET','storeMemos/m1','pre1',null,null,false],
 ['到職後讀門市備忘','GET','storeMemos/m1','pre2',null,null,true],
 ['現有員工讀門市備忘','GET','storeMemos/m1','emp1',null,null,true],
 ['到職前讀CITY手順','GET','cityRecipes/r1','pre1',null,null,false],
 ['現有員工讀CITY手順','GET','cityRecipes/r1','emp1',null,null,true],
 ['到職前讀團購顧客','GET','gb_customers/c1','pre1',null,null,false],
 ['到職前送補登','PATCH','stores/美德/attendanceRequests/q1','pre1',F({x:'1'}),null,false],
 ['到職後送補登','PATCH','stores/美德/attendanceRequests/q2','pre2',F({x:'1'}),null,true],
 ['到職前送劃休','PATCH','stores/美德/leaveRequests/l1','pre1',F({x:'1'}),null,true],
 ['到職前自己拿掉標記','PATCH','users/pre1','pre1',F({preStartUntil:'x'}),['preStartUntil'],false],
 ['員工讀自己的通知','GET','users/emp1/notifications/n1','emp1',null,null,true],
 ['員工讀別人的通知','GET','users/emp1/notifications/n1','mgr1',null,null,false],
 ['加盟主讀別人的通知','GET','users/emp1/notifications/n1','own1',null,null,false],
 ['員工把通知標已讀','PATCH','users/emp1/notifications/n1','emp1',F({read:true}),['read'],true],
 ['員工改通知內容','PATCH','users/emp1/notifications/n1','emp1',F({title:'x'}),['title'],false],
 ['員工自己新增通知','PATCH','users/emp1/notifications/n2','emp1',F({title:'x'}),null,false],
 ['員工讀別人補休帳本','GET','employees/員工甲/leaveLog/2026-10','emp1',null,null,true],
 ['員工改別人補休帳本','PATCH','employees/員工甲/leaveLog/2026-10','emp1',F({x:'2'}),null,false],
 ['員工幫自己新增補休','PATCH','employees/emp1/leaveLog/2026-10','emp1',F({x:'2'}),null,false],
 ['員工刪特休批次','DELETE','employees/員工甲/leaveLog/2026-10','emp1',null,null,false],
 ['員工改員工根文件','PATCH','employees/員工甲','emp1',F({x:'2'}),null,false],
 ['店長改補休帳本','PATCH','employees/員工甲/leaveLog/2026-10','mgr1',F({x:'3'}),null,true],
 ['員工讀國定假日','GET','settings/holidays/years/2026','emp1',null,null,true],
 ['員工改國定假日','PATCH','settings/holidays/years/2026','emp1',F({x:'2'}),null,false],
 ['店長改國定假日','PATCH','settings/holidays/years/2026','mgr1',F({x:'2'}),null,false],
 ['加盟主改國定假日','PATCH','settings/holidays/years/2026','own1',F({x:'2'}),null,true],
 ['店長改本店打卡容許分鐘','PATCH','settings/globalConfig','mgr1',F({clockIn:{geo:{lat:'1'},tolByStore:{美德:8}}}),['clockIn.tolByStore.`美德`'],true],
 ['店長改打卡座標','PATCH','settings/globalConfig','mgr1',F({clockIn:{geo:{lat:'9'}}}),['clockIn.geo'],false],
 ['店長改門市清單','PATCH','settings/globalConfig','mgr1',F({stores:'X'}),['stores'],false],
 ['員工改打卡容許分鐘','PATCH','settings/globalConfig','emp1',F({clockIn:{geo:{lat:'1'},tolByStore:{美德:9}}}),['clockIn.tolByStore.`美德`'],false],
 ['員工自己開放出勤表','PATCH','stores/美德/attRelease/2026-11','emp1',F({names:{emp1:{by:'x'}}}),null,false],
 ['員工刪開放紀錄','DELETE','stores/美德/attRelease/2026-10','emp1',null,null,false],
 ['員工讀開放狀態','GET','stores/美德/attRelease/2026-10','emp1',null,null,true],
 ['未登入讀開放狀態','GET','stores/美德/attRelease/2026-10',null,null,null,false],
 ['店長開放本店','PATCH','stores/美德/attRelease/2026-11','mgr1',F({names:{emp1:{by:'m'}}}),null,true],
 ['店長開放別店','PATCH','stores/錦花/attRelease/2026-11','mgr1',F({names:{emp1:{by:'m'}}}),null,false],
 ['加盟主開放別店','PATCH','stores/錦花/attRelease/2026-11','own1',F({names:{emp1:{by:'o'}}}),null,true],
 ['員工照常讀本店打卡','GET','stores/美德/attendance/a1','emp1',null,null,true],
 ['員工簽自己的薪資','PATCH','salaryAck/emp1_2026-10','emp1',F({s:'1'}),null,true],
 ['員工讀自己的簽收','GET','salaryAck/emp1_2026-09','emp1',null,null,true],
 ['員工讀別人的簽收','GET','salaryAck/mgr1_2026-09','emp1',null,null,false],
 ['員工幫別人簽收','PATCH','salaryAck/mgr1_2026-10','emp1',F({s:'1'}),null,false],
 ['員工 id 前綴騙（emp1x_）','PATCH','salaryAck/emp1x_2026-10','emp1',F({s:'1'}),null,false],
 ['店長讀別人簽收','GET','salaryAck/emp1_2026-09','mgr1',null,null,true],
 ['員工讀別人簽名','GET','salaryAckSig/mgr1_2026-09','emp1',null,null,false],
 ['員工刪自己的簽收','DELETE','salaryAck/emp1_2026-09','emp1',null,null,false],
 ['catch-all 其他照舊：員工寫待辦勾選','PATCH','todos/t1','emp1',F({x:'2'}),null,true],
 ['加盟主讀別店薪資修改紀錄','GET','salaryEditLog/錦花__2026-10','own1',null,null,true],
 ['店長讀本店薪資修改紀錄','GET','salaryEditLog/美德__2026-10','mgr1',null,null,true],
 ['店長讀別店薪資修改紀錄','GET','salaryEditLog/錦花__2026-10','mgr1',null,null,false],
 ['店長讀還沒有紀錄的月份','GET','salaryEditLog/美德__2025-01','mgr1',null,null,true],
 ['員工讀還沒有紀錄的月份','GET','salaryEditLog/美德__2025-01','emp1',null,null,false],
 ['員工讀薪資修改紀錄','GET','salaryEditLog/美德__2026-10','emp1',null,null,false],
 ['店長竄改本店薪資修改紀錄','PATCH','salaryEditLog/美德__2026-10','mgr1',F({store:'美德',items:'x'}),null,false],
 ['加盟主竄改薪資修改紀錄','PATCH','salaryEditLog/錦花__2026-10','own1',F({store:'錦花'}),null,false],
 ['加盟主刪薪資修改紀錄','DELETE','salaryEditLog/美德__2026-10','own1',null,null,false],
 ['員工偽造新的薪資修改紀錄','PATCH','salaryEditLog/美德__2026-11','emp1',F({store:'美德'}),null,false],
 ['未登入讀薪資修改紀錄','GET','salaryEditLog/美德__2026-10',null,null,null,false],
 ['未登入讀帳本','GET','employees/員工甲/leaveLog/2026-10',null,null,null,false],
 // 改門市／職稱（2026-12-07 Codex 審查發現：本人可自設 pendingStore 再套用、店長可改自己的門市 → 繞過所有 myStore() 規則）
 ['員工自己設預定調店','PATCH','users/emp1','emp1',F({pendingStore:'錦花'}),['pendingStore'],false],
 ['員工直接改自己門市','PATCH','users/emp1','emp1',F({store:'錦花'}),['store'],false],
 ['員工自己設預定職稱','PATCH','users/emp1','emp1',F({pendingRole:'店長'}),['pendingRole'],false],
 ['員工套用店長排好的調店','PATCH','users/tr1','tr1',F({store:'錦花'}),['store','pendingStore','transferDate'],true],
 ['員工套用時改成別家店','PATCH','users/tr1','tr1',F({store:'聯鑫'}),['store','pendingStore','transferDate'],false],
 ['員工套用時改預定門市','PATCH','users/tr1','tr1',F({store:'聯鑫',pendingStore:'聯鑫'}),['store','pendingStore'],false],
 ['員工改自己常用功能','PATCH','users/emp1','emp1',F({homeFavs:{me:'x'}}),['homeFavs'],true],
 ['店長改自己門市','PATCH','users/mgr1','mgr1',F({store:'錦花'}),['store'],false],
 ['店長幫自己設預定調店','PATCH','users/mgr1','mgr1',F({pendingStore:'錦花',transferDate:'2026-12-31'}),['pendingStore','transferDate'],false],
 ['店長改自己職稱','PATCH','users/mgr1','mgr1',F({role:'加盟主'}),['role'],false],
 ['店長排本店員工調去別店','PATCH','users/emp2','mgr1',F({pendingStore:'錦花',transferDate:'2026-12-31'}),['pendingStore','transferDate'],true],
 ['店長直接把本店員工調去別店','PATCH','users/emp2','mgr1',F({store:'錦花'}),['store'],true],
 ['店長把別店員工改到第三家店','PATCH','users/emp1','mgr2',F({store:'聯鑫'}),['store'],false],
 ['店長改自己常用功能','PATCH','users/mgr1','mgr1',F({homeFavs:{me:'x'}}),['homeFavs'],true],
 // 選單點擊統計 featureUsage（2026-12-07）
 ['員工寫自己的點擊統計','PATCH','featureUsage/emp1_2026-12','emp1',F({uid:'emp1',ym:'2026-12',counts:{home:1},last:{home:'x'}}),null,true],
 ['員工寫別人的點擊統計','PATCH','featureUsage/mgr1_2026-12','emp1',F({uid:'mgr1',ym:'2026-12',counts:{home:1},last:{home:'x'}}),null,false],
 ['員工冒名（uid 填別人）','PATCH','featureUsage/emp1_2026-12','emp1',F({uid:'mgr1',ym:'2026-12',counts:{home:1},last:{}}),null,false],
 ['員工 id 前綴騙（emp1x_）','PATCH','featureUsage/emp1x_2026-12','emp1',F({uid:'emp1',ym:'2026-12',counts:{home:1},last:{}}),null,false],
 ['員工多塞欄位','PATCH','featureUsage/emp1_2026-11','emp1',F({uid:'emp1',ym:'2026-11',counts:{},last:{},permission:'admin'}),null,false],
 ['員工塞超過 60 個功能','PATCH','featureUsage/emp1_2026-10','emp1',F({uid:'emp1',ym:'2026-10',counts:{f0:1,f1:1,f2:1,f3:1,f4:1,f5:1,f6:1,f7:1,f8:1,f9:1,f10:1,f11:1,f12:1,f13:1,f14:1,f15:1,f16:1,f17:1,f18:1,f19:1,f20:1,f21:1,f22:1,f23:1,f24:1,f25:1,f26:1,f27:1,f28:1,f29:1,f30:1,f31:1,f32:1,f33:1,f34:1,f35:1,f36:1,f37:1,f38:1,f39:1,f40:1,f41:1,f42:1,f43:1,f44:1,f45:1,f46:1,f47:1,f48:1,f49:1,f50:1,f51:1,f52:1,f53:1,f54:1,f55:1,f56:1,f57:1,f58:1,f59:1,f60:1},last:{}}),null,false],
 ['員工自填姓名門市','PATCH','featureUsage/emp1_2026-09','emp1',F({uid:'emp1',ym:'2026-09',counts:{},last:{},empName:'mgr1'}),null,false],
 ['員工讀自己的點擊統計','GET','featureUsage/emp1_2026-12','emp1',null,null,false],
 ['店長讀員工點擊統計','GET','featureUsage/emp1_2026-12','mgr1',null,null,false],
 ['加盟主讀員工點擊統計','GET','featureUsage/emp1_2026-12','own1',null,null,true],
 ['員工刪點擊統計','DELETE','featureUsage/emp1_2026-12','emp1',null,null,false],
 ['未登入寫點擊統計','PATCH','featureUsage/x_2026-12',null,null,null,false],
 // 門市薪資（2026-12-07 收緊：店長只能讀本店，跨店支援成本改走 getSupportInSalary）
 ['店長讀本店薪資','GET','stores/美德/salary/2026-10','mgr1',null,null,true],
 ['店長讀別店薪資','GET','stores/錦花/salary/2026-10','mgr1',null,null,false],
 ['店長列出別店整個薪資集合','GET','stores/錦花/salary','mgr1',null,null,false],
 ['加盟主讀別店薪資','GET','stores/錦花/salary/2026-10','own1',null,null,true],
 ['員工讀本店薪資','GET','stores/美德/salary/2026-10','emp1',null,null,false],
 ['未登入讀薪資','GET','stores/美德/salary/2026-10',null,null,null,false],
 ['店長改別店薪資','PATCH','stores/錦花/salary/2026-10','mgr1',F({status:'draft'}),null,false],
 ['店長改本店薪資','PATCH','stores/美德/salary/2026-10','mgr1',F({status:'draft'}),null,true],
];
(async()=>{await seed();await seedPromo();let fail=0;
 for(const [d,u,c,f,exp] of QT){const st=await q(u,c,f);const ok=st<300;const pass=ok===exp;if(!pass)fail++;console.log(pass?'✅':'❌',d,'→',ok?'允許':'拒絕',`(${st})`);}
 for(const [d,m,p,u,b,mask,exp] of T){let st;if(u===null){const r=await fetch(B+'/'+enc(p));st=r.status}else st=await call(m,p,u,b,mask);const ok=st<300||st===404; /* 404＝規則放行、只是文件不存在 */const pass=ok===exp;if(!pass)fail++;console.log(pass?'✅':'❌',d,'→',ok?'允許':'拒絕',`(${st})`);}
 console.log(fail?`${fail} 項不符`:'全部符合');process.exit(fail?1:0);})();
