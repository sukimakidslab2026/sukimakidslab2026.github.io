"use strict";
/*
 * 地図の画像を、決まった枠（横4：縦3）に切り取る画面（管理画面の「掲示板の地図の画像」）。
 *
 * どんな大きさのスクリーンショットでも、枠の縦横の比（横4：縦3）は変えずに、画像をドラッグして位置を、スライダー・ピンチ・マウスのホイールで大きさを決めて、切り取る。
 * 枠の中が、そのまま、保存される範囲。右（スマートフォンでは下）の「参加者の画面でのイメージ」も、動かすたびに、すぐに変わる。
 * 枠の比は、参加者の画面（rally/style.css の .places-map-pic の aspect-ratio）と、同じにする（scripts/check_site.py が確認する）。
 *
 *   MapCrop.choose(file) → 決定したら {dataUrl, width, height, bytes, type}、キャンセルしたら null。
 *                          読み込めない画像のときは、理由（message）つきの例外を投げる。
 *   dataUrl は、WebP（使えないブラウザでは JPEG）の data URL。メタデータ（撮影の場所・日時など）は、含まれない（canvas で描き直しているため）。
 *   大きさは、元のデータで 300,000 バイトまで（sql/schema.sql の rally_valid_places_image の上限と同じ）。
 */
