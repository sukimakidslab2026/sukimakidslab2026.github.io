// 管理画面の「運用」の画面の処理：景品の発送と個人情報の削除（#shipping）・お知らせ（#notices）・システムの状態（#system）・メニューの「いま対応が必要なこと」。
// 開催結果のまとめ（#report）は admin/report.js。
// admin/app.js より先に読み込みます。ここでは関数を定義するだけで、$ や db などは、app.js のものを、呼ばれたときに使います。
// app.js の最後で AdminOps.init() が呼ばれ、画面を切り替えるたびに AdminOps.show(画面の名前) が呼ばれます。
"use strict";
window.AdminOps=(function(){
 const DAY=86400000;
 const LIMIT_DAYS=60,SOON_DAYS=50;   // 規約（survey/privacy.html）：景品を発送してから60日以内に削除する。50日をすぎたら「期限が近い」
 const SQL_FILE="sql/update_2026-12-23.sql";
 const SQL_HINT=`この画面を使うには、先に、SupabaseのSQL Editorで、${SQL_FILE} の全体を貼り付けて、Run を押してください（手順は、運用マニュアルの「SQLを実行する」）。`;
 const needsSql=e=>{const m=String(e&&e.message||e||"");return !!e&&(e.code==="PGRST202"||e.code==="PGRST205"||e.code==="42P01"||e.code==="42883"||/schema cache|does not exist|Could not find/.test(m));};
 const errText=e=>needsSql(e)?SQL_HINT:String(e&&e.message||e||"原因不明のエラー");
 const jst=(v,o)=>new Date(v).toLocaleString("ja-JP",{timeZone:"Asia/Tokyo",...o});
 const jstMD=v=>jst(v,{month:"numeric",day:"numeric"});
 const jstMDHM=v=>jst(v,{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
 const jstYMD=v=>new Date(new Date(v).getTime()+9*3600000).toISOString().slice(0,10);
 const ymdLabel=v=>{const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(v||"");return m?`${m[1]}年${+m[2]}月${+m[3]}日`:"";};
 const agoText=ms=>{const m=Math.floor(ms/60000);if(m<1)return "1分以内";if(m<60)return `${m}分前`;const h=Math.floor(m/60);if(h<48)return `${h}時間前`;return `${Math.floor(h/24)}日前`;};
 const timers={};
 // 結果を、その画面の上に、数秒だけ出す（画面ごとに、別の場所：app.js の notify は、集計の画面の中にあるため）
 function flash(id,text,isError=false){
  const el=$(id);el.textContent=text;el.hidden=false;el.classList.toggle("error",isError);
  clearTimeout(timers[id]);timers[id]=setTimeout(()=>{el.hidden=true;},isError?14000:8000);
 }
 const setLine=(id,text,isError=false)=>{const el=$(id);el.textContent=text;el.classList.toggle("error",isError);};
 const tick=(on,text)=>`<span class="ok-mark ${on?"is-ok":"is-ng"}">${on?"○":"×"}</span> ${text}`;

 // ====================================================================================================
 // 景品の発送と個人情報の削除
 // ====================================================================================================
 const ship={rows:[],policy:null,savedPolicy:"",sel:new Set(),visible:[],shown:false,busy:false,loaded:false,loading:false};
 const FILTERS=[["all","すべて"],["pending","未発送"],["shipped","発送済み（個人情報が残っている）"],["soon","削除の期限が近い（発送から50日以上）"],["overdue","削除の期限を過ぎた（発送から60日以上）"],["erased","削除済み"]];
 const stateOf=r=>r.erased?"erased":r.shipped_at?"shipped":"pending";
 const daysSince=r=>Math.floor((Date.now()-new Date(r.shipped_at).getTime())/DAY);
 const isSoon=r=>stateOf(r)==="shipped"&&daysSince(r)>=SOON_DAYS;
 const isOverdue=r=>stateOf(r)==="shipped"&&daysSince(r)>=LIMIT_DAYS;
 const rowOf=id=>ship.rows.find(r=>r.id===id);
 const RANK={pending:0,shipped:1,erased:2};
 function compareRows(a,b){
  const sa=stateOf(a),sb=stateOf(b);
  if(sa!==sb)return RANK[sa]-RANK[sb];
  if(sa==="pending")return new Date(a.created_at)-new Date(b.created_at)||a.id.localeCompare(b.id);   // 発送する順（古い申し込みから）
  if(sa==="shipped")return new Date(a.shipped_at)-new Date(b.shipped_at)||a.id.localeCompare(b.id);     // 期限が近い順
  return new Date(b.erased_at||0)-new Date(a.erased_at||0)||a.id.localeCompare(b.id);
 }
 function matchesFilter(r,f){
  if(f==="pending")return stateOf(r)==="pending";
  if(f==="shipped")return stateOf(r)==="shipped";
  if(f==="soon")return isSoon(r);
  if(f==="overdue")return isOverdue(r);
  if(f==="erased")return r.erased;
  return true;
 }
 function filteredShip(){
  const f=$("shipFilter").value||"all",q=$("shipSearch").value.trim().toUpperCase(),withEx=$("shipShowExcluded").checked;
  return ship.rows.filter(r=>(withEx||!r.excluded)&&matchesFilter(r,f)&&(!q||r.id.toUpperCase().includes(q))).sort(compareRows);
 }
 async function loadShipping(silent=false){
  if(ship.loading)return;
  ship.loading=true;
  if(!silent)setLine("shipStatus","読み込み中…");
  try{
   const [ships,status,svs,ex,pol]=await Promise.all([
    fetchAll(()=>db.from("prize_shipping").select("*").order("created_at").order("participant_id")),
    fetchAll(()=>db.from("prize_status").select("*").order("participant_id")),
    fetchAll(()=>db.from("survey_responses").select("participant_id,prize_requested,prize_sets,submitted_at").order("participant_id")),
    freshExclusions(),
    db.rpc("admin_prize_policy")
   ]);
   if(pol.error)throw pol.error;
   const answers=new Map(svs.map(x=>[x.participant_id,x])),stat=new Map(status.map(x=>[x.participant_id,x])),have=new Set(ships.map(x=>x.participant_id));
   ship.rows=ships.map(x=>{const st=stat.get(x.participant_id)||{};return {id:x.participant_id,created_at:x.created_at,name:x.recipient_name||"",postal:x.postal_code||"",address:x.address||"",phone:x.phone||"",email:x.email||"",note:x.admin_note||"",sets:prizeSetsOf(answers.get(x.participant_id)),shipped_at:st.shipped_at||null,erased:false,excluded:ex.has(x.participant_id)};});
   for(const st of status)if(st.erased_at&&!have.has(st.participant_id))ship.rows.push({id:st.participant_id,created_at:(answers.get(st.participant_id)||{}).submitted_at||st.updated_at,erased:true,erased_at:st.erased_at,shipped_at:st.shipped_at||null,sets:prizeSetsOf(answers.get(st.participant_id)),excluded:ex.has(st.participant_id)});
   ship.policy=pol.data||{};ship.loaded=true;
   $("shipMain").hidden=false;
   renderShipSummary();renderPolicy(true);renderShipTable();
   setLine("shipStatus",`最終更新：${new Date().toLocaleString("ja-JP")}`);
  }catch(error){
   console.error(error);
   $("shipMain").hidden=!ship.loaded;
   setLine("shipStatus",`読み込めませんでした：${errText(error)}`,true);
  }finally{ship.loading=false;}
 }
 function renderShipSummary(){
  const live=ship.rows.filter(r=>!r.excluded);
  const n=f=>live.filter(r=>matchesFilter(r,f)).length;
  const pendingSets=live.filter(r=>stateOf(r)==="pending").reduce((t,r)=>t+r.sets,0);
  const card=(label,value,small,cls)=>`<div class="card${cls?` ${cls}`:""}"><span>${label}</span><strong>${value}</strong>${small?`<small>${small}</small>`:""}</div>`;
  const overdue=n("overdue"),soon=n("soon")-overdue;
  $("shipSummary").innerHTML=card("未発送",n("pending"),pendingSets?`送る景品 ${pendingSets}セット`:"")
   +card("発送済み（個人情報が残っている）",n("shipped"))
   +card("削除の期限が近い",soon,"発送から50〜59日",soon?"is-warn":"")
   +card("削除の期限を過ぎた",overdue,"発送から60日以上",overdue?"is-alert":"")
   +card("削除済み",n("erased"));
 }
 // ---- 受け付け終了日と自動削除の設定 ----
 const policyInputs=()=>({end:$("shipEndDate").value||"",days:$("shipEraseDays").value.trim(),deadline:$("shipEraseDeadline").value||""});
 const policyKey=v=>`${v.end}|${v.days}|${v.deadline}`;
 const savedPolicyInputs=()=>{const p=ship.policy||{};return {end:p.survey_end_date||"",days:p.pii_erase_days==null?"":String(p.pii_erase_days),deadline:p.pii_erase_deadline||""};};
 function renderPolicy(resetInputs){
  const p=ship.policy||{},saved=savedPolicyInputs();
  if(resetInputs){$("shipEndDate").value=saved.end;$("shipEraseDays").value=saved.days;$("shipEraseDeadline").value=saved.deadline;ship.savedPolicy=policyKey(saved);}
  const lines=[];
  if(p.survey_close_at){
   const closed=Date.now()>=new Date(p.survey_close_at).getTime();
   lines.push(closed?`アンケートの受け付けは、${ymdLabel(p.survey_end_date)}の 23:59:59 で、終了しました。`:`アンケートの受け付けは、${ymdLabel(p.survey_end_date)}の 23:59:59 までです（あと${Math.max(1,Math.ceil((new Date(p.survey_close_at).getTime()-Date.now())/DAY))}日）。`);
  }else lines.push("アンケートの受け付け終了日は、決めていません（いつまでも受け付けます）。");
  lines.push(p.pii_erase_days?`発送済みにしてから${p.pii_erase_days}日たった発送先は、自動で削除します。`:"発送済みにしてからの日数による、自動の削除は、していません。");
  lines.push(p.pii_erase_deadline?`最終期限：${ymdLabel(p.pii_erase_deadline)}の 0:00 に、残っているすべての発送先を、自動で削除します。`:"最終期限は、決めていません。");
  $("shipPolicyNow").innerHTML=lines.map(esc).join("<br>");
  syncPolicyButtons();
 }
 const policyDirty=()=>ship.loaded&&policyKey(policyInputs())!==ship.savedPolicy;
 function syncPolicyButtons(){const d=policyDirty();$("shipPolicySave").disabled=!d||ship.busy;$("shipPolicyReset").disabled=!d||ship.busy;}
 const POLICY_ERRORS={"invalid survey end date":"受け付け終了日の形が正しくありません。","invalid erase days":"日数は、1〜365の数にしてください。","invalid erase deadline":"最終期限の形が正しくありません。","invalid policy order":"最終期限は、受け付け終了日より後の日付にしてください（受け付け終了日も、決めてください）。"};
 async function savePolicy(confirmErase){
  const v=policyInputs();
  if(v.days&&!/^\d{1,3}$/.test(v.days))return setLine("shipPolicyStatus","日数は、1〜365の数で入れてください。",true);
  if(v.days&&(Number(v.days)<1||Number(v.days)>365))return setLine("shipPolicyStatus","日数は、1〜365の数で入れてください。",true);
  if(v.deadline&&(!v.end||v.end>=v.deadline))return setLine("shipPolicyStatus",POLICY_ERRORS["invalid policy order"],true);
  ship.busy=true;syncPolicyButtons();setLine("shipPolicyStatus","保存しています…");
  const {data,error}=await db.rpc("admin_set_prize_policy",{p_survey_end_date:v.end||null,p_pii_erase_days:v.days?Number(v.days):null,p_pii_erase_deadline:v.deadline||null,p_confirm_erase:!!confirmErase});
  ship.busy=false;
  if(error){
   syncPolicyButtons();
   if(String(error.message)==="erase would run"){
    let d={};try{d=JSON.parse(error.details||"{}");}catch(e){/* 件数が読めなくても、確認は出す */}
    return askPolicyErase(Number(d.n)||0,Number(d.unshipped)||0);
   }
   console.error(error);
   return setLine("shipPolicyStatus",`保存できませんでした：${POLICY_ERRORS[error.message]||errText(error)}`,true);
  }
  ship.policy=data||{};renderPolicy(true);
  setLine("shipPolicyStatus",`保存しました（${new Date().toLocaleString("ja-JP")}）。`);
  await loadShipping(true);
 }
 function askPolicyErase(n,unshipped){
  $("policyEraseBody").innerHTML=`<p>この設定で保存すると、<strong>いますぐ、${n}件</strong>の発送先（氏名・住所・電話番号・メールアドレス）が、削除されます（<strong>元に戻せません</strong>）。</p>`
   +(unshipped?`<p class="notice error"><strong>まだ発送していないものが ${unshipped}件 含まれます。</strong>削除すると、住所が分からなくなり、景品を送れなくなります。</p>`:"")
   +`<p>日付や日数を、間違えていないか、もう一度、確かめてください。</p>`;
  $("policyEraseSure").checked=false;$("policyEraseOk").disabled=true;
  const dlg=$("policyEraseDialog");dlg.returnValue="";
  if(typeof dlg.showModal==="function")dlg.showModal();
  else if(confirm(`この設定で保存すると、いますぐ ${n}件 の発送先が削除されます（まだ発送していないもの ${unshipped}件）。元に戻せません。よろしいですか？`))savePolicy(true);
 }
 // ---- 一覧 ----
 const BLANK="<span class=\"muted\">—</span>";
 function stateCell(r){
  if(r.erased)return `<span class="state is-erased">削除済み</span><small>${esc(jstMD(r.erased_at))}</small>`;
  if(r.shipped_at)return `<span class="state is-shipped">発送済み</span><small>${esc(jstMD(r.shipped_at))}</small>`;
  return `<span class="state is-pending">未発送</span>`;
 }
 function dueCell(r){
  if(r.erased)return BLANK;
  const p=ship.policy||{};
  if(!r.shipped_at){return p.pii_erase_deadline?`<small>最終期限 ${esc(jstMD(`${p.pii_erase_deadline}T00:00:00+09:00`))}</small>`:BLANK;}
  const t=new Date(r.shipped_at).getTime(),d=daysSince(r),limit=t+LIMIT_DAYS*DAY;
  const auto=p.pii_erase_days?t+Number(p.pii_erase_days)*DAY:null;
  const flag=isOverdue(r)?`<span class="state is-late">期限を過ぎた</span>`:isSoon(r)?`<span class="state is-soon">期限が近い</span>`:"";
  return `${flag}<small>発送から${d}日目<br>規約の期限：${esc(jstMD(limit))}${auto?`<br>自動削除：${esc(jstMD(auto))}`:""}</small>`;
 }
 function renderShipTable(){
  const list=filteredShip(),pii=ship.shown;
  ship.visible=list.filter(r=>!r.erased).map(r=>r.id);pruneSelection(ship.sel,ship.visible);
  $("shipCount").textContent=`${list.length}件`;
  $("shipHead").innerHTML=`<tr><th class="sel"><label class="selcell"><input type="checkbox" id="shipAll" aria-label="表示中の発送先を、すべて選択"></label></th><th>申し込み日時</th><th>参加者ID</th><th>セット数</th><th>状態</th><th>削除の目安</th>`
   +(pii?`<th>氏名</th><th>郵便番号</th><th>住所</th><th>電話番号</th><th>メールアドレス</th><th>メモ</th>`:`<th>氏名・住所など（個人情報）</th>`)+`<th>操作</th></tr>`;
  const cols=pii?6:1;
  $("shipRows").innerHTML=list.map(r=>{
   const cls=[r.excluded?"excluded":"",isOverdue(r)?"is-late":""].filter(Boolean).join(" ");
   const pick=r.erased?`<td class="sel"></td>`:`<td class="sel"><label class="selcell"><input type="checkbox" data-pick="${esc(r.id)}" aria-label="参加者 ${esc(r.id)} を選択"${ship.sel.has(r.id)?" checked":""}></label></td>`;
   const piiCells=r.erased?`<td colspan="${cols}" class="muted">削除しました（${esc(jstMDHM(r.erased_at))}）</td>`
    :pii?`<td class="nw">${esc(r.name)}</td><td class="nw">${esc(r.postal)}</td><td class="addr">${esc(r.address)}</td><td class="nw">${esc(formatPhone(r.phone))}</td><td>${esc(r.email)}</td><td class="memo">${esc(r.note)}</td>`
    :`<td class="muted pii-hidden">非表示（「個人情報を表示する」で見られます）</td>`;
   const act=r.erased?"":`<span class="row-actions"><button type="button" class="mini secondary" data-edit="${esc(r.id)}" aria-label="参加者 ${esc(r.id)} の発送先を修正">修正</button></span>`;
   return `<tr class="${cls}">${pick}<td class="nw">${esc(jst(r.created_at,{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}))}</td><td class="nw">${esc(r.id)}${r.excluded?badge(true):""}</td><td>${r.sets>1?`<strong>${r.sets}セット</strong>`:"1セット"}</td><td>${stateCell(r)}</td><td>${dueCell(r)}</td>${piiCells}<td>${act}</td></tr>`;
  }).join("")||`<tr><td colspan="${pii?13:8}" class="muted">該当する発送先はありません。</td></tr>`;
  $("shipPiiToggle").setAttribute("aria-pressed",String(pii));
  $("shipPiiToggle").textContent=pii?"個人情報を隠す":"個人情報を表示する";
  updateShipBar();
 }
 function updateShipBar(){
  const ids=[...ship.sel],rows=ids.map(rowOf).filter(Boolean);
  const unshipped=rows.filter(r=>stateOf(r)==="pending").length,shipped=rows.length-unshipped;
  $("shipBulk").hidden=!ids.length;$("shipSelected").textContent=ids.length;
  $("shipMark").textContent=`発送済みにする（${unshipped}件）`;$("shipMark").disabled=ship.busy||!unshipped;
  $("shipUnmark").textContent=`未発送に戻す（${shipped}件）`;$("shipUnmark").disabled=ship.busy||!shipped;
  $("shipErase").disabled=ship.busy;
  const all=$("shipHead").querySelector("input[type=checkbox]");if(all)syncSelectAll(all,ship.sel,ship.visible);   // 見出しのチェックボックス（一覧と一緒に、描き直される）
 }
 function setShipPii(on){
  if(on===ship.shown)return;
  ship.shown=on;
  if(on&&loggedIn)logEvent("view_shipping");
  renderShipTable();
 }
 async function shipMark(flag){
  const ids=[...ship.sel].filter(id=>{const r=rowOf(id);return r&&!r.erased&&(stateOf(r)==="pending")===flag;});
  if(!ids.length||ship.busy)return;
  if(ids.length>BULK_LIMIT)return flash("shipNotice",`一度に処理できるのは、${BULK_LIMIT}件までです（いま ${ids.length}件）。`,true);
  const date=$("shipDate").value;
  if(flag&&date&&date>jstYMD(Date.now()))return flash("shipNotice","発送した日は、今日までの日付にしてください。",true);
  ship.busy=true;updateShipBar();
  const {data,error}=await db.rpc("admin_set_shipped",{p_participant_ids:ids,p_shipped:flag,p_date:flag&&date?date:null});
  ship.busy=false;
  if(error){console.error(error);updateShipBar();return flash("shipNotice",`変えられませんでした：${errText(error)}`,true);}
  ship.sel.clear();
  flash("shipNotice",flag?`${data.changed}件を、発送済みにしました（発送した日：${ymdLabel(date||jstYMD(Date.now()))}）。`:`${data.changed}件を、未発送に戻しました。`);
  await loadShipping(true);
 }
 // ---- 個人情報の削除 ----
 let eraseTargets=[];
 function openErase(){
  const ids=[...ship.sel].filter(id=>{const r=rowOf(id);return r&&!r.erased;});
  if(!ids.length||ship.busy)return;
  if(ids.length>BULK_LIMIT)return flash("shipNotice",`一度に処理できるのは、${BULK_LIMIT}件までです（いま ${ids.length}件）。`,true);
  const rows=ids.map(rowOf),unshipped=rows.filter(r=>stateOf(r)==="pending").length;
  eraseTargets=ids;
  $("shipEraseBody").innerHTML=`<p>選択した <strong>${ids.length}件</strong> の発送先の、<strong>氏名・郵便番号・住所・電話番号・メールアドレス・メモ</strong>を、削除します（<strong>元に戻せません</strong>）。</p><ul>
   <li>対象：${idSummary(ids)}</li>
   <li>アンケートの回答（楽しかった度など）と、発送の記録（いつ発送したか・いつ削除したか）は、残ります。</li>
   <li>宛名の印刷などに使うときは、先に、「CSVで保存」を済ませてください。</li></ul>`
   +(unshipped?`<p class="notice error"><strong>まだ発送していないものが ${unshipped}件 含まれます。</strong>削除すると、住所が分からなくなり、景品を送れなくなります。</p>`:"");
  $("shipEraseSure").checked=false;$("shipEraseOk").disabled=true;
  const dlg=$("shipEraseDialog");dlg.returnValue="";
  if(typeof dlg.showModal==="function")dlg.showModal();
  else if(confirm(`選択した ${ids.length}件 の発送先を削除します（まだ発送していないもの ${unshipped}件）。元に戻せません。よろしいですか？`)){dlg.returnValue="ok";doErase();}
 }
 async function doErase(){
  const ids=eraseTargets;
  if(!ids.length||ship.busy)return;
  ship.busy=true;updateShipBar();
  const {data,error}=await db.rpc("admin_erase_shipping",{p_participant_ids:ids});
  ship.busy=false;
  if(error){console.error(error);updateShipBar();return flash("shipNotice",`削除できませんでした：${errText(error)}`,true);}
  ship.sel.clear();
  flash("shipNotice",`${data.erased}件の発送先（個人情報）を削除しました。`);
  await loadShipping(true);
 }
 // ---- 発送先の修正（アンケートの画面と同じ形に、そろえてから送る）----
 const toHalf=v=>String(v).replace(/[０-９]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xFEE0)).replace(/[ー－‐−―]/g,"-");
 const normPostal=v=>{const d=toHalf(v).replace(/\D/g,"");return d.length===7?`${d.slice(0,3)}-${d.slice(3)}`:null;};
 const normPhone=v=>{const d=toHalf(v).replace(/[\s\-()（）]/g,"");return /^0\d{9,10}$/.test(d)?d:null;};
 const EMAIL_PATTERN=/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}$/;
 const normEmail=v=>{const e=String(v).normalize("NFKC").replace(/\s+/g,""),local=e.split("@")[0];return e.length<=254&&EMAIL_PATTERN.test(e)&&local.length<=64&&!/^\.|\.$|\.\./.test(local)?e:null;};
 let editId="";
 function openEdit(id){
  const r=rowOf(id);if(!r||r.erased)return;
  editId=id;
  $("shipEditWho").textContent=`参加者 ${id}（個人情報を含みます。周囲に画面が見えない状況で開いてください）`;
  $("seName").value=r.name;$("sePostal").value=r.postal;$("seAddress").value=r.address;$("sePhone").value=r.phone;$("seEmail").value=r.email;$("seNote").value=r.note;
  $("seError").hidden=true;$("seSave").disabled=false;
  $("shipEditDialog").showModal();
  $("seName").focus();
 }
 const EDIT_ERRORS={"invalid name":"氏名を、100文字以内で入れてください。","invalid postal":"郵便番号を、7桁の数字で入れてください。","invalid address":"住所を、300文字以内で入れてください。","invalid phone":"電話番号を、10〜11桁の数字で入れてください。","invalid email":"メールアドレスの形が正しくありません。","invalid note":"メモは、300文字以内にしてください。","no shipping":"この発送先は、すでに削除されています。"};
 async function saveEdit(e){
  e.preventDefault();
  const err=text=>{$("seError").textContent=text;$("seError").hidden=false;};
  const name=$("seName").value.trim(),address=$("seAddress").value.trim(),note=$("seNote").value.trim();
  const postal=normPostal($("sePostal").value),phone=normPhone($("sePhone").value),email=normEmail($("seEmail").value);
  if(!name||name.length>100)return err(EDIT_ERRORS["invalid name"]);
  if(!postal)return err(EDIT_ERRORS["invalid postal"]);
  if(!address||address.length>300)return err(EDIT_ERRORS["invalid address"]);
  if(!phone)return err(EDIT_ERRORS["invalid phone"]);
  if(!email)return err(EDIT_ERRORS["invalid email"]);
  if(note.length>300)return err(EDIT_ERRORS["invalid note"]);
  $("seSave").disabled=true;
  const {error}=await db.rpc("admin_update_shipping",{p_participant_id:editId,p_recipient_name:name,p_postal_code:postal,p_address:address,p_phone:phone,p_email:email,p_admin_note:note||null});
  if(error){console.error(error);$("seSave").disabled=false;return err(EDIT_ERRORS[error.message]||errText(error));}
  $("shipEditDialog").close();
  flash("shipNotice",`参加者 ${editId} の発送先を、修正しました。`);
  await loadShipping(true);
 }
 // ---- CSV（いま表示している発送先。個人情報を含む）----
 function shipCsv(){
  const list=filteredShip();
  const rows=list.map(r=>[{pending:"未発送",shipped:"発送済み",erased:"削除済み"}[stateOf(r)],r.shipped_at?jstYMD(r.shipped_at):"",r.shipped_at&&!r.erased?jstYMD(new Date(r.shipped_at).getTime()+LIMIT_DAYS*DAY):"",jst(r.created_at,{year:"numeric",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}),r.id,r.sets,r.erased?"":r.name,r.erased?"":r.postal,r.erased?"":r.address,r.erased?"":formatPhone(r.phone),r.erased?"":r.email,r.erased?"":r.note]);
  downloadCsv("stamp-rally-shipping-list.csv",["状態","発送した日","削除の期限（規約・発送から60日）","申し込み日時（日本時間）","参加者ID","景品のセット数","氏名","郵便番号","住所","電話番号","メールアドレス","メモ"],rows);
  logEvent("csv_shipping");
  flash("shipNotice",`いま表示している ${rows.length}件 を、CSVで保存しました（個人情報を含みます。発送が終わったら、パソコンからも削除してください）。除外した参加者は、「除外した参加者も表示」を入れたときだけ、含まれます。`);
 }
 function initShipping(){
  $("shipFilter").innerHTML=FILTERS.map(([v,t])=>`<option value="${v}">${esc(t)}</option>`).join("");
  $("shipFilter").onchange=renderShipTable;$("shipSearch").oninput=renderShipTable;$("shipShowExcluded").onchange=()=>{renderShipSummary();renderShipTable();};
  $("shipPiiToggle").onclick=()=>setShipPii(!ship.shown);
  $("shipRefresh").onclick=()=>loadShipping();
  $("shipCsv").onclick=()=>exportCsv($("shipCsv"),async()=>shipCsv());
  $("shipRows").onclick=e=>{const b=e.target.closest("button[data-edit]");if(b)openEdit(b.dataset.edit);};
  $("shipRows").addEventListener("change",e=>{const c=e.target.closest("input[data-pick]");if(!c)return;if(c.checked)ship.sel.add(c.dataset.pick);else ship.sel.delete(c.dataset.pick);updateShipBar();});
  $("shipHead").addEventListener("change",e=>{if(e.target.id!=="shipAll")return;for(const id of ship.visible){if(e.target.checked)ship.sel.add(id);else ship.sel.delete(id);}renderShipTable();});
  $("shipClearSel").onclick=()=>{ship.sel.clear();renderShipTable();};
  $("shipMark").onclick=()=>shipMark(true);$("shipUnmark").onclick=()=>shipMark(false);$("shipErase").onclick=openErase;
  $("shipDate").max=jstYMD(Date.now());
  for(const id of ["shipEndDate","shipEraseDays","shipEraseDeadline"]){$(id).oninput=syncPolicyButtons;$(id).onchange=syncPolicyButtons;}
  $("shipEndClear").onclick=()=>{$("shipEndDate").value="";syncPolicyButtons();};
  $("shipDaysClear").onclick=()=>{$("shipEraseDays").value="";syncPolicyButtons();};
  $("shipDeadlineClear").onclick=()=>{$("shipEraseDeadline").value="";syncPolicyButtons();};
  $("shipPolicySave").onclick=()=>savePolicy(false);
  $("shipPolicyReset").onclick=()=>{renderPolicy(true);setLine("shipPolicyStatus","");};
  $("shipEditForm").onsubmit=saveEdit;$("seCancel").onclick=()=>$("shipEditDialog").close();
  $("shipEraseSure").onchange=()=>{$("shipEraseOk").disabled=!$("shipEraseSure").checked;};
  $("shipEraseDialog").addEventListener("close",()=>{if($("shipEraseDialog").returnValue==="ok")doErase();});
  $("policyEraseSure").onchange=()=>{$("policyEraseOk").disabled=!$("policyEraseSure").checked;};
  $("policyEraseDialog").addEventListener("close",()=>{if($("policyEraseDialog").returnValue==="ok")savePolicy(true);});
 }

 // ====================================================================================================
 // お知らせ
 // ====================================================================================================
 const PAGES=[["top","トップ"],["rally","スタンプラリー"],["survey","アンケート"],["gallery","ギャラリー"]];
 const pageName=k=>(PAGES.find(p=>p[0]===k)||[k,k])[1];
 // お知らせのリンクの形（sql/schema.sql の rally_valid_notice_link と、js/notices.js の NOTICE_LINK_* と、同じ形にそろえています）
 const NOTICE_LINK_HTTPS=/^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]{1,5})?(\/[A-Za-z0-9._~:/?#@!$&()*+,;=%-]*)?$/;
 const NOTICE_LINK_PATH=/^\/[A-Za-z0-9._~:/?#@!$&()*+,;=%-]*$/;
 const noticeLinkOk=u=>typeof u==="string"&&u.length<=500&&(NOTICE_LINK_HTTPS.test(u)||(NOTICE_LINK_PATH.test(u)&&u.slice(0,2)!=="//"));
 const TEMPLATES=[
  {name:"景品の発送について",title:"景品の発送について",body:"景品はアンケートでお知らせいただいた住所へ順番にお送りします。お届けまでしばらくお待ちください。",pages:["rally","survey"],style:"info"},
  {name:"アンケートの受け付けは終了しました",title:"アンケートの受け付けは終了しました",body:"たくさんのご参加ありがとうございました。",pages:["rally","survey"],style:"info"},
  {name:"スタンプラリーは終了しました",title:"スタンプラリーは終了しました",body:"たくさんのご参加ありがとうございました。",pages:["top","rally","gallery"],style:"info"},
  {name:"臨時のお知らせ（重要）",title:"【お知らせ】",body:"",pages:["top","rally","survey","gallery"],style:"important"}
 ];
 const nt={rows:[],loaded:false,editing:null};   // editing：編集中の id（新しく作るときは null）
 const toLocalJst=v=>v?new Date(new Date(v).getTime()+9*3600000).toISOString().slice(0,16):"";
 const fromLocalJst=v=>v?new Date(`${v}:00+09:00`).toISOString():null;
 function noticeState(n,now=Date.now()){
  if(!n.enabled)return ["off","止めている"];
  if(n.show_from&&new Date(n.show_from).getTime()>now)return ["soon","これから出る"];
  if(n.show_until&&new Date(n.show_until).getTime()<=now)return ["done","終わった"];
  return ["on","出している"];
 }
 async function loadNotices(silent=false){
  if(!silent)setLine("noticeStatus","読み込み中…");
  try{
   nt.rows=await fetchAll(()=>db.from("site_notices").select("*").order("sort_order").order("id",{ascending:false}));
   nt.loaded=true;renderNotices();
   setLine("noticeStatus",`最終更新：${new Date().toLocaleString("ja-JP")}`);
  }catch(error){console.error(error);setLine("noticeStatus",`読み込めませんでした：${errText(error)}`,true);}
 }
 function renderNotices(){
  const now=Date.now(),on={};
  for(const n of nt.rows)if(noticeState(n,now)[0]==="on")for(const p of n.pages)on[p]=(on[p]||0)+1;
  const over=PAGES.filter(([k])=>on[k]>5).map(([k])=>`${pageName(k)}（${on[k]}件）`);
  $("noticeRows").innerHTML=nt.rows.map(n=>{
   const [code,label]=noticeState(n,now);
   const period=n.show_from||n.show_until?`${n.show_from?esc(jstMDHM(n.show_from)):"すぐ"} 〜 ${n.show_until?esc(jstMDHM(n.show_until)):"いつまでも"}`:"いつでも";
   return `<tr><td><span class="state is-n-${code}">${label}</span></td>
    <td><strong>${n.style==="important"?`<span class="badge">重要</span> `:""}${esc(n.title)}</strong>${n.body?`<small class="clip">${esc(n.body)}</small>`:""}${n.link_url?`<small>リンク：${esc(n.link_label||"")}（${esc(n.link_url)}）</small>`:""}</td>
    <td>${n.pages.map(p=>esc(pageName(p))).join("・")}</td><td class="nw">${period}</td><td>${n.sort_order}</td>
    <td><span class="row-actions"><button type="button" class="mini secondary" data-nt-edit="${n.id}">編集</button><button type="button" class="mini danger" data-nt-del="${n.id}">削除</button></span></td></tr>`;
  }).join("")||`<tr><td colspan="6" class="muted">お知らせは、まだありません。「新しいお知らせを作る」から作れます。</td></tr>`;
  const warn=$("noticeNotice");
  if(over.length){warn.textContent=`同時に出せるのは、1つのページに5件までです。次のページでは、6件目以降が、出ていません：${over.join("、")}。並び順を変えるか、古いものを止めてください。`;warn.hidden=false;warn.classList.add("error");}
  else if(warn.classList.contains("error")){warn.hidden=true;warn.classList.remove("error");}
 }
 function formValues(){
  return {
   title:$("ntTitle").value.trim(),body:$("ntBody").value.trim(),link:$("ntLink").value.trim(),label:$("ntLabel").value.trim(),
   pages:[...document.querySelectorAll('input[name="ntPage"]:checked')].map(c=>c.value),
   from:fromLocalJst($("ntFrom").value),until:fromLocalJst($("ntUntil").value),style:$("ntStyle").value,
   sort:$("ntSort").value===""?0:Number($("ntSort").value),enabled:$("ntEnabled").checked
  };
 }
 function renderPreview(){
  const v=formValues(),box=$("ntPreview");
  box.textContent="";
  if(!v.title){const p=document.createElement("p");p.className="note";p.textContent="タイトルを入れると、ここに、見え方が出ます。";box.appendChild(p);return;}
  const card=document.createElement("article");card.className="site-notice"+(v.style==="important"?" is-important":"");
  const head=document.createElement("p");head.className="site-notice-title";
  if(v.style==="important"){const b=document.createElement("span");b.className="site-notice-badge";b.textContent="重要";head.appendChild(b);}
  head.appendChild(document.createTextNode(v.title));card.appendChild(head);
  if(v.body){const b=document.createElement("p");b.className="site-notice-body";b.textContent=v.body;card.appendChild(b);}
  if(v.link&&noticeLinkOk(v.link)){const a=document.createElement("span");a.className="site-notice-link";a.textContent=v.label||"詳しく見る";card.appendChild(a);}
  box.appendChild(card);
 }
 function openNotice(n,template){
  nt.editing=n?n.id:null;
  const src=n||template||{};
  $("noticeTitle").textContent=n?"お知らせを編集する":"お知らせを作る";
  $("ntTitle").value=src.title||"";$("ntBody").value=src.body||"";$("ntLink").value=src.link_url||"";$("ntLabel").value=src.link_label||"";
  const pages=src.pages||["top","rally"];
  document.querySelectorAll('input[name="ntPage"]').forEach(c=>{c.checked=pages.includes(c.value);});
  $("ntFrom").value=toLocalJst(src.show_from);$("ntUntil").value=toLocalJst(src.show_until);
  $("ntStyle").value=src.style==="important"?"important":"info";$("ntSort").value=src.sort_order==null?0:src.sort_order;
  $("ntEnabled").checked=n?n.enabled:true;
  $("ntError").hidden=true;$("ntSave").disabled=false;
  renderPreview();$("noticeDialog").showModal();$("ntTitle").focus();
 }
 const NOTICE_ERRORS={"invalid title":"タイトルを、1〜80文字で入れてください。","invalid body":"本文は、1500文字以内にしてください。","invalid link":"リンクの形が正しくありません（https:// から始まるアドレス、または、/ から始まるこのサイトの中のページだけ入れられます）。","invalid link label":"リンクの文字は、40文字以内にしてください。","invalid pages":"出すページを、1つ以上選んでください。","invalid style":"種類が正しくありません。","invalid sort order":"並び順は、−1000〜1000の整数にしてください。","invalid period":"出し始める日時は、出し終わる日時より、前にしてください。","too many notices":"お知らせは、30件までです。古いものを削除してから、作ってください。","no such notice":"このお知らせは、すでに削除されています。"};
 async function saveNotice(e){
  e.preventDefault();
  const v=formValues(),err=text=>{$("ntError").textContent=text;$("ntError").hidden=false;};
  if(!v.title||v.title.length>80)return err(NOTICE_ERRORS["invalid title"]);
  if(v.body.length>1500)return err(NOTICE_ERRORS["invalid body"]);
  if(v.link&&!noticeLinkOk(v.link))return err(NOTICE_ERRORS["invalid link"]);
  if(v.label.length>40)return err(NOTICE_ERRORS["invalid link label"]);
  if(!v.pages.length)return err(NOTICE_ERRORS["invalid pages"]);
  if(!Number.isInteger(v.sort)||v.sort<-1000||v.sort>1000)return err(NOTICE_ERRORS["invalid sort order"]);
  if(v.from&&v.until&&new Date(v.from)>=new Date(v.until))return err(NOTICE_ERRORS["invalid period"]);
  $("ntSave").disabled=true;
  const {error}=await db.rpc("admin_notice_save",{p_id:nt.editing,p_title:v.title,p_body:v.body,p_link_url:v.link||null,p_link_label:v.label||null,p_pages:v.pages,p_show_from:v.from,p_show_until:v.until,p_enabled:v.enabled,p_style:v.style,p_sort_order:v.sort});
  if(error){console.error(error);$("ntSave").disabled=false;return err(NOTICE_ERRORS[error.message]||errText(error));}
  $("noticeDialog").close();
  flash("noticeNotice",nt.editing?"お知らせを、保存しました。参加者の画面には、次に開いたときから出ます。":"お知らせを、作りました。参加者の画面には、次に開いたときから出ます。");
  await loadNotices(true);
 }
 async function deleteNotice(id){
  const n=nt.rows.find(x=>x.id===id);if(!n)return;
  if(!confirm(`お知らせ「${n.title}」を、削除します。元に戻せません。\n（消さずに止めておきたいときは、「編集」で、「表示する」のチェックを外してください）\nよろしいですか？`))return;
  const {error}=await db.rpc("admin_notice_delete",{p_id:id});
  if(error){console.error(error);return flash("noticeNotice",`削除できませんでした：${errText(error)}`,true);}
  flash("noticeNotice","お知らせを、削除しました。");
  await loadNotices(true);
 }
 function initNotices(){
  $("noticeTemplate").innerHTML=`<option value="">選んでください</option>`+TEMPLATES.map((t,i)=>`<option value="${i}">${esc(t.name)}</option>`).join("");
  $("noticeNew").onclick=()=>openNotice(null,null);
  $("noticeTemplate").onchange=()=>{const i=$("noticeTemplate").value;$("noticeTemplate").value="";if(i!=="")openNotice(null,{...TEMPLATES[Number(i)],link_url:"",link_label:"",sort_order:0});};
  $("noticeRows").onclick=e=>{
   const ed=e.target.closest("button[data-nt-edit]");if(ed)return openNotice(nt.rows.find(x=>String(x.id)===ed.dataset.ntEdit)||null,null);
   const de=e.target.closest("button[data-nt-del]");if(de)deleteNotice(Number(de.dataset.ntDel));
  };
  $("noticeForm").onsubmit=saveNotice;$("ntCancel").onclick=()=>$("noticeDialog").close();
  for(const id of ["ntTitle","ntBody","ntLink","ntLabel","ntStyle"])$(id).addEventListener("input",renderPreview);
 }

 // ====================================================================================================
 // システムの状態・管理者・バックアップ
 // ====================================================================================================
 const DB_LIMIT=500*1024*1024;   // Supabase の無料プランのデータベースの上限（500MB）
 const sys={data:null,loaded:false};
 const mb=b=>`${(b/1048576).toFixed(b<10485760?1:0)}MB`;
 async function loadSystem(silent=false){
  if(!silent)setLine("systemStatus","読み込み中…");
  const {data,error}=await db.rpc("admin_system_status");
  if(error){console.error(error);$("systemMain").hidden=!sys.loaded;return setLine("systemStatus",`読み込めませんでした：${errText(error)}`,true);}
  sys.data=data;sys.loaded=true;$("systemMain").hidden=false;
  renderSystem();
  setLine("systemStatus",`最終更新：${new Date().toLocaleString("ja-JP")}`);
 }
 function renderSystem(){
  const d=sys.data,f=d.features||{},now=new Date(d.now).getTime(),skew=Math.abs(now-Date.now());
  const rows=[];
  rows.push(["新しい管理機能（景品の発送・お知らせなど）",tick(f.operations,f.operations?"使えます":`まだ使えません（${SQL_FILE} を実行してください）`)]);
  rows.push(["操作の履歴・「みんなの記録」・人数の質問",[tick(f.audit_log,"操作の履歴（update_2026-12-16.sql）"),tick(f.public_counts,"みんなの記録（update_2026-12-16.sql）"),tick(f.party,"スマホ1台の人数の質問（update_2026-12-17.sql）")].join("<br>")]);
  const sh=d.sheets||{};
  const polled=sh.polled_at?new Date(sh.polled_at).getTime():0,exported=sh.exported_at?new Date(sh.exported_at).getTime():0;
  const stale=polled&&Date.now()-polled>30*60000;
  const keep=(d.prize||{}).with_address>0;   // 発送先（個人情報）が残っているあいだは、同期を止めない（自動削除と、無料プランの一時停止の両方に関わる）
  rows.push(["スプレッドシートの同期",polled?`${tick(!stale,`最後に確認：${esc(jstMDHM(polled))}（${agoText(Date.now()-polled)}）`)}<br>最後に書き出した：${exported?`${esc(jstMDHM(exported))}（${agoText(Date.now()-exported)}）`:"まだありません"}${stale?`<br><small>30分以上、確認がありません。スプレッドシートのApps Scriptのトリガーが、止まっているかもしれません（運用マニュアルの「トラブルのときは」）。${keep?"発送先の個人情報が残っているあいだは、止めないでください（5分ごとの同期が、自動削除を動かし、Supabaseの一時停止も防ぎます）。":"個人情報が残っていなければ、開催が終わったあとは、止まっていて、かまいません。"}</small>`:keep?`<br><small>発送先の個人情報が残っているあいだは、この同期を止めないでください（自動削除を動かし、Supabaseの一時停止も防ぎます）。</small>`:""}`:`${tick(false,"まだ、同期されたことがありません")}<br><small>${keep?"スプレッドシートの同期を使わないときは、自動削除は、スタンプラリー・アンケートの画面が開かれたときに動きます。確実に動かすには、運用マニュアルの「自動削除を確実に動かす」を見てください。":"スプレッドシートの同期を使っていないときは、そのままで、かまいません。"}</small>`]);
  const pct=d.db_bytes/DB_LIMIT;
  rows.push(["データベースの大きさ",`${tick(pct<0.8,`${mb(d.db_bytes)} ／ 500MB（無料プランの上限）：${(pct*100).toFixed(1)}%`)}<div class="meter" role="img" aria-label="データベースの使用量 ${(pct*100).toFixed(1)}%"><span style="width:${Math.min(100,pct*100).toFixed(1)}%"></span></div>`]);
  const c=d.counts||{};
  rows.push(["記録の件数",`読み取り ${c.scan_events}件・取得したスタンプ ${c.stamp_claims}件・アンケート ${c.survey_responses}件・発送先 ${c.prize_shipping}件・掲示板 ${c.boards}枚`]);
  const p=d.prize||{};
  rows.push(["景品",`希望 ${p.requested}件（発送先の登録 ${p.with_address}件）／未発送 ${p.unshipped}件・発送済み（個人情報が残っている）${p.shipped_with_address}件・削除済み ${p.erased}件${p.overdue?`<br>${tick(false,`発送から60日を過ぎた発送先が ${p.overdue}件`)}`:p.due_soon?`<br>${tick(false,`発送から50日以上たった発送先が ${p.due_soon}件`)}`:""}`]);
  rows.push(["時計",tick(skew<120000,skew<120000?"サーバーと、この端末の時計は、合っています":`この端末の時計が、サーバーと${Math.round(skew/60000)}分ずれています（画面の時刻の表示に、影響することがあります）`)]);
  $("systemRows").innerHTML=rows.map(([k,v])=>`<tr><th scope="row">${esc(k)}</th><td>${v}</td></tr>`).join("");
  // 管理者
  $("adminRows").innerHTML=(d.admins||[]).map(a=>`<tr><td>${esc(a.email||"（メールアドレス不明）")}${a.is_me?` <span class="badge">自分</span>`:""}</td><td class="nw">${a.last_seen_at?esc(jstMDHM(a.last_seen_at)):"—"}</td><td>${a.is_me||!a.email?"":`<button type="button" class="mini danger" data-admin-remove="${esc(a.email)}">管理者から外す</button>`}</td></tr>`).join("")||`<tr><td colspan="3" class="muted">管理者がいません。</td></tr>`;
  // バックアップ
  const last=(a,b)=>{const t=[a,b].filter(Boolean).map(x=>new Date(x).getTime());return t.length?Math.max(...t):0;};
  const b=d.backup||{},lastAt=last(b.last_at,b.last_nopii_at),old=!lastAt||Date.now()-lastAt>7*DAY;
  const box=$("backupLast");box.classList.toggle("error",old&&(c.scan_events>0||c.survey_responses>0));
  box.textContent=lastAt?`最後のバックアップ：${jstMDHM(lastAt)}（${agoText(Date.now()-lastAt)}）${old?"　7日以上たっています。保存してください。":""}`:"バックアップは、まだ、取られていません（この画面から取ると、ここに残ります）。";
 }
 async function addAdmin(e){
  e.preventDefault();
  const email=$("adminAddEmail").value.trim();if(!email)return;
  if(!confirm(`${email} を、管理者に足します。\n管理者は、参加者の個人情報（景品の発送先）を含む、すべての記録を見たり、消したりできます。よろしいですか？`))return;
  $("adminAddBtn").disabled=true;
  const {data,error}=await db.rpc("admin_add_admin",{p_email:email});
  $("adminAddBtn").disabled=false;
  if(error){console.error(error);return setLine("adminStatus",`足せませんでした：${{ "invalid email":"メールアドレスの形が正しくありません。","no such user":"このメールアドレスのアカウントが、まだありません。先に、Supabase の Authentication → Users で、アカウントを作ってください。" }[error.message]||errText(error)}`,true);}
  $("adminAddEmail").value="";
  setLine("adminStatus",data==="exists"?`${email} は、もう管理者です。`:`${email} を、管理者に足しました。`);
  await loadSystem(true);
 }
 async function removeAdmin(email){
  if(!confirm(`${email} を、管理者から外します（アカウント自体は、消えません。この管理画面に、入れなくなります）。よろしいですか？`))return;
  const {data,error}=await db.rpc("admin_remove_admin",{p_email:email});
  if(error){console.error(error);return setLine("adminStatus",`外せませんでした：${{ "cannot remove self":"自分自身は、外せません。","last admin":"最後の管理者は、外せません。","no such user":"このメールアドレスのアカウントが、ありません。" }[error.message]||errText(error)}`,true);}
  setLine("adminStatus",data==="not_admin"?`${email} は、管理者ではありません。`:`${email} を、管理者から外しました。`);
  await loadSystem(true);
 }
 async function changePassword(e){
  e.preventDefault();
  const a=$("newPassword").value,b=$("newPassword2").value;
  if(a.length<10)return setLine("adminStatus","パスワードは、10文字以上にしてください。",true);
  if(a!==b)return setLine("adminStatus","2つのパスワードが、合っていません。",true);
  $("passwordBtn").disabled=true;
  const {error}=await db.auth.updateUser({password:a});
  $("passwordBtn").disabled=false;
  if(error){console.error(error);const code=error.code||"";return setLine("adminStatus",`変えられませんでした：${code==="same_password"?"いまのパスワードと、同じです。":code==="weak_password"?"簡単すぎるパスワードです。もっと長く、複雑にしてください。":/reauth/i.test(code+error.message)?"いったんログアウトして、ログインし直してから、もう一度、お試しください。":(error.message||"原因不明のエラー")}`,true);}
  $("newPassword").value="";$("newPassword2").value="";
  logEvent("password_change");
  setLine("adminStatus","パスワードを、変えました。次にログインするときから、新しいパスワードを使ってください。");
 }
 // バックアップ（CSVをZIPにまとめる）。発送先を含まないほうは、prize_shipping.csv を入れない
 const NOPII_README=title=>`すきまキッズラボ スタンプラリー：記録のバックアップ（${title}）\r\n\r\n`
  +`・scan_events.csv … QRコードの読み取り履歴\r\n・stamp_claims.csv … 取得したスタンプ\r\n・survey_responses.csv … アンケートの回答（motivation・comment の自由記述には、書かれた内容が、そのまま入っています）\r\n・excluded_participants.csv … 集計から除外していた参加者\r\n・prize_status.csv … 景品の発送の状況（個人情報は入りません）\r\n・site_notices.csv … サイトに出すお知らせ\r\n\r\n`
  +`・景品の発送先（氏名・住所・電話番号・メールアドレス）は、入れていません。\r\n・日時は、データベースのまま（世界協定時刻（UTC）で、末尾が +00:00 の形です。日本時間は、9時間後です）。\r\n・表計算ソフトで数式として実行されないよう、先頭が = + - @ の文字には、先頭に ' を付けています。\r\n`;
 async function backup(withPii,button){
  await exportCsv(button,async()=>{
   const get=(table,orders)=>fetchAll(()=>orders.reduce((q,o)=>q.order(o),db.from(table).select("*")));
   const extra=async(table,orders)=>{try{return await get(table,orders);}catch(e){return null;}};
   const [scans,claims,svs,excluded,status,notices,ships]=await Promise.all([get("scan_events",["id"]),get("stamp_claims",["id"]),get("survey_responses",["id"]),get("excluded_participants",["participant_id"]),extra("prize_status",["participant_id"]),extra("site_notices",["id"]),withPii?get("prize_shipping",["participant_id"]):Promise.resolve(null)]);
   const byTable={scan_events:scans,stamp_claims:claims,survey_responses:svs,excluded_participants:excluded};
   if(withPii)byTable.prize_shipping=ships;
   if(status)byTable.prize_status=status;if(notices)byTable.site_notices=notices;
   let blob;
   if(withPii)blob=zipOf("いまの記録（発送先を含む）",byTable);
   else{
    const files=Object.keys(byTable).map(key=>({name:`${key}.csv`,text:csvText(BACKUP_COLUMNS[key]||BACKUP_EXTRA[key],byTable[key])}));
    files.push({name:"README.txt",text:NOPII_README("発送先を含まない")});
    blob=makeZip(files);
   }
   downloadBlob(`stamp-rally-backup${withPii?"":"-nopii"}-${stampName()}.zip`,blob);
   logEvent(withPii?"backup":"backup_nopii");
   flash("systemNotice",withPii?`バックアップを保存しました（発送先を含みます：${ships.length}件）。個人情報を含むので、取り扱いに注意し、発送が終わったら、パソコンから削除してください。`:`バックアップを保存しました（読み取り${scans.length}件・スタンプ${claims.length}件・アンケート${svs.length}件。発送先は含みません）。`);
   setTimeout(()=>loadSystem(true),1500);   // 「最後のバックアップ」の表示を、更新する
  });
 }
 function initSystem(){
  $("adminAddForm").onsubmit=addAdmin;$("passwordForm").onsubmit=changePassword;
  $("adminRows").onclick=e=>{const b=e.target.closest("button[data-admin-remove]");if(b)removeAdmin(b.dataset.adminRemove);};
  $("backupNoPii").onclick=()=>backup(false,$("backupNoPii"));
  $("backupWithPii").onclick=()=>backup(true,$("backupWithPii"));
 }

 // ====================================================================================================
 // メニューの「いま対応が必要なこと」
 // ====================================================================================================
 async function loadAlerts(){
  const box=$("menuAlerts"),list=$("menuAlertList");
  let res;
  try{res=await db.rpc("admin_system_status");}catch(e){res={error:e};}
  if(res.error){
   if(needsSql(res.error)){list.innerHTML=`<li class="is-warn"><span class="tag">注意</span>新しい管理機能（景品の発送・お知らせ・システムの状態など）を使うには、Supabaseで <code>${SQL_FILE}</code> を実行してください（運用マニュアルの「SQLを実行する」）。</li>`;box.hidden=false;}
   else box.hidden=true;
   return;
  }
  const items=alertItems(res.data);
  list.innerHTML=items.map(i=>`<li class="is-${i.level}"><span class="tag">${{error:"要対応",warn:"注意",info:"お知らせ"}[i.level]}</span><a href="${i.href}">${esc(i.text)}</a></li>`).join("");
  box.hidden=!items.length;
 }
 function alertItems(d){
  const out=[],f=d.features||{},p=d.prize||{},c=d.counts||{},pol=p.policy||{};
  const add=(level,text,href)=>out.push({level,text,href});
  if(p.overdue>0)add("error",`発送から60日を過ぎた発送先が ${p.overdue}件 あります。規約の期限を過ぎています。すぐに、個人情報を削除してください。`,"#shipping");
  if(p.due_soon>p.overdue)add("warn",`発送から50日以上たった発送先が ${p.due_soon-p.overdue}件 あります（60日以内に削除する決まりです）。`,"#shipping");
  if(p.unshipped>0)add("info",`まだ発送していない発送先が ${p.unshipped}件 あります。`,"#shipping");
  if((p.with_address>0||p.erased>0)&&!pol.pii_erase_days&&!pol.pii_erase_deadline)add("warn","発送先の自動削除が、設定されていません。設定しておくと、削除の忘れを防げます。","#shipping");
  if(p.with_address>0&&!pol.survey_end_date)add("info","アンケートの受け付け終了日が、決まっていません（いつまでも、受け付けます）。","#shipping");
  const sh=d.sheets||{},polled=sh.polled_at?new Date(sh.polled_at).getTime():0;
  if(p.with_address>0&&(pol.pii_erase_days||pol.pii_erase_deadline)&&polled&&Date.now()-polled>DAY)add("warn","スプレッドシートの同期が、1日以上、止まっています。発送先の自動削除は、同期が動いたときと、サイトが開かれたときに実行されるので、削除が遅れることがあります（運用マニュアルの「トラブルのときは」）。","#system");
  const b=d.backup||{},t=[b.last_at,b.last_nopii_at].filter(Boolean).map(x=>new Date(x).getTime()),lastAt=t.length?Math.max(...t):0;
  if((c.scan_events>0||c.survey_responses>0)&&(!lastAt||Date.now()-lastAt>7*DAY))add("warn",lastAt?`バックアップを、7日以上、取っていません（最後：${jstMDHM(lastAt)}）。`:"バックアップを、まだ取っていません。","#system");
  if(d.db_bytes/DB_LIMIT>=0.8)add("warn",`データベースの大きさが、無料プランの上限（500MB）の ${(d.db_bytes/DB_LIMIT*100).toFixed(0)}% になっています。`,"#system");
  if(f.audit_log===false)add("warn","操作の履歴のSQL（sql/update_2026-12-16.sql）が、まだ実行されていません。","#system");
  if(f.party===false)add("warn","人数の質問のSQL（sql/update_2026-12-17.sql）が、まだ実行されていません。","#system");
  return out;
 }

 // ====================================================================================================
 let inited=false;
 return {
  init(){
   if(inited)return;inited=true;
   initShipping();initNotices();initSystem();
   // 景品の設定は、サーバーの時刻で進む（受け付けの終了・削除の期限）。画面を開いたままでも、1分ごとに、読み直す
   setInterval(()=>{if(!$("shippingView").hidden&&!document.hidden&&!policyDirty()&&!ship.busy&&!$("shipEditDialog").open&&!$("shipEraseDialog").open)loadShipping(true);},60000);
  },
  show(name){
   if(name==="menu")loadAlerts();
   if(name==="shipping")loadShipping();
   if(name==="notices")loadNotices();
   if(name==="system")loadSystem();
   if(name==="report"&&window.AdminReport)AdminReport.show();
  },
  leave(prev,next){
   if(prev==="shipping"&&next!=="shipping"){ship.shown=false;ship.sel.clear();}   // 個人情報は、この画面から離れたら、また隠す
  },
  dirty(){return currentSection==="shipping"&&policyDirty();},
  // 画面の外から使う（テスト・report.js）
  needsSql,errText,flash,
  _ship:ship
 };
})();
