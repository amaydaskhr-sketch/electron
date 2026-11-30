'use strict';
// The phone-facing upload website. Pure string builder: used by the local Node server and the Cloudflare Worker.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function uploadPage(title, { maxFiles = 20, maxMb = 50, blurb = '', netError = 'Connection problem. Please try again.' } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>
:root{--bg:#0f1226;--card:#1a1e3c;--ink:#f3f4ff;--mut:#9aa0cf;--acc:#6c8cff;--ok:#38d39f;--err:#ff6b81}
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(1200px 600px at 50% -10%,#2a3070,var(--bg));color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;justify-content:center;padding:max(20px,env(safe-area-inset-top)) 16px 32px}
main{width:100%;max-width:460px}h1{font-size:24px;margin:18px 0 4px}p{color:var(--mut);margin:0 0 18px}
.card{background:var(--card);border-radius:20px;padding:18px;box-shadow:0 10px 40px #0006}
.drop{display:flex;flex-direction:column;align-items:center;gap:6px;border:2px dashed #4a52a0;border-radius:16px;padding:28px 12px;text-align:center;cursor:pointer}
.drop b{font-size:18px}.drop span{color:var(--mut);font-size:14px}
input[type=file]{display:none}
.row{display:flex;gap:10px;margin-top:12px}
button,.btn{flex:1;border:0;border-radius:14px;padding:14px;font:600 16px inherit;font-family:inherit;color:#fff;background:var(--acc);text-align:center;cursor:pointer}
.btn.alt{background:#2b3170}button:disabled{opacity:.5}
ul{list-style:none;margin:14px 0 0;padding:0}li{background:#12163a;border-radius:12px;padding:8px 12px;margin-bottom:8px;font-size:14px;display:flex;align-items:center;gap:10px}li img{width:40px;height:40px;object-fit:cover;border-radius:8px}li span:nth-child(2){flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bar{height:6px;background:#12163a;border-radius:6px;overflow:hidden;margin-top:14px;display:none}.bar i{display:block;height:100%;width:0;background:var(--acc);transition:width .2s}
#msg{margin-top:14px;font-weight:600;text-align:center}.ok{color:var(--ok)}.err{color:var(--err)}
</style></head><body><main>
<h1>Send to PC</h1><p>${esc(blurb || 'Choose PDFs or photos and they will be delivered to the computer you scanned.')}</p>
<div class="card">
<label class="drop" for="f"><b>Tap to choose files</b><span>PDF, JPG, PNG, WebP · up to ${maxMb} MB each</span></label>
<input id="f" type="file" multiple accept="application/pdf,image/*">
<input id="c" type="file" accept="image/*" capture="environment">
<div class="row"><label class="btn alt" for="c">📷 Camera</label><button id="s" disabled>Send</button></div>
<ul id="l"></ul><div class="bar" id="b"><i></i></div><div id="msg"></div>
</div>
<script>
const MAXN=${maxFiles},MAXB=${maxMb}*1048576,NETERR=${JSON.stringify(netError)};
const files=[];const $=i=>document.getElementById(i);
function msg(t,c){const m=$('msg');m.className=c||'';m.textContent=t}
function add(list){let big=0;for(const f of list){if(f.size>MAXB){big++;continue}if(files.length<MAXN)files.push(f)}render();if(big)msg(big+' file(s) skipped: larger than ${maxMb} MB','err')}
function render(){const l=$('l');l.textContent='';files.forEach(f=>{const li=document.createElement('li');if(f.type.startsWith('image/')){const im=document.createElement('img');im.src=URL.createObjectURL(f);li.append(im)}const a=document.createElement('span');a.textContent=f.name;const b=document.createElement('span');b.textContent=f.size>=1048576?(f.size/1048576).toFixed(1)+' MB':Math.max(1,Math.round(f.size/1024))+' KB';li.append(a,b);l.append(li)});$('s').disabled=!files.length;$('s').textContent=files.length?'Send '+files.length+' file'+(files.length>1?'s':''):'Send'}
$('f').onchange=e=>{add(e.target.files);e.target.value=''};$('c').onchange=e=>{add(e.target.files);e.target.value=''};
function sendOne(f,progress){return new Promise(res=>{const fd=new FormData();fd.append('file',f,f.name);const x=new XMLHttpRequest();x.open('POST',location.pathname.replace(/\\/$/,'')+'/upload');
x.upload.onprogress=e=>{if(e.lengthComputable)progress(e.loaded/e.total)};
x.onload=()=>{let r={};try{r=JSON.parse(x.responseText)}catch(_){}res(x.status===200?{ok:true}:{ok:false,error:r.error||'Upload failed'})};
x.onerror=()=>res({ok:false,error:NETERR});x.send(fd)})}
$('s').onclick=async()=>{const queue=files.slice(),total=queue.length,bar=$('b');let done=0,failed=0,err='';bar.style.display='block';$('s').disabled=true;msg('');
for(const f of queue){const r=await sendOne(f,p=>{bar.firstChild.style.width=((done+failed+p)/total*100)+'%'});if(r.ok){done++;files.splice(files.indexOf(f),1)}else{failed++;err=r.error}bar.firstChild.style.width=((done+failed)/total*100)+'%'}
render();if(done&&!failed)msg('✓ Sent '+done+' file'+(done>1?'s':'')+' to the PC','ok');else if(done)msg('Sent '+done+', failed '+failed+': '+err,'err');else msg(err,'err')};
</script></main></body></html>`;
}

module.exports = { uploadPage, esc };
