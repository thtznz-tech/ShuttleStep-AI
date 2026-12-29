// Run from ShuttleStep-AI-review: node round3-field.mjs ../ShuttleStep-AI fixed
// Add old-input to keep sandbox IMU signals, or browser-model to exercise the browser export.
import { createServer } from './sandbox/web/node_modules/vite/dist/node/index.js'
import { strict as assert } from 'node:assert'
import { resolve } from 'node:path'
import { writeFileSync, readFileSync } from 'node:fs'

const [, , project = 'sandbox', label = 'rerun'] = process.argv
assert.match(label, /^[a-zA-Z0-9_-]+$/)
const root = resolve(project, 'web')
const useOldInput = process.argv.includes('old-input')
const createReplayServer = (root,cache) => createServer({
  root, configFile: false, cacheDir: resolve(cache), appType: 'custom',
  resolve: { alias: { '@': resolve(root, 'src') } },
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
})
const server = await createReplayServer(root,'.field-cache')
const sourceServer = useOldInput ? await createReplayServer(resolve('sandbox/web'),'.field-source-cache') : server
const load = file => server.ssrLoadModule('/src/' + file + '.ts')
const bio = file => load('lib/biomechanics/' + file)
const { generateScenarioRawSamples } = await sourceServer.ssrLoadModule('/src/lib/biomechanics/simulator.ts')
const { MadgwickAHRS, createDefaultCalibration, calibrateNeutralStance, processFootSample } = await bio('orientation')
const { eulerToGravityBody } = await sourceServer.ssrLoadModule('/src/lib/biomechanics/orientation.ts')
// Old and current simulators use opposite roll signs. Match the selected input.
const rollSign = Math.sign(eulerToGravityBody(0, 1).ayG)
const { DualFootStreamAligner, formatBatchLine, parseSerialLine, computeXorChecksum, receiverTimingQuality } = await bio('protocol')
const { FootworkAnalyzer } = await bio('stepDetector')
const { validateAndParseCustomModel } = await bio('mlClassifier')
const modelPath = process.argv.includes('final-model') ? 'final-model.json' : 'browser-model.json'
const useBrowserModel = process.argv.includes('browser-model') || process.argv.includes('final-model')
const selected = useBrowserModel ? validateAndParseCustomModel(readFileSync(modelPath,'utf8')) : null
if (selected && !selected.ok) throw Error(selected.error)
const { WebSerialClient } = await load('lib/serial/webSerialClient')
const { computeEffectiveInversionDeg } = await load('types/badminton')

