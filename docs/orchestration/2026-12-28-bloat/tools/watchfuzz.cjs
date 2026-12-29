// Random changes to a made-up store, with Windows' own events. After each round the list kept by the watching code must equal
// the list a fresh start reads. Old code and new code watch the same store. Usage: node watchfuzz.cjs <seed> <seconds>
const fs=require('fs'),path=require('path'),os=require('os');const fsp=fs.promises;
let seed=Number(process.argv[2]||1);const SECS=Number(process.argv[3]||50);const r=(k)=>{seed=(seed*1103515245+12345)&0x7fffffff;return (seed>>8)%k;};
const OLD=require('C:/dev/.harbor-scratch/catalog/old/app/src/main/providers/provider-history.js').createProviderHistory,NEW=require('C:/dev/.orch/harbor/slot-1/app/src/main/providers/provider-history.js').createProviderHistory;
const box=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'watchfuzz-'));const homes=['h1','h2'].map(h=>path.join(box,h));const cursor=path.join(box,'cur','projects'),out=path.join(box,'outside');fs.mkdirSync(out,{recursive:true});fs.mkdirSync(cursor,{recursive:true});
let n=0;const uid=()=>`01a0b692-1d84-7d53-98c0-${String(++n).padStart(12,'0')}`,cid=()=>`8c0b1f18-55d5-4a11-9f00-${String(++n).padStart(12,'0')}`;
const days=['2026/11/30','2026/12/26','2026/12/27','2026/12/28'];const line=(o)=>JSON.stringify(o)+'\n';
const mk=(home,day)=>{const id=uid(),dir=path.join(home,'sessions',...day.split('/'));fs.mkdirSync(dir,{recursive:true});const f=path.join(dir,`rollout-2026-12-28T20-17-42-${id}.jsonl`);fs.writeFileSync(f,line({timestamp:'2026-12-28T20:17:42Z',type:'session_meta',payload:{id,cwd:'C:\\w\\a',originator:'codex_cli_rs'}})+line({timestamp:'2026-12-28T20:17:43Z',type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'job '+n}]}}));return f;};
const mkCur=(proj)=>{const id=cid(),d=path.join(cursor,proj,'agent-transcripts',id);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,id+'.jsonl'),line({role:'user',message:{content:[{type:'text',text:'chat '+n}]}}));};
for(const h of homes)for(const d of days)for(let i=0;i<30;i++)mk(h,d);for(const p of['c-w-a','c-w-b'])for(let i=0;i<8;i++)mkCur(p);
const logs=()=>{const a=[];const go=(d)=>{for(const e of fs.readdirSync(d,{withFileTypes:true}))e.isDirectory()?go(path.join(d,e.name)):a.push(path.join(d,e.name));};for(const h of homes)if(fs.existsSync(path.join(h,'sessions')))go(path.join(h,'sessions'));return a;};
const cur=()=>fs.readdirSync(cursor).flatMap(p=>{const d=path.join(cursor,p,'agent-transcripts');return fs.existsSync(d)?fs.readdirSync(d).map(x=>path.join(d,x)):[];});
let parked=[];const pick=(a)=>a[r(a.length)];const count={};
const ops={create:()=>mk(pick(homes),pick(days)),append:()=>{const f=pick(logs());f&&fs.appendFileSync(f,line({timestamp:'2026-12-28T21:00:00Z',type:'event_msg',payload:{type:'x'}}));},remove:()=>{const f=pick(logs());f&&fs.unlinkSync(f);},
 archive:()=>{const f=pick(logs());if(!f)return;const a=path.join(homes.find(h=>f.startsWith(h)),'archived_sessions');fs.mkdirSync(a,{recursive:true});fs.renameSync(f,path.join(a,path.basename(f)));},
 dayOut:()=>{const d=path.join(pick(homes),'sessions',...pick(days).split('/'));if(fs.existsSync(d)){const to=path.join(out,'d'+(++n));fs.renameSync(d,to);parked.push([to,d]);}},dayIn:()=>{const p=parked.shift();if(p&&fs.existsSync(path.dirname(p[1]))&&!fs.existsSync(p[1]))fs.renameSync(p[0],p[1]);},
 monthOut:()=>{const d=path.join(pick(homes),'sessions','2026','12');if(fs.existsSync(d)){const to=path.join(out,'m'+(++n));fs.renameSync(d,to);parked.push([to,d]);}},newMonth:()=>mk(pick(homes),`2027/0${1+r(3)}/0${1+r(3)}`),
 chat:()=>mkCur(pick(['c-w-a','c-w-b','c-w-c'])),chatGone:()=>{const c=pick(cur());c&&fs.rmSync(c,{recursive:true});},projGone:()=>{const p=pick(fs.readdirSync(cursor));p&&fs.rmSync(path.join(cursor,p),{recursive:true});},
 root:()=>{const s=path.join(pick(homes),'sessions');if(fs.existsSync(s)){const to=path.join(out,'r'+(++n));fs.renameSync(s,to);parked.push([to,s]);}}};
