// Old and new ownership code on the same made-up launches: any difference is printed.
const NEW='C:/dev/.orch/harbor/slot-1/app/src/main/providers/delegations.js', OLD='C:/dev/harbor/app/src/main/providers/delegations.js';
const n=require(NEW), o=require(OLD);
let seed=7; const r=(k)=>{seed=(seed*1103515245+12345)&0x7fffffff;return seed%k;};
const cwds=['C:\\w\\a','C:/w/A','C:\\w\\b','/w/c']; const uuid=(i)=>`01a0b692-1d84-7d53-98c0-${String(i).padStart(12,'0')}`;
let diffs=0, linked=0, rounds=4000, kinds={};
for(let k=0;k<rounds;k++){
  const rows=[]; const N=3+r(9);
  for(let i=0;i<N;i++) rows.push({id:uuid(i),provider:'codex',cwd:cwds[r(4)],lastWriteMs:1e6+r(9e5),lineage:{kind:r(5)?'exec':'interactive',startedMs:1e6+r(6)*700+r(3)*20000,...(r(6)?{}:{parentThreadId:uuid(r(N))}),...(r(4)?{}:{forkedFromId:uuid(r(N))})},signal:{}});
  const cmd=()=>{const c=[()=>'codex exec "do it"',()=>`codex exec resume ${uuid(r(N))} "go on"`,()=>`codex exec --cd ${cwds[r(4)]} "x"`,()=>'codex exec --ephemeral "x"',()=>'ls -la',()=>`cd ${cwds[r(4)]} && codex exec "y"; codex exec "z"`,()=>`codex exec --json "q"`]; return c[r(c.length)]();};
  const parents=[]; for(let i=0;i<1+r(4);i++) parents.push({id:r(3)?`p${i}`:uuid(r(N)),cwd:cwds[r(4)],background:{tasks:Array.from({length:1+r(4)},(_,t)=>({id:`t${i}-${t}`,command:cmd(),startedMs:1e6+r(6)*700,...(r(2)?{}:{endedMs:1e6+30000+r(9)*1000}),...(r(5)?{}:{threadId:uuid(r(N))})}))}});
  const clone=(x)=>JSON.parse(JSON.stringify(x));
  // the worker's order: first some parents, then all, then without those that turned out to be children
  const run=(m,shared)=>{const R=clone(rows),P=clone(parents);const pass=shared?m.createDispatchPass(R):null;const L=(p)=>shared?m.linkDispatches(p,R,pass):m.linkDispatches(p,R);
    const a=L(P.slice(0,1)); const out=[JSON.stringify(a)]; let b=L(P); out.push(JSON.stringify(b)); const still=P.filter(p=>!b.delegatedBy[p.id]); b=L(still); out.push(JSON.stringify(b)); out.push(JSON.stringify(m.buildDelegationGroups(still,R,2e6,b))); return out;};
  const A=run(o,false),B=run(n,true); linked+=Object.keys(JSON.parse(A[1]).delegatedBy).length;
  if(A.some((x,i)=>x!==B[i])){diffs++; if(diffs<3)console.log(A.findIndex((x,i)=>x!==B[i]),A,B);}
}
console.log(`${rounds} random cases, ${linked} links made, differences: ${diffs}`);