// Manual copy of the input script labels and peak times, independent of classifier output.
// Format: [dominant peak ms, scripted class, inter-foot delay ms, prescribed roll deg].
const scripts = {
  balanced_six_point: [
    [1200,'split_step',16,6.5], [2050,'lunge',165,9], [2950,'chasse',105,7.5],
    [3800,'split_step',16,6.5], [4700,'crossover',125,9.2], [5800,'jump_scissor',90,10.5],
    [6950,'split_step',16,6.5], [7850,'lunge',165,9], [8750,'chasse',105,7.5], [9650,'crossover',125,9.2],
  ],
  lunge_ankle_risk: [
    [1300,'split_step',65,9], [2150,'lunge',160,26.5], [3150,'chasse',110,11],
    [4100,'split_step',74,10], [5000,'lunge',155,25.2], [6000,'crossover',130,23.4],
    [7000,'split_step',58,8], [7900,'lunge',165,24.2], [9000,'jump_scissor',95,22.8],
  ],
  fatigue_decay: [
    [1200,'split_step',14,6.5], [2050,'lunge',165,8.5], [2950,'chasse',100,7],
    [3800,'split_step',18,7.2], [4700,'crossover',120,9], [5900,'split_step',56,14.5],
    [7050,'lunge',170,24.5], [8250,'chasse',115,15.5], [9500,'split_step',68,16],
    [10850,'jump_scissor',105,23.2],
  ],
}
const variations = {
  clean: {}, noise: { noise:true }, leftClock40: { offset:40 }, leftClock80: { offset:80 },
  leftLag100: { lateLeft:100 }, drop02: { drop:0.02 }, drop10: { drop:0.10 },
  duplicate05: { duplicate:0.05 }, delayed05: { delayed:0.05 }, badXor02: { xor:0.02 },
  leftSilent3s: { outage:'left' }, rightSilent3s: { outage:'right' },
  combined: { noise:true, drop:0.02, offset:15, delayed:0.01 },
  quiet: { quiet:true, noise:true }, tiltedTrail: { tilt:true }, blocked: { cutoff:2100 }, beforeTrigger: { cutoff:1950 },
  leftFirst: { first:0 }, rightFirst: { first:1 },
}
const seeds = [17, 109, 2026, 92711]
function random(seed) {
  let state = seed
  return () => {
    state = (Math.imul(state,1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}
const gaussian = rng => Math.sqrt(-2*Math.log(1-rng())) * Math.cos(2*Math.PI*rng())
const round = n => Math.sign(n) * Math.round(Math.abs(n))
const int16 = n => Math.max(-32768, Math.min(32767,round(n)))

// Reproduce foot_node.ino quantization, three-sample median and ZUPT bias update.
// Sensor is set to +/-16g & +/-2000 dps. Initial post-calibration bias is zero.
function sensorStream(source, foot, config, seed) {
  const rng = random(seed + (foot === 'right' ? 4096 : 0))
  const mountRoll = Math.sign(rollSign * source[0].ayG) * 4
  let prev, prev2, steady = 0
  const bias = [0,0,0]
  return source.map(sample => {
    let {axG, ayG, azG, gxDps, gyDps, gzDps, tMs} = sample
    if (config.reverseYaw) gzDps=-gzDps
    if (config.quiet) {
      ;({axG,ayG,azG}=eulerToGravityBody(28,-4))
      gxDps = gyDps = gzDps = 0
    }
    // During a right lunge the left foot rotates without a ground impact.
    // Keep its magnitude ~1g. No weight-bearing acceleration on this foot.
    if (config.tilt && foot === 'left' && tMs >= 1600 && tMs < 2600) {
      const fraction = Math.min(1,(tMs-1600)/200,(2600-tMs)/200)
      ;({axG,ayG,azG}=eulerToGravityBody(28,mountRoll-32*fraction))
      gxDps = rollSign * (tMs < 1800 ? -160 : tMs >= 2400 ? 160 : 0)
      gyDps = gzDps = 0
    }
    const raw = [axG,ayG,azG,gxDps,gyDps,gzDps].map((v,k) => {
      const noise = config.noise ? gaussian(rng) * (k<3 ? 0.035 : 2.0) : 0
      return int16((v+noise)*(k<3 ? 2048 : 16.4))
    })
    prev ??= raw
    prev2 ??= raw
    const med = raw.map((v,k)=>[v,prev[k],prev2[k]].sort((a,b)=>a-b)[1])
    prev2 = prev
    prev = raw
    if (Math.abs(Math.hypot(...med.slice(0,3))-2048)<180 && bias.every((v,k)=>Math.abs(med[k+3]-v)<164)) {
      steady++
      if (steady>=50) bias.forEach((v,k)=>{bias[k]=0.995*v+0.005*med[k+3]})
    } else steady=0
    bias.forEach((v,k)=>{med[k+3]=int16(med[k+3]-round(v))})
    return med
  })
}

function packets(scenario, hand, config, seed) {
  const raw = generateScenarioRawSamples(scenario,hand)
  const rng = random(67139+seed)
  const lines = []
  const inputs = { total:0, dropped:0, repeated:0, delayed:0, badChecksum:0 }
  for (const [side,foot] of ['left','right'].entries()) {
    const samples = sensorStream(raw[foot+'Raw'],foot,config,seed)
    for(let i=0;i+5<=samples.length;i+=5) {
      const time=i*10, seq=i/5
      inputs.total++
      const outage = config.outage===foot && time>=3000 && time<6000
      const cutoff = foot==='right' && time>=config.cutoff
      if (outage || cutoff || rng() < (config.drop??0)) {inputs.dropped++; continue}
      const stamp=time+(foot==='left'?config.offset??0:0)
      let line = formatBatchLine(side,seq,stamp,10,samples.slice(i,i+5).flat())
      if (rng()<(config.xor??0)) {
        line = line.slice(0,-1)+(line.endsWith('F')?'0':'F')
        inputs.badChecksum++
      }
      let arrival=time+40+rng()*4+(foot==='left'?config.lateLeft??0:0)
      if (config.first!==undefined) arrival=time+40+(side===config.first?0:4)
      if (rng()<(config.delayed??0)) {arrival+=120;inputs.delayed++}
      lines.push({arrival,line})
      if (rng()<(config.duplicate??0)) {lines.push({arrival:arrival+6,line});inputs.repeated++}
    }
  }
  // Independently simulate status from receiver clock and scenario offset.
  // A fixed 2ms radio age is separate from USB transport delays.
  for(let ms=1000;ms<Math.max(...lines.map(x=>x.arrival));ms+=1000) {
    const asleep=config.outage && ms>3000 && ms<=6000
    const a=asleep && config.outage==='left'?'NA':2-(config.offset??0)
    const b=asleep && config.outage==='right'?'NA':2
    const body='S,'+ms+',100,100,0,0,AA:BB:CC:DD:EE:FF,'+a+','+b
    lines.push({arrival:ms,line:body+'*'+computeXorChecksum(body)})
  }
  return { lines:lines.sort((a,b)=>a.arrival-b.arrival), inputs }
}

// Only the OS port is replaced. Feed arbitrary USB byte chunks to the real WebSerialClient.
async function stream(lines, consume, seed) {
  const rng=random(seed+991)
  const bytes=new TextEncoder().encode(lines.map(({line})=>line+'\n').join(''))
  let start=0
  const port = {
    async open(options){assert.equal(options.baudRate,921600)},
    async close(){},
    readable:new ReadableStream({
      pull(controller) {
        if(start>=bytes.length) return controller.close()
        const end=start+1+Math.floor(rng()*512)
        controller.enqueue(bytes.subarray(start,end))
        start=end
      }
    })
  }
  Object.defineProperty(navigator,'serial',{configurable:true,value:{requestPort:async()=>port}})
  let cursor=0
  try {
    await new Promise((resolve,reject)=>{
      new WebSerialClient().connect({
        onLine(line) { assert.equal(line,lines[cursor].line); consume(line,lines[cursor++].arrival) },
        onError:msg=>reject(Error(msg)),onDisconnect:resolve
      }).catch(reject)
    })
    assert.equal(cursor,lines.length)
  } finally {delete navigator.serial}
}

async function run(scenario,hand,variant,seed) {
  const config=variations[variant]
  const {lines,inputs}=packets(scenario,hand,config,seed)
  const aligner=new DualFootStreamAligner(), analyzer=new FootworkAnalyzer(hand)
  if (selected) {
    analyzer.setCustomModel(selected.model)
    analyzer.setMode('custom_ml')
  }
  const ahrs={left:new MadgwickAHRS(0.12),right:new MadgwickAHRS(0.12)}
  let cal=createDefaultCalibration()
  const tare={left:[],right:[]},taredAt={}
  const history=[],events=[],warnings=[]
  const hasAlignerFlush = typeof aligner.flush==='function'
  let health, invalid=0,lastAny=-1, reversed=0, reversedSame=0
  const last={left:-1,right:-1}
  function emit(event,arrival) {
    if (!event) return
    assert.equal(event.classifierSource,selected ? 'custom_ml' : 'physics')
    const {tMs,footworkClass,flags,leftPeakG,rightPeakG,splitStepDeltaMs,ankleRollPeakDeg}=event
    const win=history.filter(s=>s.tMs>=tMs-analyzer.windowBeforeMs && s.tMs<=tMs+analyzer.windowAfterMs)
    if(event.bilateralAvailable===false) {
      assert.equal(footworkClass,null)
      assert.equal(splitStepDeltaMs,null)
    }
    const loaded=win.filter(s=>s.accMagG>=2.35 && !s.isStationary && !s.scaleBlanking && !s.busFault)
    const loadedRoll=Math.max(0,...loaded.map(s=>computeEffectiveInversionDeg(s.foot,s.rollDeg)))
    events.push({tMs,quality:event.timingQuality,bilateralAvailable:event.bilateralAvailable??null,emittedAt:Math.round(arrival),footworkClass,flags,leftPeakG,rightPeakG,splitStepDeltaMs,ankleRollPeakDeg,
      loadedRoll:+loadedRoll.toFixed(2),oneFoot:!win.some(s=>s.foot==='left')||!win.some(s=>s.foot==='right')})
  }
  let status=null
  function receive(samples,arrival) {
    analyzer.setTimingQuality(receiverTimingQuality(status,arrival))
    for(const raw of samples) {
      const {foot,tMs}=raw
      if(tMs<lastAny) reversed++
      if(tMs<=last[foot]) reversedSame++
      last[foot]=lastAny=tMs
      let motion=processFootSample(raw,cal,ahrs[foot],0.01)
      // Mirror page.tsx handleIncomingSample, automatic initial USB tare.
      if (taredAt[foot]===undefined && motion.isStationary && !raw.busFault && !raw.scaleBlanking) {
        tare[foot].push(raw)
        if (tare[foot].length>=45) {
          cal=calibrateNeutralStance(foot==='left'?tare.left:[],foot==='right'?tare.right:[],cal)
          taredAt[foot]=tMs
          ahrs[foot].zeroYawReference()
          motion=processFootSample(raw,cal,ahrs[foot],0.01)
        }
      }
      history.push(motion)
      emit(analyzer.pushSample(motion),arrival)
    }
    const next=hasAlignerFlush?aligner.getHealth():aligner.getHealth(samples.at(-1)?.tMs??0)
    if (health?.singleFootWarning!==next.singleFootWarning) warnings.push([Math.round(arrival),next.singleFootWarning])
    health=next
  }
  await stream(lines,(line,arrival)=>{
    const batch=parseSerialLine(line)
    if (batch.kind==='invalid') {invalid++;return}
    if(batch.kind==='status'){
      status={...batch,lastUpdatedAt:arrival}
      analyzer.setTimingQuality(receiverTimingQuality(status,arrival))
      return
    }
    assert.equal(batch.kind,'batch')
    receive(aligner.pushBatch(batch),arrival)
  },seed)
  if (hasAlignerFlush) receive(aligner.flush(),lines.at(-1).arrival)
  emit(analyzer.flush(),lines.at(-1).arrival)
  assert.equal(invalid,inputs.badChecksum)
  const expected=config.quiet?[]:scripts[scenario]
  const unmatched = new Set(events)
  const counts = {runs:1, expected:expected.length, correct:0, wrong:0, unclassified:0, missed:0, extra:0,
    ankleTrue:0,ankleMiss:0,ankleExtra:0,lateTrue:0,lateMiss:0,lateExtra:0,timingSkipped:0,
    noJointLoad:0, oneFoot:0, dropped:inputs.dropped, rejected:invalid, repeated:inputs.repeated,
    latePackets:inputs.delayed, estimatedLoss:health.leftDropped+health.rightDropped, reversed,reversedSame}
  for(const [center,cls,delta,roll] of expected) {
    const hit=[...unmatched].filter(e=>Math.abs(e.tMs-center)<=300).sort((a,b)=>Math.abs(a.tMs-center)-Math.abs(b.tMs-center))[0]
    if (hit) {
      unmatched.delete(hit)
      hit.expectedAt=center
      hit.expectedClass=cls
      hit.expectedDelta=delta
      hit.expectedRoll=roll
      if(hit.bilateralAvailable===false || hit.footworkClass===null) counts.unclassified++
      else counts[hit.footworkClass===cls?'correct':'wrong']++
    } else counts.missed++
    for(const [key,flag,wanted] of [['ankle','high_ankle_roll',roll>=22],['late','late_split_step',cls==='split_step'&&delta>38]]) {
      if(key==='late' && cls==='split_step' && hit && hit.splitStepDeltaMs==null) {counts.timingSkipped++;assert(!hit.flags.includes(flag));continue}
      if(hit?.flags.includes(flag)) counts[key+(wanted?'True':'Extra')]++
      else if(wanted) counts[key+'Miss']++
    }
  }
  assert.equal(counts.correct+counts.wrong+counts.unclassified+counts.missed,expected.length)
  counts.extra=unmatched.size
  for(const hit of unmatched) {
    if(hit.flags.includes('high_ankle_roll')) counts.ankleExtra++
    if(hit.flags.includes('late_split_step')) counts.lateExtra++
  }
  counts.noJointLoad=events.filter(hit=>hit.flags.includes('high_ankle_roll')&&hit.loadedRoll<22).length
  counts.oneFoot=events.filter(hit=>hit.oneFoot).length
  return {scenario,hand,variant,seed,inputs,counts,taredAt,warnings,events}
}

try {
  if (process.argv[4]==='yaw-control') {
    // Diagnostic ablation only. The synthetic acceleration and the remaining gyro axes stay unchanged.
    variations.yawControl={reverseYaw:true}
    const groups={}
    for(const variant of ['clean','yawControl']) for(const hand of ['right','left']) {
      const results=[]
      for(const scenario of Object.keys(scripts)) for(const seed of seeds) results.push(await run(scenario,hand,variant,seed))
      const events=results.flatMap(r=>r.events)
      groups[variant+'-'+hand]={
        count:events.length,
        ankleFlags:events.filter(e=>e.flags.includes('high_ankle_roll')).length,
        ankleTargetHits:events.filter(e=>e.expectedRoll>=22 && e.flags.includes('high_ankle_roll')).length,
        ankleTargets:events.filter(e=>e.expectedRoll>=22).length
      }
    }
    console.table(groups)
    writeFileSync('field-'+label+'-yaw-control.json',JSON.stringify(groups,null,2))
  } else {
  const runs=[], summary={}
  for(const variant of Object.keys(variations)) {
    const sums={}
    for(const scenario of Object.keys(scripts)) {
      if(['quiet','tiltedTrail','blocked','beforeTrigger'].includes(variant) && scenario!=='balanced_six_point') continue
      for(const hand of ['right','left']) {
        if(['quiet','tiltedTrail','blocked','beforeTrigger'].includes(variant) && hand==='left') continue
        for(const seed of seeds) {
          const result=await run(scenario,hand,variant,seed)
          runs.push(result)
          for(const [k,v] of Object.entries(result.counts)) sums[k]=(sums[k]??0)+v
        }
      }
    }
    summary[variant]=sums
    console.log(variant,sums.runs,sums.correct,sums.wrong,sums.unclassified,sums.missed,sums.extra)
  }
  writeFileSync('field-'+label+'.json',JSON.stringify({project,input:useOldInput?'sandbox':project,model:useBrowserModel?modelPath:null,seeds,variations,scripts,summary,runs},null,2))
  const columns=Object.keys(summary.clean)
  const rows=Object.entries(summary).map(([key,row])=>[key,...columns.map(k=>row[k])].join(','))
  writeFileSync('field-'+label+'.csv',[['scenario',...columns].join(','),...rows].join('\n')+'\n')
  }
} finally {
  if (sourceServer !== server) await sourceServer.close()
  await server.close()
}
