const fs=require('fs'), path=require('path'), http=require('http');
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const getJson=(p)=>new Promise((res,rej)=>{http.get({host:'127.0.0.1',port:9222,path:p},(r)=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>{try{res(JSON.parse(b))}catch(e){rej(e)}})}).on('error',rej)});
(async()=>{
 const ts=(await getJson('/json/list')).filter(t=>/game\/index/.test(t.url));
 const ws=new WebSocket(ts[0].webSocketDebuggerUrl); let id=0,pending=new Map();
 const send=(m,p)=>new Promise(res=>{const i=++id;pending.set(i,res);ws.send(JSON.stringify({id:i,method:m,params:p||{}}))});
 ws.onmessage=e=>{const m=JSON.parse(String(e.data));if(m.id&&pending.has(m.id)){pending.get(m.id)(m.result);pending.delete(m.id)}};
 await new Promise(r=>ws.addEventListener('open',r)); await send('Runtime.enable');
 const ev=async(x)=>{const r=await send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,timeout:120000});return r&&r.result?r.result.value:r};
 const out=await ev(`(async()=>{
  const b=await window.pulse.phira.import('39468');const rf=await window.pulse.local.readFile(b.data.audioPath);
  const ctx=new AudioContext();const audio=await ctx.decodeAudioData(rf.data);const sr=audio.sampleRate;
  const mono=PulseAnalysis.toMono(audio).slice(0,audio.sampleRate*30);
  const an=PulseAnalysis.onsetEnvelope(mono,sr);
  const raw=PulseAnalysis.estimateTempo(an.drum,an.frameTime);
  const cands=[raw.bpm/2,raw.bpm*2/3,raw.bpm,raw.bpm*3/2,raw.bpm*2];
  return {raw,cands:cands.map(v=>({v:Math.round(v*100)/100,g:Math.round(PulseAnalysis.gridStrength(an.drum,an.frameTime,v)*1000)/1000}))};
 })()`);
 console.log(JSON.stringify(out,null,1)); ws.close();
})();
