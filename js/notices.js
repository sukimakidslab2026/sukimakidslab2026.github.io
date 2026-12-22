// お知らせ：管理画面の「お知らせ」で登録したものを、ページの上に出す（データベースの site_notices_for）。
// ・どのページに出すかは、<div id="siteNotices" data-page="top|rally|survey|gallery"> の data-page で決まります。
// ・文章は、すべて textContent で入れます（HTMLとしては、解釈しません）。リンクは、SQLと同じ形（https:// または / で始まる）だけを使います。
// ・取得できなかったとき（SQLが未実行・通信できない・お知らせがない）は、何も出しません。ページの動作は、止めません。
(function(){
 const box=document.getElementById("siteNotices");
 if(!box||!window.SUPABASE_URL||!window.SUPABASE_ANON_KEY)return;
 const page=box.getAttribute("data-page");
 if(!/^(?:top|rally|survey|gallery)$/.test(page||""))return;
 // お知らせのリンクの形（sql/schema.sql の rally_valid_notice_link と、admin/app.js の NOTICE_LINK_* と、同じ形にそろえています）
 const NOTICE_LINK_HTTPS=/^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]{1,5})?(\/[A-Za-z0-9._~:/?#@!$&()*+,;=%-]*)?$/;
 const NOTICE_LINK_PATH=/^\/[A-Za-z0-9._~:/?#@!$&()*+,;=%-]*$/;
 const linkOk=u=>typeof u==="string"&&u.length<=500&&(NOTICE_LINK_HTTPS.test(u)||(NOTICE_LINK_PATH.test(u)&&u.slice(0,2)!=="//"));
 const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
 function render(list){
  box.textContent="";
  for(const x of list.slice(0,5)){
   if(!x||typeof x.title!=="string"||!x.title)continue;
   const important=x.style==="important";
   const card=el("article","site-notice"+(important?" is-important":""));
   const head=el("p","site-notice-title");
   if(important)head.appendChild(el("span","site-notice-badge","重要"));
   head.appendChild(document.createTextNode(x.title));
   card.appendChild(head);
   if(typeof x.body==="string"&&x.body)card.appendChild(el("p","site-notice-body",x.body));
   if(linkOk(x.link_url)){
    const a=el("a","site-notice-link",typeof x.link_label==="string"&&x.link_label?x.link_label:"詳しく見る");
    a.href=x.link_url;
    if(x.link_url.charAt(0)!=="/"){a.target="_blank";a.rel="noopener noreferrer";}
    card.appendChild(a);
   }
   box.appendChild(card);
  }
  box.hidden=!box.firstChild;
 }
 const ctl=typeof AbortController==="function"?new AbortController():null;
 const timer=ctl?setTimeout(()=>ctl.abort(),8000):0;
 fetch(`${window.SUPABASE_URL}/rest/v1/rpc/site_notices_for`,{
  method:"POST",cache:"no-store",signal:ctl?ctl.signal:undefined,
  headers:{"Content-Type":"application/json",apikey:window.SUPABASE_ANON_KEY,Authorization:`Bearer ${window.SUPABASE_ANON_KEY}`},
  body:JSON.stringify({p_page:page})
 }).then(r=>r.ok?r.json():[]).then(list=>{if(Array.isArray(list))render(list);}).catch(()=>{}).finally(()=>clearTimeout(timer));
})();
