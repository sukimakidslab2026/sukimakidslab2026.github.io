// テスト用の、supabase-js の代わり（このサイトが使う分だけ）。通信は、すべて fetch で、本物と同じ形の URL に送る（テスト側が、context.route で受ける）
(function(){
 function createClient(url,key){
  const base=url+"/rest/v1/";
  const tokenKey=()=>Object.keys(localStorage).find(k=>/^sb-.+-auth-token$/.test(k));
  const session=()=>{try{const k=tokenKey();return k?JSON.parse(localStorage.getItem(k)):null;}catch(e){return null;}};
  const hdr=extra=>({"apikey":key,"Authorization":"Bearer "+((session()||{}).access_token||key),"Content-Type":"application/json",...(extra||{})});
  async function call(method,path,body,extra){
   let r;
   try{r=await fetch(base+path,{method,headers:hdr(extra),body:body===undefined?undefined:JSON.stringify(body)});}
   catch(e){return {data:null,error:{message:"Failed to fetch",status:0}};}
   const text=await r.text();let json=null;try{json=text?JSON.parse(text):null;}catch(e){}
   if(!r.ok)return {data:null,error:{message:(json&&json.message)||r.statusText,details:(json&&json.details)||null,hint:(json&&json.hint)||null,code:(json&&json.code)||String(r.status),status:r.status}};
   return {data:json,error:null};
  }
  function from(table){
   const q={p:[],h:{}};
   const b={
    select(c){q.p.push("select="+encodeURIComponent(c||"*"));return b;},
    order(c,o){q.p.push("order="+c+"."+(o&&o.ascending===false?"desc":"asc"));return b;},
    range(a,z){q.h.Range=a+"-"+z;return b;},
    eq(c,v){q.p.push(c+"=eq."+encodeURIComponent(v));return b;},
    ilike(c,v){q.p.push(c+"=ilike."+encodeURIComponent(v));return b;},
    gte(c,v){q.p.push(c+"=gte."+encodeURIComponent(v));return b;},
    lt(c,v){q.p.push(c+"=lt."+encodeURIComponent(v));return b;},
    then(res,rej){return call("GET",table+(q.p.length?"?"+q.p.join("&"):""),undefined,q.h).then(res,rej);}
   };
   return b;
  }
  return {
   rpc:(name,args)=>call("POST","rpc/"+name,args||{}),
   from,
   auth:{
    async getSession(){return {data:{session:session()},error:null};},
    async signInWithPassword(c){const r=await fetch(url+"/auth/v1/token?grant_type=password",{method:"POST",headers:{apikey:key,"Content-Type":"application/json"},body:JSON.stringify(c)});const j=await r.json();if(!r.ok)return {data:null,error:{message:j.msg||"error",code:j.error_code||"invalid_credentials",status:r.status}};localStorage.setItem("sb-test-auth-token",JSON.stringify(j));return {data:{session:j},error:null};},
    async signOut(){const k=tokenKey();if(k)localStorage.removeItem(k);return {error:null};},
    async updateUser(attrs){const r=await fetch(url+"/auth/v1/user",{method:"PUT",headers:hdr(),body:JSON.stringify(attrs)});const j=await r.json().catch(()=>({}));if(!r.ok)return {data:null,error:{message:j.msg||j.message||"error",code:j.error_code||j.code||String(r.status),status:r.status}};return {data:{user:j},error:null};}
   }
  };
 }
 window.supabase={createClient};
})();
