const fs=require('fs'),path=require('path'),http=require('http');
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const getJson=(p)=>new Promise((res,rej)=>{http.get({host:'127.0.0.1',port:9222,path:p},(r)=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>{try{res(JSON.parse(b))}catch(e){rej(e)}})}).on('error',rej)});
(async()=>{
 const ts=(await getJson('/json/list')).filter(t=>/game\/index/.test(t.url));
 const ws=new WebSocket(ts[0].webSocketDebuggerUrl);let id=0,p=new Map();
 const send=(m,q)=>new Promise(res=>{const i=++id;p.set(i,res);ws.send(JSON.stringify({id:i,method:m,params:q||{}}))});
 ws.onmessage=e=>{const m=JSON.parse(String(e.data));if(m.id&&p.has(m.id)){p.get(m.id)(m.result);p.delete(m.id)}};
 await new Promise(r=>ws.addEventListener('open',r));await send('Page.enable');
 const ev=async(x)=>{const r=await send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true});return r&&r.result?r.result.value:r};
 await ev(`(()=>{const ly=document.querySelector('#lyric-stage');ly.classList.remove('empty');const st=document.querySelector('#lyric-stack');st.innerHTML='';['I wanna dance','말해줘 say it back','We go up up up'].forEach((t,i)=>{const d=document.createElement('div');d.className='lyric-line '+(i===1?'cur':i===0?'d1':'d2');d.textContent=t;d.style.top=(i*58-29)+'px';st.appendChild(d)});return 1})()`);
 await ev(`(()=>{const sw=document.querySelector('#ly-sweep');sw.animate([{transform:'translateX(-135%) skewX(-14deg)',opacity:0},{opacity:1,offset:.32},{transform:'translateX(135%) skewX(-14deg)',opacity:0}],{duration:420,easing:'cubic-bezier(.16,.84,.26,1)'});document.querySelector('#lyric-stage').classList.add('hit');return 1})()`);
 await sleep(90);
 const r=await send('Page.captureScreenshot',{format:'png'});
 fs.writeFileSync(path.join(__dirname,'shots','v13-lyric-sweep.png'),Buffer.from(r.data,'base64'));
 ws.close();
})();
