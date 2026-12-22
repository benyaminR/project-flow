// PROTOTYPE, throwaway. Question: "Native or web: which one feels right?" (issue 47).
// The Node process beside the UI, shared by every version: it plays made-up runs and sends ready-to-draw JSON.
//   node helper.mjs          one JSON snapshot per line on stdout, commands on stdin (native app)
//   node helper.mjs --http   serves page.html, prints its address (web, own window)
//   node helper.mjs --open   the same, and opens it in the default browser (web, tab)
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ---------- fake flows ----------
const BODY=[['install',.6],['implement',14],['gate',3],['review',6],['review_gate',3],['merge',.3],['full_gate',5],['close_issue',.1]]
const LOCKED=new Set(['merge','full_gate'])
const I=(id,title,...deps)=>({id,title,deps})
const POT=[I(101,'Sign up and log in'),I(102,'Recipe list on home',101),I(103,'Create a recipe',101),I(108,'Invite friends',101),I(104,'Recipe photos',103),I(105,'Search recipes',102),I(112,'Push notifications',108),I(106,'Save a recipe',102),I(107,'Shopping list',103),I(109,'Plan a potluck',103,108),I(110,'Who brings what',109),I(111,'Comments',102),I(113,'Potluck reminders',109,112),I(117,'Notification settings',112),I(114,'Import from a link',103),I(115,'Profile page',101),I(116,'Share a recipe link',102)]
const AREAS=['Recipes','Friends','Potlucks','Shopping','Profile','Search','Alerts','Photos','Admin'],FEAT=['basics','list','editing','sharing','settings']
const BIG=[];AREAS.forEach((a,k)=>FEAT.forEach((f,j)=>{const id=201+k*5+j,b=201+k*5;BIG.push(I(id,a+': '+f,...(j===0?(k?[201+Math.floor((k-1)/2)*5]:[]):j===4?[b+1,b+2]:j===3?[b+2]:[b])))}))
const nodes=(...a)=>a.map(([id,dur,ask])=>({id,dur,ask}))
const PRE=nodes(['tools',.1],['discover',.2],['install',1.5],['baseline',6]),POST=nodes(['spec_review',7],['naming_audit',4],['open_pr',.3])
const RUNS={
 small:{name:'Potluck, first slice',flow:'potluck-88',pre:PRE,items:POT.slice(0,6),post:POST,fails:{105:['gate']}},
 main:{name:'Potluck',flow:'potluck-100',pre:PRE,items:POT,post:POST,fails:{112:['gate','gate','gate'],103:['gate'],109:['full_gate']}},
 big:{name:'Potluck, everything',flow:'potluck-200',pre:PRE,items:BIG,post:POST,fails:{217:['gate','review_gate','gate'],206:['gate']}},
 flat:{name:'Idea to spec',flow:'idea-to-spec',pre:nodes(['read_repo',2],['research',9],['ask_questions',12,true],['write_spec',8],['check_spec',1],['create_issues',1]),items:null,post:[],fails:{}},
}
const SCENES=[['Just started','small',22],['17 items, all fine','main',92],['One gave up, rest running','main',150],['Run waits for you','main',9999],['Finished','small',9999],['45 items','big',325],['No for-each','flat',7],['No for-each, asks you','flat',15]]
// ---------- simulate each run once: every step gets a start and an end ----------
function simulate(r){
 let t=0;const seq=n=>{n.start=t;t+=n.dur;n.end=t}
 r.pre=r.pre.map(n=>({...n}));r.post=r.post.map(n=>({...n}));r.pre.forEach(seq)
 if(r.items){
  let slot=0,holder=null;const queue=[],its=r.items=r.items.map((x,k)=>({...x,runs:[],waits:[],plan:plan(x,r.fails[x.id],k)})),by=r.by=Object.fromEntries(its.map(x=>[x.id,x]))
  const dead=x=>x.gave||x.deps.some(d=>dead(by[d]))
  while(!its.every(x=>x.end!=null||dead(x))){
   for(const x of its)if(x.start==null&&slot<3&&x.deps.every(d=>by[d].end!=null&&!by[d].gave)){x.start=t;x.p=0;slot++}
   for(const x of its){if(x.start==null||x.end!=null)continue
    const s=x.plan[x.p];if(!x.cur){
     if(LOCKED.has(s.id)&&holder!==x){if(!queue.includes(x)){queue.push(x)}if(holder||queue[0]!==x){if(!x.w)x.waits.push(x.w={from:t,to:1e9});continue}queue.shift();holder=x;x.lock=(x.lock||[]);x.lock.push({from:t,to:1e9})}
     if(x.w){x.w.to=t;x.w=null}
     x.runs.push(x.cur={id:s.id,start:t,end:t+s.dur,ok:s.ok})}
    if(t>=x.cur.end-1e-6){x.cur.end=t;const ok=x.cur.ok;x.cur=null;x.p++
     if(holder===x&&(!ok||s.id==='full_gate')){holder=null;x.lock.at(-1).to=t}
     if(x.p>=x.plan.length){x.end=t;x.gave=!ok;slot--}}}
   t+=.1}
  r.gave=its.some(x=>x.gave)}
 r.fe=t;if(!r.gave)r.post.forEach(seq);r.end=t
}
function plan(x,f=[],k){f=[...f];const out=[];let i=0,n=0;for(;;){const[id,d]=BODY[i];const jit=.7+((k*37+i*13)%10)/14
 const ok=f[0]!==id;if(id==='implement')n++;out.push({id,dur:Math.max(.1,d*jit*(id==='implement'&&n>1?.5:1)),ok});if(ok){if(++i===BODY.length)return out}else{f.shift();if(n===3)return out;i=1}}}
