// 開催結果のまとめ（#report）：admin_stats とアンケートの回答から、1枚のまとめを作る。個人情報（発送先）は、使いません。
// 印刷・PDFにでき、報告用の文章も作れます。グラフは、外部のライブラリを使わず、SVG・CSSだけで描きます（印刷でも、そのまま出ます）。
//
// グラフの決まり（dataviz）：
//  ・系列は1つだけ：色は、ブランドの補助色（brand.css の --color-secondary #4d89b7）の1色。白の上で 3.8:1（グラフの図形に必要な 3:1 以上）。
//    色の検査（validate_palette）：明度・コントラストは合格。「彩度の下限」だけは、ブランドの落ち着いた青のため、不合格だが、
//    これは、複数の系列を色で見分けるための検査で、ここは系列が1つなので、影響しない。
//  ・文字（値・軸・見出し）は、色つきにせず、文字の色（--color-text・--color-text-muted）を使う。
//  ・棒は、太さ24px以下・先（データの側）だけ角丸4px・下（基準の線）は直角。格子線は細い実線。
//  ・点が多い日別のグラフは、最大の日と最後の日だけ数字を出す。すべての値は、「表で見る」（グラフと同じ内容の表）で、見られる。
//  ・マウスを重ねる・フォーカスすると、値が出る。グラフが見えない人のために、グラフごとに表がある（印刷のときは、表も開いて印刷する）。
"use strict";
window.AdminReport=(function(){
 const BAR="#4d89b7",GRID="#d2e2ed",TEXT="#30557e",MUTED="#4f6e91";
 const SVG_W=640,SVG_H=230,M={l:40,r:12,t:22,b:30};
 const state={data:null,loading:false,tip:null};
 const num=v=>Number(v)||0;
 const jstYmd=v=>new Date(new Date(v).getTime()+9*3600000).toISOString().slice(0,10);
 const mdLabel=ymd=>{const m=/^\d{4}-(\d{2})-(\d{2})$/.exec(ymd);return m?`${+m[1]}/${+m[2]}`:ymd;};
 const longDate=ymd=>{const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);return m?`${m[1]}年${+m[2]}月${+m[3]}日`:"";};
 const niceMax=v=>{if(v<=0)return 1;const p=Math.pow(10,Math.floor(Math.log10(v))),f=v/p;return (f<=1?1:f<=2?2:f<=5?5:10)*p;};
 const ticksOf=m=>m===1?[0,1]:m===2?[0,1,2]:m===5?[0,5]:[0,m/2,m];
 const setStatus=(text,isError=false)=>{const el=$("reportStatus");el.textContent=text;el.classList.toggle("error",isError);};

 // 日付の抜けを、0で埋める（日別のグラフの横軸を、とぎれさせないため）
 function fillDays(daily){
  if(!daily.length)return [];
  const by=new Map(daily.map(d=>[d.date,d])),dates=[...by.keys()].sort();
  const out=[];
  for(let t=Date.parse(`${dates[0]}T00:00:00Z`),end=Date.parse(`${dates[dates.length-1]}T00:00:00Z`);t<=end;t+=86400000){
   const ymd=new Date(t).toISOString().slice(0,10),d=by.get(ymd)||{};
   out.push({date:ymd,new_participants:num(d.new_participants),scans:num(d.scans),completers:num(d.completers),surveys:num(d.surveys)});
  }
  return out;
 }

 // ---- グラフ（SVGの縦棒）----
 // rows：[{label, value, tip}]。labelAll：すべての棒に数字を出す（棒が少ないとき）。出さないときは、最大と最後だけ。
 function columns(title,unit,rows,{labelAll=false,focusable=false}={}){
  const n=rows.length;
  if(!n||rows.every(r=>!r.value))return `<figure class="chart"><figcaption>${esc(title)}</figcaption><p class="note">まだ、データがありません。</p></figure>`;
  const max=Math.max(...rows.map(r=>r.value)),yMax=niceMax(max),pw=SVG_W-M.l-M.r,ph=SVG_H-M.t-M.b,band=pw/n,bw=Math.min(24,band*0.62),base=M.t+ph;
  const every=n>12?Math.ceil(n/10):1;
  let g="",bars="",labels="",hits="";
  for(const t of ticksOf(yMax)){
   const y=base-t/yMax*ph;
   g+=`<line x1="${M.l}" x2="${SVG_W-M.r}" y1="${y}" y2="${y}" stroke="${GRID}" stroke-width="1"/><text x="${M.l-6}" y="${y+4}" text-anchor="end" font-size="11" fill="${MUTED}">${t}</text>`;
  }
  const maxIndex=rows.findIndex(r=>r.value===max);
  rows.forEach((r,i)=>{
   const cx=M.l+band*i+band/2,x=cx-bw/2,h=r.value/yMax*ph,y=base-h,rad=Math.min(4,bw/2,h);
   if(h>0)bars+=`<path d="M${x},${base}V${y+rad}Q${x},${y} ${x+rad},${y}H${x+bw-rad}Q${x+bw},${y} ${x+bw},${y+rad}V${base}Z" fill="${BAR}"/>`;
   if(i%every===0||(i===n-1&&(n-1)%every>=Math.ceil(every/2)))labels+=`<text x="${cx}" y="${base+16}" text-anchor="middle" font-size="11" fill="${MUTED}">${esc(r.label)}</text>`;
   if(r.value>0&&(labelAll||i===maxIndex||i===n-1))labels+=`<text x="${cx}" y="${y-5}" text-anchor="middle" font-size="12" font-weight="700" fill="${TEXT}">${r.value}</text>`;
   hits+=`<rect class="hit" x="${M.l+band*i}" y="${M.t}" width="${band}" height="${ph+M.b-6}" fill="transparent" data-tip="${esc(r.tip)}"${focusable?` tabindex="0" role="img" aria-label="${esc(r.tip)}"`:""}/>`;
  });
  const axis=`<line x1="${M.l}" x2="${SVG_W-M.r}" y1="${base}" y2="${base}" stroke="${GRID}" stroke-width="1"/>`;
  return `<figure class="chart"><figcaption>${esc(title)}<small>（単位：${esc(unit)}）</small></figcaption>`
   +`<svg viewBox="0 0 ${SVG_W} ${SVG_H}" role="img" aria-label="${esc(title)}。最大は ${esc(rows[maxIndex].label)} の ${max}${esc(unit)}。値は、下の表でも見られます。" preserveAspectRatio="xMidYMid meet">${g}${axis}${bars}${labels}${hits}</svg></figure>`;
 }
 // 掲示板別の取得者数：名前・棒・数字を、1行にそろえる（ランキング）
 function meterList(title,unit,rows){
  if(!rows.length||rows.every(r=>!r.value))return `<figure class="chart"><figcaption>${esc(title)}</figcaption><p class="note">まだ、データがありません。</p></figure>`;
  const max=Math.max(...rows.map(r=>r.value));
  return `<figure class="chart"><figcaption>${esc(title)}<small>（単位：${esc(unit)}）</small></figcaption><ol class="meter-list">`
   +rows.map(r=>`<li data-tip="${esc(r.tip)}" tabindex="0"><span class="m-name">${esc(r.label)}</span><span class="m-bar" aria-hidden="true"><i style="width:${max?(r.value/max*100).toFixed(1):0}%"></i></span><span class="m-val">${r.value}</span></li>`).join("")+`</ol></figure>`;
 }
 const twin=(summary,head,rows)=>`<details class="box chart-table"><summary>${esc(summary)}</summary><div class="table-wrap"><table class="small-table"><thead><tr>${head.map(h=>`<th scope="col">${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(c=>`<td>${esc(c)}</td>`).join("")}</tr>`).join("")||`<tr><td colspan="${head.length}" class="muted">データはありません。</td></tr>`}</tbody></table></div></details>`;

 // お魚の種類の数（js/fish.js の keys は配列。読み込めなかったときは6種類として数える）
 const fishCount=()=>{const k=window.RallyFish&&window.RallyFish.keys;return Array.isArray(k)&&k.length?k.length:6;};

 // ---- 画面 ----
 function textOf({st,surveys},daily,six,sets){
  const s=st.summary,total=fishCount(),lines=[];
  if(daily.length)lines.push(`${longDate(daily[0].date)}から${longDate(daily[daily.length-1].date)}までの、スタンプラリーの結果です。`);
  lines.push(`参加者は${s.participants}人で、そのうち景品の条件（${s.required}個以上）を達成した人は${s.completers}人${s.participants?`（${pct(s.completers/s.participants)}）`:""}、${total}個すべて集めた人は${six}人でした。`);
  lines.push(`QRコードの読み取りは、のべ${s.total_scans}回（うち再読み取り${s.rescans}回）でした。`);
  const top=(st.spots||[]).filter(x=>num(x.claimed_participants)>0).sort((a,b)=>num(b.claimed_participants)-num(a.claimed_participants))[0];
  if(top)lines.push(`スタンプの取得者が最も多かった掲示板は「${top.stamp_name}」（${num(top.claimed_participants)}人）でした。`);
  if(s.surveys)lines.push(`アンケートには${s.surveys}人が回答し、「今回のスタンプラリーは楽しかったですか？」の平均は、5点満点で${s.avg_satisfaction===null?"—":Number(s.avg_satisfaction).toFixed(2)}点でした。`);
  if(s.prize_requests)lines.push(`景品の申し込みは${s.prize_requests}件（${sets}セット）でした。`);
  return lines.join("\n");
 }
 function render(){
  const {st,surveys}=state.data,s=st.summary,total=fishCount();
  const daily=fillDays(st.daily||[]);
  const six=(st.funnel.find(f=>num(f.stamps)===total)||{}).at_least||0;
  const sets=surveys.filter(x=>x.prize_requested).reduce((t,x)=>t+prizeSetsOf(x),0);
  const tile=(label,value,unit,small)=>`<div class="card"><span>${esc(label)}</span><strong>${esc(value)}</strong>${unit?`<b class="unit">${esc(unit)}</b>`:""}${small?`<small>${esc(small)}</small>`:""}</div>`;
  $("reportPeriod").textContent=daily.length?`${longDate(daily[0].date)}〜${longDate(daily[daily.length-1].date)}（読み取りのあった日。日本時間）`:"まだ、読み取りの記録がありません。";
  $("reportRequired").textContent=s.required;
  $("reportTiles").innerHTML=tile("参加者",s.participants,"人")
   +tile(`クリア（${s.required}個以上）`,s.completers,"人",s.participants?`参加者の ${pct(s.completers/s.participants)}`:"")
   +tile(`コンプリート（${total}個）`,six,"人",s.participants?`参加者の ${pct(six/s.participants)}`:"")
   +tile("QRの読み取り（のべ）",s.total_scans,"回",`うち再読み取り ${s.rescans}回`)
   +tile("アンケートの回答",s.surveys,"件",s.completers?`回答率 ${pct(s.surveys/s.completers)}`:"")
   +tile("景品の申し込み",s.prize_requests,"件",sets?`送る景品 ${sets}セット`:"")
   +tile("楽しかった度（平均）",s.avg_satisfaction===null?"—":Number(s.avg_satisfaction).toFixed(2),"点","5点満点");
  $("reportText").value=textOf(state.data,daily,six,sets);

  const charts=[];
  const dayRows=key=>daily.map(d=>({label:mdLabel(d.date),value:d[key],tip:`${mdLabel(d.date)}：${d[key]}`}));
  charts.push(`<div class="chart-block">${columns("日ごとの新しい参加者","人",dayRows("new_participants").map(r=>({...r,tip:`${r.tip}人`})))}`
   +twin("表で見る（日ごとの新しい参加者）",["日付","新しい参加者（人）","QRの読み取り（回）","クリアした人（人）","アンケート（件）"],daily.slice().reverse().map(d=>[mdLabel(d.date),d.new_participants,d.scans,d.completers,d.surveys]))+`</div>`);
  charts.push(`<div class="chart-block">${columns("日ごとのQRの読み取り","回",dayRows("scans").map(r=>({...r,tip:`${r.tip}回`})))}</div>`);
  // 集めたスタンプの数別の人数（ちょうど、その個数の人）
  const funnel=(st.funnel||[]).filter(f=>num(f.stamps)>=1).map(f=>({label:`${f.stamps}個`,value:num(f.exact),tip:`${f.stamps}個：${num(f.exact)}人（${f.stamps}個以上：${num(f.at_least)}人）`}));
  charts.push(`<div class="chart-block">${columns("集めたスタンプの数ごとの人数","人",funnel,{labelAll:true,focusable:true})}`
   +twin("表で見る（集めたスタンプの数）",["スタンプの数","ちょうど（人）","その数以上（人）","割合（以上）"],(st.funnel||[]).filter(f=>num(f.stamps)>=1).map(f=>[`${f.stamps}個${num(f.stamps)===num(s.required)?"（景品の条件）":""}`,num(f.exact),num(f.at_least),pct(f.ratio)]))+`</div>`);
  // 掲示板別：スタンプの取得者が多い順（上位10）
  const spots=(st.spots||[]).filter(x=>num(x.total_scans)>0).sort((a,b)=>num(b.claimed_participants)-num(a.claimed_participants)||num(b.total_scans)-num(a.total_scans));
  charts.push(`<div class="chart-block">${meterList("掲示板ごとのスタンプの取得者（多い順・上位10）","人",spots.slice(0,10).map(x=>({label:x.stamp_name,value:num(x.claimed_participants),tip:`${x.stamp_name}：取得者 ${num(x.claimed_participants)}人・読み取り ${num(x.total_scans)}回`})))}`
   +twin(`表で見る（読み取りのあった掲示板 ${spots.length}か所）`,["掲示板","取得者（人）","ユニーク参加者（人）","読み取り（回）","再読み取り（回）","取得率"],spots.map(x=>[x.stamp_name,num(x.claimed_participants),num(x.unique_participants),num(x.total_scans),num(x.rescans),pct(x.acquisition_rate)]))+`</div>`);
  // アンケート：楽しかった度の分布・ワークショップ別・はい／いいえ
  // 1〜5点を、小さい順に、0件の点数も含めて並べる（答えのなかった点数も、見えるように）
  const satCount={};(st.satisfaction||[]).forEach(x=>{satCount[num(x.score)]=num(x.count);});
  const satRows=[1,2,3,4,5].map(k=>[k,satCount[k]||0]);
  const sat=satRows.map(([k,n])=>({label:`${k}`,value:n,tip:`${k}点：${n}件`}));
  charts.push(`<div class="chart-block">${columns("「今回のスタンプラリーは楽しかったですか？」の回答（1〜5点）","件",sat,{labelAll:true,focusable:true})}`
   +twin("表で見る（楽しかった度）",["点数（1〜5）","回答（件）"],satRows)+`</div>`);
  const dec=v=>v===null||v===undefined?"—":Number(v).toFixed(2);
  charts.push(`<div class="chart-block"><h3>ワークショップ参加別（アンケート）</h3><div class="table-wrap"><table class="small-table"><thead><tr><th scope="col">区分</th><th scope="col">回答（件）</th><th scope="col">平均（楽しかった度）</th><th scope="col">景品の申し込み（件）</th></tr></thead><tbody>`
   +(st.workshop||[]).map(w=>`<tr><td>${esc(w.label)}</td><td>${num(w.responses)}</td><td>${dec(w.avg_satisfaction)}</td><td>${num(w.prize_requests)}</td></tr>`).join("")+`</tbody></table></div></div>`);
  charts.push(`<div class="chart-block"><h3>アンケート（はい／いいえ）</h3><div class="table-wrap"><table class="small-table"><thead><tr><th scope="col">質問</th><th scope="col">はい（件）</th><th scope="col">いいえ（件）</th><th scope="col">未回答（件）</th></tr></thead><tbody>`
   +((st.survey_yesno||[]).map(q=>`<tr><td>${esc(q.label)}</td><td>${num(q.yes)}</td><td>${num(q.no)}</td><td>${num(q.unanswered)}</td></tr>`).join("")||`<tr><td colspan="4" class="muted">データはありません。</td></tr>`)+`</tbody></table></div></div>`);
  $("reportCharts").innerHTML=charts.join("");
  renderComments();
  $("reportMade").textContent=`作成：${state.data.at.toLocaleString("ja-JP")}（管理画面から作りました。数字は、この時点の記録です）`;
  $("reportBody").hidden=false;
 }
 function renderComments(){
  const box=$("reportCommentBox"),on=$("reportComments").checked;
  box.hidden=!on;
  if(!on||!state.data)return;
  const list=state.data.surveys.filter(x=>x.comment&&String(x.comment).trim()),shown=list.slice(0,50);
  $("reportCommentList").innerHTML=shown.map(x=>`<li>${esc(x.comment)}${x.satisfaction?`<small>（楽しかった度 ${esc(x.satisfaction)}）</small>`:""}</li>`).join("")||`<li class="muted">ご意見・ご感想は、まだありません。</li>`;
  if(list.length>shown.length)$("reportCommentList").insertAdjacentHTML("beforeend",`<li class="muted">ほか ${list.length-shown.length}件（最新の50件だけ載せています）</li>`);
 }
 async function load(){
  if(state.loading)return;
  state.loading=true;setStatus("読み込み中…");
  try{
   const [stats,svs,ex]=await Promise.all([
    db.rpc("admin_stats"),
    fetchAll(()=>db.from("survey_responses").select("participant_id,submitted_at,satisfaction,comment,prize_requested,prize_sets").order("submitted_at",{ascending:false}).order("id")),
    freshExclusions()
   ]);
   if(stats.error)throw stats.error;
   state.data={st:stats.data,surveys:svs.filter(x=>!ex.has(x.participant_id)),at:new Date()};
   render();
   setStatus(`最終更新：${new Date().toLocaleString("ja-JP")}`);
  }catch(error){
   console.error(error);
   setStatus(`読み込めませんでした：${dbHint(error)}`,true);
  }finally{state.loading=false;}
 }
 // ---- 値のポップアップ（マウスを重ねる・フォーカスしたとき）----
 function tipEl(){
  if(!state.tip){const el=document.createElement("div");el.className="chart-tip";el.setAttribute("role","tooltip");el.hidden=true;document.body.appendChild(el);state.tip=el;}
  return state.tip;
 }
 function showTip(target,x,y){
  const text=target.getAttribute("data-tip");if(!text)return;
  const el=tipEl();el.textContent=text;el.hidden=false;
  const w=el.offsetWidth,h=el.offsetHeight;
  el.style.left=`${Math.max(8,Math.min(window.innerWidth-w-8,x-w/2))}px`;
  el.style.top=`${Math.max(8,y-h-12)}px`;
 }
 const hideTip=()=>{if(state.tip)state.tip.hidden=true;};
 function csvZip(){
  const {st}=state.data,daily=fillDays(st.daily||[]);
  const csv=(cols,rows)=>csvText(cols,rows.map(r=>Object.fromEntries(cols.map((c,i)=>[c,r[i]]))));
  const files=[
   {name:"daily.csv",text:csv(["日付","新しい参加者","QRの読み取り","クリアした人","アンケート"],daily.map(d=>[d.date,d.new_participants,d.scans,d.completers,d.surveys]))},
   {name:"boards.csv",text:csv(["掲示板","総読み込み","ユニーク参加者","再読み取り","取得者","取得率"],(st.spots||[]).map(x=>[x.stamp_name,num(x.total_scans),num(x.unique_participants),num(x.rescans),num(x.claimed_participants),x.acquisition_rate]))},
   {name:"stamps.csv",text:csv(["スタンプの数","ちょうど","その数以上","割合（以上）"],(st.funnel||[]).map(f=>[f.stamps,num(f.exact),num(f.at_least),f.ratio]))},
   {name:"satisfaction.csv",text:csv(["点数","回答"],(st.satisfaction||[]).map(x=>[x.score,num(x.count)]))},
   {name:"workshop.csv",text:csv(["区分","回答","平均（楽しかった度）","景品の申し込み"],(st.workshop||[]).map(w=>[w.label,num(w.responses),w.avg_satisfaction,num(w.prize_requests)]))},
   {name:"survey_yes_no.csv",text:csv(["質問","はい","いいえ","未回答"],(st.survey_yesno||[]).map(q=>[q.label,num(q.yes),num(q.no),num(q.unanswered)]))}
  ];
  downloadBlob(`stamp-rally-report-${stampName()}.zip`,makeZip(files));
 }
 let inited=false;
 function init(){
  if(inited)return;inited=true;
  $("reportRefresh").onclick=()=>load();
  $("reportPrint").onclick=()=>window.print();
  $("reportComments").onchange=renderComments;
  $("reportCsv").onclick=()=>{if(!state.data)return;exportCsv($("reportCsv"),async()=>{csvZip();});};
  $("reportCopy").onclick=async()=>{
   const t=$("reportText");t.select();
   let ok=false;try{await navigator.clipboard.writeText(t.value);ok=true;}catch(e){try{ok=document.execCommand("copy");}catch(e2){ok=false;}}
   $("reportCopyState").textContent=ok?"コピーしました。":"コピーできませんでした。文章を選んで、コピーしてください。";
   setTimeout(()=>{$("reportCopyState").textContent="";},4000);
  };
  const body=$("reportView");
  body.addEventListener("pointermove",e=>{const t=e.target.closest("[data-tip]");if(t)showTip(t,e.clientX,e.clientY);else hideTip();});
  body.addEventListener("pointerleave",hideTip);
  body.addEventListener("focusin",e=>{const t=e.target.closest("[data-tip]");if(!t)return;const r=t.getBoundingClientRect();showTip(t,r.left+r.width/2,r.top);});
  body.addEventListener("focusout",hideTip);
  document.addEventListener("keydown",e=>{if(e.key==="Escape")hideTip();});
  // 印刷のときは、グラフの表も、開いて印刷する
  const was=[];
  window.addEventListener("beforeprint",()=>{if($("reportView").hidden)return;document.querySelectorAll("#reportView details.chart-table").forEach(d=>{was.push([d,d.open]);d.open=true;});});
  window.addEventListener("afterprint",()=>{while(was.length){const [d,o]=was.pop();d.open=o;}});
 }
 return {show(){init();load();},init};
})();
