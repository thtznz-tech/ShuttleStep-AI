// From ShuttleStep-AI-review: node round3-stress.mjs before|current [dev|holdout] [label]
// Never writes to the sibling app. Vite substitutes modules from the pre-change
// snapshot only for reference inference and to generate a consistent raw signal.
import assert from 'node:assert/strict'
import { resolve, relative } from 'node:path'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createServer } from './sandbox/web/node_modules/vite/dist/node/index.js'
const [version='current',partition='dev',label=version] = process.argv.slice(2)
assert(['before','current'].includes(version))
assert(['dev','holdout'].includes(partition))
assert.match(label,/^[a-z0-9-]+$/i)
const root=resolve('../ShuttleStep-AI/web')
const snapshot=JSON.parse(readFileSync('round3-before-source.json','utf8'))
const digest=t=>createHash('sha256').update(t).digest('hex')
const rawHash=createHash('sha256')
const servers=[]
async function runtime(frozen) {
  const hashes={}
  const server=await createServer({root,configFile:false,cacheDir:resolve('round3-cache-'+(frozen?'before':'current')),
    appType:'custom',resolve:{alias:{'@':resolve(root,'src')}},optimizeDeps:{noDiscovery:true,include:[]},
    server:{middlewareMode:true,hmr:false,ws:false,watch:null},
    plugins:[{name:'round3-snapshot',enforce:'pre',load(id){
      const file=relative(resolve(root,'src'),id).replaceAll('\\','/')
      if (!file.endsWith('.ts') || file.startsWith('..'))return null
      const source=frozen ? snapshot[file] : readFileSync(id,'utf8')
      assert(source,'Missing source '+file)
      hashes[file]=digest(source)
      // Replace only the choice of motion plan; keep sampling the original
      // simulator over the complete continuous trial. No waveform splicing.
      if (frozen && file==='lib/biomechanics/simulator.ts'){
        const old='const specs = buildScenarioSpecs(scenario, targetClass);'
        assert(source.includes(old))
        return source.replace(old,'const specs = Array.isArray(scenario) ? scenario : buildScenarioSpecs(scenario, targetClass);')
      }
      return source
    }}]})
  servers.push(server)
  const load=name=>server.ssrLoadModule('/src/lib/biomechanics/'+name+'.ts')
  return {hashes,...await load('orientation'),...await load('stepDetector'),
      generate:frozen?(await load('simulator')).generateScenarioRawSamples:null}
}
const classes=['split_step','lunge','chasse','crossover','jump_scissor']
const profiles=['control','light','lightAfterRamp','fast500','fast400','fast350','fast320','fast290','drag','alternatingLowG','isolatedTap','quiet']
const axes=['axG','ayG','azG','gxDps','gyDps','gzDps']
const tolerance=140
const random=seed=>()=>((seed=(1664525*seed+1013904223)>>>0)/4294967296)
const gauss=r=>Math.sqrt(-2*Math.log(1-r()))*Math.cos(2*Math.PI*r())
function plan(profile,seed){
  const r=random(seed)
  const draw=(a,b)=>a+(b-a)*r()
  const pitch=draw(19,35),roll=draw(-7,2)
  const specs=[],targets=[]
  const fast=profile.startsWith('fast')
  const interval=fast?Number(profile.slice(4)):860
  assert(interval>2*tolerance)
  for(let i=0;i<10;i++){
    const centerTMs=1400+i*interval
    const ramp=profile==='lightAfterRamp'&&i<4
    let cls=profile==='control'?classes[i%5]:fast?'chasse':profile==='drag'?'lunge':'split_step'
    const [d,dom,other,p,a,air,yaw]={
      split_step:[16,3.2,3,3,6.5,70,70],lunge:[165,6.3,3.1,17,9,35,135],
      chasse:[105,3.5,3.2,5,7.5,30,120],crossover:[125,4.3,3.7,7,9.2,45,480],
      jump_scissor:[90,7.2,5.5,-9,10.5,195,520],
    }[cls]
    const light=profile.startsWith('light')&&!ramp
    const gain=light?draw(0.46,0.70):ramp?1-0.09*i:draw(0.92,1.08)
    const spec={centerTMs,cls,deltaTMs:d+Math.round(draw(-8,8)),domPeakG:1+(dom-1)*gain,
      nonDomPeakG:1+(other-1)*gain*draw(0.94,1.06),domPitchMaxDeg:p*draw(0.92,1.08),
      ankleRollDeg:a*draw(0.94,1.06),airMs:air,yawRateDps:yaw*draw(0.90,1.10)}
    if(profile==='alternatingLowG'){
      // Both feet have significant low-g spans, but they never overlap.
      // No ground-truth footwork class is assigned to this adversarial input.
      Object.assign(spec,{deltaTMs:170,airMs:140,domPeakG:3.5,nonDomPeakG:3.2,domPitchMaxDeg:5,ankleRollDeg:7,yawRateDps:80})
    }
    if(profile==='isolatedTap')Object.assign(spec,{airMs:0,domPitchMaxDeg:5,ankleRollDeg:7,domPeakG:3.2})
    if(profile==='quiet') Object.assign(spec,{airMs:0,domPeakG:1,nonDomPeakG:1,domPitchMaxDeg:0,ankleRollDeg:0,yawRateDps:0})
    specs.push(spec)
    if(profile!=='quiet')targets.push({time:centerTMs,cls:['alternatingLowG','isolatedTap'].includes(profile)?null:cls,gain:+gain.toFixed(3),ramp})
  }
  return {profile,seed,pitch,roll,specs,targets}
}
function rawData(api,plan,hand){
  const raw=api.generate(plan.specs,hand,null,plan.pitch,plan.roll)
  const data={left:raw.leftRaw,right:raw.rightRaw}
  const mirror=hand==='right'?1:-1
  for(const foot of ['left','right']){
    const dominant=foot===hand
    const r=random(plan.seed+(dominant?8123:9123))
    const still=!dominant&&['drag','isolatedTap'].includes(plan.profile)
    for(const s of data[foot]){
      if(still){
        // Smoothly roll and recover the trailing shoe over 600 ms while
        // preserving a gravity-only magnitude; for taps the other foot rests.
        const tilt=t=>plan.profile==='isolatedTap'?0:plan.specs.reduce((v,p)=>{
          const dt=t-p.centerTMs
          return v+(Math.abs(dt)<300?(1+Math.cos(Math.PI*dt/300))*14:0)
        },0)
        const roll=mirror*(plan.roll-tilt(s.tMs))
        Object.assign(s,api.eulerToGravityBody(plan.pitch,roll),{gxDps:mirror*100*(tilt(s.tMs)-tilt(s.tMs-10)),gyDps:0,gzDps:0})
      }
      for(const [k,axis] of axes.entries()){
        const scale=k<3?2048:16.4
        const noise=gauss(r)*(k<3?0.025:1.5)
        s[axis]=Math.round((s[axis]+noise)*scale)/scale
        assert(Number.isFinite(s[axis]))
      }
      Object.freeze(s)
    }
  }
  rawHash.update(JSON.stringify(data))
  return data
}
function predict(api,data,hand){
  const cal=api.calibrateNeutralStance(data.left.slice(0,60),data.right.slice(0,60),api.createDefaultCalibration())
  const filters={left:new api.MadgwickAHRS(0.12),right:new api.MadgwickAHRS(0.12)}
  const analyzer=new api.FootworkAnalyzer(hand)
  const events=[]
  function emit(e){
    if(!e)return
    assert.equal(e.classifierSource,'physics')
    events.push({time:e.tMs,cls:e.footworkClass,air:e.airTimeMs,flags:e.flags,confidence:e.confidence,
      delta:e.splitStepDeltaMs,available:e.bilateralAvailable,features:e.features})
  }
  for(let i=0;i<data.left.length;i++)for(const side of ['left','right']){
    const s=api.processFootSample(data[side][i],cal,filters[side],0.01)
    emit(analyzer.pushSample(s))
  }
  emit(analyzer.flush())
  return events
}
function score(trial,events,data,stats){
  const unmatched=new Set(events)
  const matched=[]
  for(const t of trial.targets){
    const best=[...unmatched].filter(e=>Math.abs(e.time-t.time)<=tolerance)
      .sort((a,b)=>Math.abs(a.time-t.time)-Math.abs(b.time-t.time))[0]
    if(best) unmatched.delete(best)
    const low=s=>Math.hypot(s.axG,s.ayG,s.azG)<0.72
    let overlap=0
    for(let i=t.time/10-28;i<=t.time/10+20;i++)if(low(data.left[i])&&low(data.right[i]))overlap+=10
    if(trial.profile==='alternatingLowG')assert.equal(overlap,0)
    matched.push({...t,overlap,event:best??null})
    const row=stats[t.ramp?'warmup':trial.profile]
    row.n++
    if(!best){row.miss++;continue}
    if(!classes.includes(best.cls))row.unknown++
    else if(t.cls===null)row.assigned++
    else if(best.cls===t.cls)row.correct++
    else row.wrong++
    if(trial.profile==='alternatingLowG'){
      if(best.cls==='jump_scissor')row.falseJump++
      if(best.air>0)row.falseAir++
    }
    if(trial.profile==='drag'&&best.flags.includes('high_ankle_roll'))row.dragAlerts++
  }
  stats[trial.profile].extra+=unmatched.size
  return {matched,extra:[...unmatched]}
}
try{
  const before=await runtime(true)
  const api=version==='before'?before:await runtime(false)
  const stats=Object.fromEntries([...profiles,'warmup'].map(p=>[p,{n:0,correct:0,wrong:0,unknown:0,miss:0,extra:0,assigned:0,falseJump:0,falseAir:0,dragAlerts:0}]))
  const runs=[]
  let seed=partition==='dev'?293701:991033
  for(const profile of profiles)for(let i=0;i<8;i++){
    const trial=plan(profile,seed++)
    for(const hand of ['right','left']){
      const data=rawData(before,trial,hand)
      const result=score(trial,predict(api,data,hand),data,stats)
      runs.push({profile,hand,seed:trial.seed,...result})
    }
  }
  const dataSha256=rawHash.digest('hex')
  const ref='round3-before-'+partition+'.json'
  if(existsSync(ref))assert.equal(dataSha256,JSON.parse(readFileSync(ref,'utf8')).dataSha256)
  console.log(version,partition,'sessions',runs.length,'input SHA256',dataSha256)
  console.table(stats)
  const out='round3-'+label+'-'+partition+'.json'
  assert(version==='before'||label!=='before')
  writeFileSync(out,JSON.stringify({version,partition,tolerance,dataSha256,hashes:api.hashes,stats,runs},null,2),
    {flag:version==='before'?'wx':'w'})
} finally {for(const s of servers)await s.close()}