Object.values(RUNS).forEach(simulate)
// ---------- the run at time t ----------
const words=s=>s.replaceAll('_',' '),dur=m=>m<1?Math.max(1,Math.round(m*60))+'s':m<60?Math.floor(m)+'m':Math.floor(m/60)+'h '+String(Math.floor(m%60)).padStart(2,'0')+'m'
const ord=n=>['','','2nd try','3rd try'][n]||n+'th try',CHECK={gate:'unit_tests',review_gate:'lint',full_gate:'integration_tests'}
function snap(r,t){
 t=Math.min(t,r.end);const S={r,t,items:null}
 const tn=n=>n.start==null||t<n.start?{...n,status:'pending'}:t<n.end?{...n,status:n.ask?'asking':'running',text:dur(t-n.start)}:{...n,status:'done',text:dur(n.end-n.start)}
 S.pre=r.pre.map(tn);S.post=r.post.map(tn);for(const n of[...S.pre,...S.post])n.title=words(n.id),n.top=true
 if(r.items){
  const by=S.by={};S.items=r.items.map(x=>by[x.id]={id:x.id,title:x.title,deps:x.deps,x,runs:x.runs.filter(q=>q.start<=t).map(q=>({...q,live:q.end>t})),status:x.start==null||t<x.start?'pending':x.end!=null&&t>=x.end?(x.gave?'gaveup':'done'):'running'})
  const held=i=>i.deps.some(d=>by[d].status==='gaveup'||held(by[d]))
  const holder=S.items.find(i=>(i.x.lock||[]).some(l=>l.from<=t&&t<l.to))
  for(const i of S.items){
   i.block=i.deps.map(d=>by[d]).filter(d=>d.status!=='done');i.next=S.items.filter(o=>o.deps.includes(i.id))
   if(i.status==='pending'&&held(i))i.status='held'
   const last=i.runs.at(-1);i.tries=i.runs.filter(q=>q.id==='implement').length
   const pos=last?BODY.findIndex(b=>b[0]===last.id):-1
   i.wait=i.status==='running'&&i.x.waits.some(w=>w.from<=t&&t<w.to)
   i.at=i.wait?'merge':last?.id
   i.steps=BODY.map(([id],k)=>({id,n:i.runs.filter(q=>q.id===id).length,time:i.runs.filter(q=>q.id===id).reduce((a,q)=>a+Math.min(q.end,t)-q.start,0),status:i.status==='done'||k<pos||(i.wait&&k===pos)?'done':k===pos?i.status:i.wait&&k===pos+1?'running':'pending'}))
   i.text=i.status==='running'?(i.wait?'waiting to merge'+(holder&&holder!==i?', after '+holder.title:''):words(last.id)+' · '+dur(t-last.start)+(i.tries>1?' · '+ord(i.tries):'')):i.status==='gaveup'?'gave up at '+words(last.id):i.status==='held'?'held back by '+i.block.map(b=>b.title).join(', '):i.status==='pending'?(i.block.length?'after '+i.block.map(b=>b.title).join(', '):t<r.pre.at(-1).end?'':'ready to start'):dur(i.x.end-i.x.start)
  }
  const c=s=>S.items.filter(i=>i.status===s);S.run=c('running');S.gave=c('gaveup');S.done=c('done');S.pend=c('pending');S.held=c('held')}
 S.tops=[...S.pre,...S.post];S.cur=S.tops.find(n=>n.status==='running'||n.status==='asking')
 S.inItems=S.items&&t>=r.pre.at(-1).end&&t<r.fe
 S.state=S.cur?.status==='asking'||(r.gave&&t>=r.end)?'waiting':t>=r.end?'finished':'running'
 const n=S.items?.length,g=S.gave?.[0]
 if(S.state==='finished')S.say=n?`Finished. All ${n} items are merged.`:'Finished.',S.sub=n?'Pull request 58 is open.':'6 issues created.'
 else if(S.cur?.status==='asking')S.say='Waiting for your answers',S.sub='3 questions before the spec can be written.',S.btn='Answer'
 else if(S.state==='waiting')S.say=`Needs you: ${g.title} gave up`,S.sub=`${S.done.length} of ${n} merged. ${S.held.length} more are held back by it. Nothing else can run.`,S.btn='See the problem'
 else if(S.cur)S.say=`Working on ${S.cur.title}`,S.sub=n&&S.post.includes(S.cur)?`All ${n} items are merged. Nothing needs you.`:'Nothing needs you.'
 else S.say=g?`${g.title} gave up. The rest keeps going.`:`${S.run.length} ${S.run.length===1?'item':'items'} in progress`,S.sub=`${S.done.length} of ${n} merged. `+(g?'It will need you once the run pauses.':'Nothing needs you.')
 return S}
