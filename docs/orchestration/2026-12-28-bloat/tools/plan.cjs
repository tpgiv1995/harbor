// The plan meter, today's code and the new, on the real logs. The network is a stub: no request leaves. Read only.
const fs=require('fs'),path=require('path'),os=require('os');
const make=(app)=>require(app+'/app/src/main/providers/plan-usage.js').createPlanUsageProvider;
const OLD=make('C:/dev/harbor'),NEW=make('C:/dev/.orch/harbor/slot-1');
const profiles=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.harbor','config.json'),'utf8')).profiles||[];
const counted=()=>{const c={stat:0,open:0,readdir:0},seen=new Map();const io=new Proxy(fs.promises,{get(t,k){const f=t[k];if(typeof f!=='function')return f;return async(...a)=>{if(k in c&&/[\\/]sessions([\\/]|$)/.test(String(a[0])))c[k]++;const r=await f.apply(t,a);if(k==='stat'&&/rollout-.*\.jsonl$/.test(String(a[0])))seen.set(String(a[0]),r.mtimeMs);return r;};}});return{io,c,seen};};
const show=(p)=>p.map(x=>`${x.label}: ${(x.windows||[]).map(w=>`${w.kind||w.label||''} ${w.usedPct}`).join(' / ')||'none'} [${x.source}${x.stale?' stale':''}] ${x.updatedAt||''}`);
(async()=>{
 const t=Date.now(),clock=()=>t; let asked=0;
 const down=async()=>{asked++;throw new Error('off');};
 const run=async(label,mk,opt)=>{const k=counted();const pr=mk({usageProvider:{getUsage:async()=>null},profiles,io:k.io,now:clock,fetchImpl:down,...opt});const s=performance.now();const p=await pr.getCodexPlans();const ms=Math.round(performance.now()-s);const again=performance.now();const b={...k.c};await pr.getCodexPlans();console.log(label,`${ms} ms`,JSON.stringify(b),'second call adds',JSON.stringify({stat:k.c.stat-b.stat,open:k.c.open-b.open}),Math.round(performance.now()-again)+' ms');return{p:show(p),k};};
 const a=await run('today, endpoint down   ',OLD,{});
 const logs=()=>[...a.k.seen].map(([file,mtimeMs])=>({file,mtimeMs,sessionId:file.slice(-42,-6)}));
 const b=await run('new, endpoint down     ',NEW,{codexLogs:logs});
 const c=await run('new, no list to go by  ',NEW,{});
 for(let i=0;i<a.p.length;i++)console.log(a.p[i]===b.p[i]&&a.p[i]===c.p[i]?'SAME ':'DIFF ',a.p[i],a.p[i]===b.p[i]?'':'| '+b.p[i],a.p[i]===c.p[i]?'':'| '+c.p[i]);
 const ok=async(u)=>({ok:true,status:200,headers:{get:()=>null},json:async()=>/reset/.test(String(u))?{credits:[],available_count:0}:{plan_type:'pro',rate_limit:{primary_window:{used_percent:44,limit_window_seconds:18000,reset_at:Math.floor(t/1000)+9000},secondary_window:{used_percent:55,limit_window_seconds:604800,reset_at:Math.floor(t/1000)+90000}}}});
 const d=await run('today, endpoint answers',OLD,{fetchImpl:ok}),e=await run('new, endpoint answers  ',NEW,{fetchImpl:ok,codexLogs:logs});
 for(let i=0;i<d.p.length;i++)console.log(d.p[i]===e.p[i]?'SAME ':'DIFF ',d.p[i],d.p[i]===e.p[i]?'':'| '+e.p[i]);
})().catch(e=>{console.error(e);process.exit(1)});