const often=['create','create','append','append','append','append','remove','archive','dayOut','dayIn','dayIn','monthOut','newMonth','chat','chat','chatGone','projGone','dayIn'];
const real=fsp.stat;let who=null;const stats={old:0,new:0};fsp.stat=function(f,...a){if(who&&/\.jsonl$/.test(String(f)))stats[who]++;return real.call(fsp,f,...a);};
const opt=()=>({homedir:path.join(box,'nobody'),codexRoots:homes.map((h,i)=>({root:path.join(h,'sessions'),profileId:'p'+i,configHome:h})),cursorRoot:cursor,metadataFile:path.join(box,'meta.json'),debounceMs:15});
const wait=(ms)=>new Promise(x=>setTimeout(x,ms));const key=(rows)=>rows.map(x=>[x.id,x.path,x.lastWriteMs,x.firstPrompt,x.archived,x.profileId].join('|'));
(async()=>{const a=OLD(opt()),b=NEW(opt());a.start();b.start();await a.listSessions({knownCwds:[]});await b.listSessions({knownCwds:[]});let rounds=0,badOld=0,badNew=0,files=0;const t0=Date.now();
 while(Date.now()-t0<SECS*1000){const did=[];for(let i=0;i<1+r(3);i++){const o=r(40)===0?'root':pick(often);try{ops[o]();did.push(o);count[o]=(count[o]||0)+1;}catch(e){did.push(o+'!'+e.code);}}
  await wait(110);const list=async(x,w)=>{who=w;const y=key(await x.listSessions({knownCwds:[]}));who=null;return y;};
  const j=OLD(opt());const truth=key(await j.listSessions({knownCwds:[]}));j.close();const A=await list(a,'old'),B=await list(b,'new');rounds++;files+=truth.length;
  const say=(L)=>`${L.filter(x=>!truth.includes(x)).length} wrong, ${truth.filter(x=>!L.includes(x)).length} missing${L.length===truth.length&&!L.some(x=>!truth.includes(x))?' (order only)':''}`;
  if(A.join('\n')!==truth.join('\n'))badOld++;if(B.join('\n')!==truth.join('\n')){badNew++;if(badNew<4)console.log('round',rounds,'after',did.join(','),'new:',say(B),'| old:',say(A));}}
 a.close();b.close();console.log(`seed ${process.argv[2]}: ${rounds} rounds, about ${Math.round(files/rounds)} logs; rounds with a wrong list: old ${badOld}, new ${badNew}; log checks: old ${stats.old}, new ${stats.new}; ${JSON.stringify(count)}`);await wait(200);fs.rmSync(box,{recursive:true,force:true});process.exit(0);})().catch(e=>{console.error(e);process.exit(1)});