function layout(S,W,H,GX,GY){const by=S.by,d={},cols=[];const dep=i=>d[i.id]??=i.deps.length?1+Math.max(...i.deps.map(x=>dep(by[x]))):0
 S.items.forEach(i=>(cols[dep(i)]??=[]).push(i));const pos={},hmax=Math.max(...cols.map(c=>c.length))*(H+GY)-GY
 cols.forEach((c,k)=>{if(k)c.sort((a,b)=>m(a)-m(b));const off=(hmax-(c.length*(H+GY)-GY))/2;c.forEach((i,j)=>pos[i.id]={x:k*(W+GX),y:off+j*(H+GY)})})
 function m(i){return i.deps.reduce((s,x)=>s+pos[x].y,0)/i.deps.length}
 return{pos,w:cols.length*(W+GX)-GX,h:hmax}}
const edge=(a,b,c,dim)=>`<path d="M${a.x} ${a.y}C${(a.x+b.x)/2} ${a.y} ${(a.x+b.x)/2} ${b.y} ${b.x} ${b.y}" fill="none" stroke="${c}" stroke-width="1.5" class="${dim}"/>`

// ---------- what a UI gets ----------
const W = 182, H = 48
function view(s) {
  const S = snap(RUNS[SCENES[s.scene][1]], s.t)
  const step = n => ({ title: n.title, status: n.status, text: n.status === 'asking' ? 'waiting for your answers' : n.text || '' })
  const v = { name: S.r.name, scenes: SCENES.map(x => x[0]), scene: s.scene, t: S.t, end: S.r.end, playing: s.playing, state: S.state,
    say: S.say, sub: S.sub, button: S.btn || null, buttonItem: S.gave?.[0]?.id ?? null, strip: [], chain: [], items: [], edges: [], w: 0, h: 0 }
  if (!S.items) return { ...v, chain: S.tops.map(step) }
  const L = layout(S, W, H, 52, 12), names = a => a.map(b => b.title).join(', ')
  const mid = { title: `items ${S.done.length}/${S.items.length}`, text: '', status: S.done.length === S.items.length ? 'done' : S.inItems ? (S.gave.length && !S.run.length ? 'gaveup' : 'running') : 'pending' }
  return { ...v, strip: [...S.pre.map(step), mid, ...S.post.map(step)], w: L.w, h: L.h,
    items: S.items.map(i => ({ id: i.id, title: i.title, status: i.status, ...L.pos[i.id],
      small: i.status === 'running' || i.status === 'gaveup' ? (i.wait ? 'waiting to merge' : i.text) : '',
      text: (i.status === 'done' ? 'merged, took ' : '') + (i.text || ''), waitsFor: names(i.block), then: names(i.next), near: [i.id, ...i.deps, ...i.next.map(n => n.id)],
      steps: i.steps.map(q => ({ title: words(q.id), status: q.status, runs: q.n, time: q.n ? dur(q.time) : '' })) })),
    edges: S.items.flatMap(i => i.deps.map(d => ({ from: d, to: i.id, x1: L.pos[d].x + W, y1: L.pos[d].y + H / 2, x2: L.pos[i.id].x, y2: L.pos[i.id].y + H / 2, bad: S.by[d].status === 'gaveup' }))) }
}
function session(send) {
  const s = { scene: 2, t: SCENES[2][2], playing: true }, end = () => RUNS[SCENES[s.scene][1]].end
  const push = () => send(JSON.stringify(view(s)))
  const timer = setInterval(() => { if (!s.playing) return; s.t = Math.min(end(), s.t + .1); if (s.t >= end()) s.playing = false; push() }, 250)
  push()
  return { stop: () => clearInterval(timer), command(c) {
    if (SCENES[c.scene]) { s.scene = c.scene; s.t = Math.min(SCENES[c.scene][2], end()); s.playing = s.t < end() }
    if (typeof c.t === 'number') s.t = Math.max(0, Math.min(end(), c.t))
    if (typeof c.playing === 'boolean') { s.playing = c.playing; if (c.playing && s.t >= end()) s.t = 0 }
    push() } }
}