(function(){
  const $=id=>document.getElementById(id);
  const RATIO_W=4, RATIO_H=3;          // 枠の比（横4：縦3）
  const OUT_W=1200, MIN_OUT_W=480;      // 保存する画像の幅（高さは、横4：縦3で決まる）。切り取る範囲が小さいときは、小さくする
  const MAX_BYTES=300000;               // sql/schema.sql の rally_valid_places_image の上限（元のデータの大きさ）
  const MAX_FILE=30*1024*1024, MAX_SIDE=12000, MAX_PIXELS=100e6, MIN_SIDE=200;
  const ZOOM_MAX=5;                      // いちばん小さいとき（枠いっぱいに画像が入るとき）の何倍まで拡大できるか
  const COARSE_BELOW=900;                // 切り取る範囲の幅（元の画像の画素）が、これより小さいと、「粗くなります」と知らせる

  const dlg=$("cropDialog"), stage=$("cropStage"), frame=$("cropFrame"), img=$("cropImg"), zoomEl=$("cropZoom");
  const preview=$("cropPreview"), info=$("cropInfo"), warn=$("cropWarn"), errBox=$("cropError"), okBtn=$("cropOk");
  if(!dlg||!stage||!frame||!img||!zoomEl||!preview) return;   // この画面がないページでは、何もしない

  let st=null;                           // いま開いている画像の状態：{url, iw, ih, zoom, cx, cy, fw, fh, fx, fy, busy, done}
  const ptrs=new Map();                  // 触れている指・マウス：pointerId → {x, y}

  // ---- 計算（元の画像の画素を基準にする。画面の大きさが変わっても、切り取る範囲は、変わらない）----
  const cover=()=>Math.max(st.fw/st.iw,(st.fw*RATIO_H/RATIO_W)/st.ih);   // 枠いっぱいに、画像が入る（すき間ができない）最小の倍率
  const scale=()=>cover()*st.zoom;
  function rect(){                       // 切り取る範囲（元の画像の画素）
    if(!st||!st.fw) return null;
    const cw=st.fw/scale(), ch=cw*RATIO_H/RATIO_W;
    return {x:st.cx-cw/2,y:st.cy-ch/2,w:cw,h:ch};
  }
  function clamp(){                      // 画像の外が、枠に入らないようにする
    const r=rect(); if(!r) return;
    st.cx=Math.min(Math.max(st.cx,r.w/2),st.iw-r.w/2);
    st.cy=Math.min(Math.max(st.cy,r.h/2),st.ih-r.h/2);
  }
  function measure(){                    // 枠の、画面での位置と大きさ
    const s=stage.getBoundingClientRect(), f=frame.getBoundingClientRect();
    st.fw=f.width; st.fh=f.height; st.fx=f.left-s.left; st.fy=f.top-s.top;
  }
  const outWidth=r=>Math.max(MIN_OUT_W,Math.min(OUT_W,Math.floor(r.w/RATIO_W)*RATIO_W));   // 保存する画像の幅（4の倍数。高さが整数になる）

  // ---- 表示 ----
  let raf=0;
  function schedule(){ if(!raf) raf=requestAnimationFrame(()=>{raf=0;paint();}); }
  function paint(){
    if(!st||!st.fw) return;
    const s=scale(), r=rect();
    img.style.transform=`translate(${st.fx+st.fw/2-st.cx*s}px,${st.fy+st.fh/2-st.cy*s}px) scale(${s})`;
    // 参加者の画面でのイメージ：切り取る範囲を、そのまま描く（保存する画像と、同じ範囲）
    const g=preview.getContext("2d");
    g.fillStyle="#fff"; g.fillRect(0,0,preview.width,preview.height);
    g.imageSmoothingQuality="high";
    g.drawImage(img,r.x,r.y,r.w,r.h,0,0,preview.width,preview.height);
    const z=Math.round(st.zoom*100);
    if(+zoomEl.value!==z) zoomEl.value=z;
    zoomEl.setAttribute("aria-valuetext",`${z}％`);
    const ow=outWidth(r);
    info.textContent=`元の画像：${st.iw}×${st.ih}　／　切り取る範囲：${Math.round(r.w)}×${Math.round(r.h)}　／　保存する大きさ：${ow}×${ow*RATIO_H/RATIO_W}`;
    const coarse=r.w<COARSE_BELOW;
    if(warn.hidden===coarse){
      warn.hidden=!coarse;
      warn.textContent=coarse?"拡大しすぎて、画像が粗くなります。もう少し小さくするか、解像度の高いスクリーンショットを使ってください。":"";
    }
  }
  function render(){ clamp(); schedule(); }

  // ---- 操作 ----
  function panBy(dx,dy){ const s=scale(); st.cx-=dx/s; st.cy-=dy/s; render(); }   // 画面で動かした分だけ、画像が動く
  function zoomAt(next,clientX,clientY){   // 指定した点（画面の座標）が動かないように、拡大・縮小する
    const z=Math.min(Math.max(next,1),ZOOM_MAX);
    const f=frame.getBoundingClientRect(), fcx=f.left+f.width/2, fcy=f.top+f.height/2;
    const before=scale(), sx=st.cx+(clientX-fcx)/before, sy=st.cy+(clientY-fcy)/before;
    st.zoom=z;
    const after=scale();
    st.cx=sx-(clientX-fcx)/after; st.cy=sy-(clientY-fcy)/after;
    render();
  }
  function zoomCenter(next){ const f=frame.getBoundingClientRect(); zoomAt(next,f.left+f.width/2,f.top+f.height/2); }
  function fit(){ st.zoom=1; st.cx=st.iw/2; st.cy=st.ih/2; render(); }

  stage.addEventListener("pointerdown",e=>{
    if(!st||(e.pointerType==="mouse"&&e.button!==0)) return;
    try{ stage.setPointerCapture(e.pointerId); }catch(error){ /* 取れなくても、操作はできる */ }
    ptrs.set(e.pointerId,{x:e.clientX,y:e.clientY});
    stage.classList.add("is-dragging");
  });
  stage.addEventListener("pointermove",e=>{
    const p=ptrs.get(e.pointerId); if(!p||!st) return;
    const nx=e.clientX, ny=e.clientY;
    if(ptrs.size===1) panBy(nx-p.x,ny-p.y);
    else if(ptrs.size===2){              // 2本の指：つまんで拡大・縮小しながら、動かす
      const other=[...ptrs.entries()].find(([id])=>id!==e.pointerId)[1];
      const prevDist=Math.hypot(p.x-other.x,p.y-other.y), dist=Math.hypot(nx-other.x,ny-other.y);
      const prevMid={x:(p.x+other.x)/2,y:(p.y+other.y)/2}, mid={x:(nx+other.x)/2,y:(ny+other.y)/2};
      if(prevDist>0&&dist>0) zoomAt(st.zoom*dist/prevDist,prevMid.x,prevMid.y);   // 指の間にあった所が、動かないように拡大・縮小してから、
      panBy(mid.x-prevMid.x,mid.y-prevMid.y);                                      // 指の真ん中が動いた分だけ、画像も動かす
    }
    p.x=nx; p.y=ny;
  });
  const endPointer=e=>{ ptrs.delete(e.pointerId); if(!ptrs.size) stage.classList.remove("is-dragging"); };
  ["pointerup","pointercancel","lostpointercapture"].forEach(type=>stage.addEventListener(type,endPointer));
  stage.addEventListener("wheel",e=>{
    if(!st) return;
    e.preventDefault();                  // ページが動かないようにして、拡大・縮小に使う
    const unit=e.deltaMode===1?16:e.deltaMode===2?400:1, k=e.ctrlKey?0.01:0.0015;
    zoomAt(st.zoom*Math.exp(-e.deltaY*unit*k),e.clientX,e.clientY);
  },{passive:false});
  stage.addEventListener("keydown",e=>{
    if(!st) return;
    const r=rect(), step=(e.shiftKey?0.2:0.05)*r.w, s=scale();
    const move={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];   // 画像が、押した向きに動く（ドラッグと同じ）
    if(move){ e.preventDefault(); panBy(move[0]*step*s,move[1]*step*s); }
    else if(e.key==="+"||e.key==="="){ e.preventDefault(); zoomCenter(st.zoom*1.1); }
    else if(e.key==="-"||e.key==="_"){ e.preventDefault(); zoomCenter(st.zoom/1.1); }
    else if(e.key==="0"||e.key==="Home"){ e.preventDefault(); fit(); }
  });
  zoomEl.addEventListener("input",()=>{ if(st) zoomCenter(+zoomEl.value/100); });
  $("cropIn").addEventListener("click",()=>{ if(st) zoomCenter(st.zoom+0.25); });
  $("cropOut").addEventListener("click",()=>{ if(st) zoomCenter(st.zoom-0.25); });
  $("cropFit").addEventListener("click",()=>{ if(st) fit(); });
  if(typeof ResizeObserver==="function") new ResizeObserver(()=>{ if(st&&!st.busy){ measure(); render(); } }).observe(stage);

  // ---- 書き出し：切り取った範囲を、決まった大きさの画像にする ----
  const toBlob=(canvas,type,quality)=>new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error("画像を作れませんでした。")),type,quality));
  const readDataUrl=blob=>new Promise((resolve,reject)=>{ const f=new FileReader(); f.onload=()=>resolve(String(f.result)); f.onerror=()=>reject(new Error("画像を読み取れませんでした。")); f.readAsDataURL(blob); });
  function drawCrop(r,w,h){              // 一度に小さくしすぎると、ギザギザになるので、半分ずつ小さくする
    let src=img, sx=r.x, sy=r.y, sw=r.w, sh=r.h;
    while(sw/2>=w){
      const c=document.createElement("canvas"); c.width=Math.max(w,Math.round(sw/2)); c.height=Math.max(h,Math.round(sh/2));
      const g=c.getContext("2d"); g.fillStyle="#fff"; g.fillRect(0,0,c.width,c.height); g.imageSmoothingQuality="high"; g.drawImage(src,sx,sy,sw,sh,0,0,c.width,c.height);
      src=c; sx=0; sy=0; sw=c.width; sh=c.height;
    }
    const out=document.createElement("canvas"); out.width=w; out.height=h;
    const g=out.getContext("2d"); g.fillStyle="#fff"; g.fillRect(0,0,w,h); g.imageSmoothingQuality="high"; g.drawImage(src,sx,sy,sw,sh,0,0,w,h);
    return out;
  }
  let webpOk=true;                       // canvas が WebP で書き出せるか（書き出せないブラウザは、PNGを返してくる。そのときは、JPEG にする）
  async function exportImage(){
    const r=rect(); if(!r) throw new Error("画像が読み込まれていません。");
    let w=outWidth(r);
    for(let round=0;round<6;round++){
      const h=w*RATIO_H/RATIO_W, canvas=drawCrop(r,w,h);
      for(const q of [0.88,0.8,0.72,0.64,0.55,0.46]){
        let blob=await toBlob(canvas,webpOk?"image/webp":"image/jpeg",q);
        if(webpOk&&blob.type!=="image/webp"){ webpOk=false; blob=await toBlob(canvas,"image/jpeg",q); }
        if(blob.size>MAX_BYTES) continue;      // 大きすぎるときは、画質を下げる
        const dataUrl=await readDataUrl(blob);
        const okForm=/^data:image\/webp;base64,UklGR/.test(dataUrl)||/^data:image\/jpeg;base64,\/9j\//.test(dataUrl);
        if(!okForm) throw new Error("この環境では、画像を保存できる形にできませんでした。別のブラウザ（Chrome・Safari など）でお試しください。");
        return {dataUrl,width:w,height:h,bytes:blob.size,type:blob.type};
      }
      w=Math.floor(w*0.85/RATIO_W)*RATIO_W;    // それでも大きいときは、画像の大きさを小さくして、やり直す
      if(w<MIN_OUT_W*0.7) break;
    }
    throw new Error("画像が大きすぎて、保存できる大きさにできませんでした。範囲を小さくして（拡大して）お試しください。");
  }

  // ---- 開く・閉じる ----
  function showError(text){ errBox.hidden=!text; errBox.textContent=text||""; }
  const loadInto=url=>new Promise((resolve,reject)=>{
    img.onload=()=>{ img.onload=img.onerror=null; resolve(); };
    img.onerror=()=>{ img.onload=img.onerror=null; reject(new Error("この画像は読み込めません。PNG・JPEG・WebP などの画像を選んでください（iPhone の写真は、スクリーンショットか、JPEG に変換したものにしてください）。")); };
    img.src=url;
  });

  async function choose(file){
    if(st) throw new Error("切り取りの画面が、すでに開いています。");
    if(!file||!/^image\//.test(file.type||"")) throw new Error("画像のファイルを選んでください（PNG・JPEG・WebP など）。");
    if(file.size>MAX_FILE) throw new Error(`画像のファイルが大きすぎます（${Math.round(file.size/1048576)} MB。30 MB まで）。`);
    const url=URL.createObjectURL(file);
    try{
      await loadInto(url);
      const iw=img.naturalWidth, ih=img.naturalHeight;
      if(iw<MIN_SIDE||ih<MIN_SIDE) throw new Error(`画像が小さすぎます（${iw}×${ih}。縦横とも ${MIN_SIDE} 画素以上にしてください）。`);
      if(iw>MAX_SIDE||ih>MAX_SIDE||iw*ih>MAX_PIXELS) throw new Error(`画像が大きすぎます（${iw}×${ih}）。縮小してから、選んでください。`);
      st={url,iw,ih,zoom:1,cx:iw/2,cy:ih/2,fw:0,fh:0,fx:0,fy:0,busy:false,done:null};
      img.style.width=`${iw}px`; img.style.height=`${ih}px`;
      ptrs.clear(); stage.classList.remove("is-dragging"); showError(""); okBtn.disabled=false; warn.hidden=true;
      const closed=new Promise(resolve=>{ st.done=resolve; });
      if(typeof dlg.showModal==="function") dlg.showModal(); else dlg.setAttribute("open","");
      measure(); fit();
      $("cropTitle").focus({preventScroll:true});   // 最初の操作の場所（見出し）。枠に、いきなり、フォーカスの線が出ないように
      return await closed;
    }catch(error){
      cleanup(url);
      throw error;
    }
  }
  function cleanup(url){
    const u=st&&st.url?st.url:url;
    if(u) URL.revokeObjectURL(u);
    st=null; ptrs.clear();
    img.removeAttribute("src"); img.style.transform="";
  }
  function finish(result){               // 決定・キャンセルのボタン：画面を閉じて、結果を返す
    const done=st&&st.done;
    cleanup();
    if(dlg.open) dlg.close();
    if(done) done(result);
  }
  okBtn.addEventListener("click",async()=>{
    if(!st||st.busy) return;
    const mine=st;
    mine.busy=true; okBtn.disabled=true; showError("");
    try{
      const result=await exportImage();
      if(st===mine) finish(result);    // 書き出しのあいだに、画面が閉じられていたら（Esc など）、結果は使わない
    }catch(error){
      console.error(error);
      if(st===mine){ mine.busy=false; okBtn.disabled=false; showError(error.message||"画像を作れませんでした。"); }
    }
  });
  $("cropCancel").addEventListener("click",()=>{ if(st&&!st.busy) finish(null); });
  // Esc キーなど、ボタン以外で閉じられたとき：キャンセルとして扱う
  dlg.addEventListener("close",()=>{ if(!st) return; const done=st.done; cleanup(); if(done) done(null); });

  window.MapCrop={choose,rect:()=>{const r=rect();return r?{...r,zoom:st.zoom,iw:st.iw,ih:st.ih}:null;},RATIO_W,RATIO_H,OUT_W,MAX_BYTES};
})();