const mode = process.argv[2]
if (!mode) {
  const s = session(line => process.stdout.write(line + '\n'))
  createInterface({ input: process.stdin }).on('line', l => s.command(JSON.parse(l))).on('close', () => process.exit())
} else {
  const memo = join(tmpdir(), 'PROTOTYPE-native-or-web.url'), open = url => spawn('open', [url], { stdio: 'ignore', detached: true }).unref()
  if (mode === '--open') try { const old = readFileSync(memo, 'utf8'); if ((await fetch(old)).ok) { open(old); process.exit() } } catch {}
  const token = randomBytes(16).toString('hex'), clients = new Map()
  let quit; const idle = () => { clearTimeout(quit); if (!clients.size) quit = setTimeout(() => process.exit(), 60_000) }
  const server = createServer(async (req, res) => {
    const host = `127.0.0.1:${server.address().port}`, url = new URL(req.url, `http://${host}`)
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`) || url.searchParams.get('token') !== token) return res.writeHead(403).end()
    if (url.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(new URL('page.html', import.meta.url)))
    const id = url.searchParams.get('id')
    if (url.pathname === '/live') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      clients.set(id, session(line => res.write(`data: ${line}\n\n`))); idle()
      return req.on('close', () => { clients.get(id)?.stop(); clients.delete(id); idle() })
    }
    if (url.pathname === '/do' && req.method === 'POST') { let b = ''; for await (const c of req) b += c; clients.get(id)?.command(JSON.parse(b)); return res.writeHead(204).end() }
    res.writeHead(404).end()
  }).listen(0, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}/?token=${token}`
    console.log(url); idle()
    if (mode === '--open') { writeFileSync(memo, url, { mode: 0o600 }); open(url) }
  })
}
