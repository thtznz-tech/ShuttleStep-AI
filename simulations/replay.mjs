import {createServer} from './sandbox/web/node_modules/vite/dist/node/index.js'
import {writeFileSync,readFileSync,existsSync} from 'node:fs'
import {resolve} from 'node:path'
const server=await createServer({root:resolve('sandbox/web'),configFile:false,resolve:{alias:{'@':resolve('sandbox/web/src')}},server:{middlewareMode:true,hmr:false},appType:'custom'})
const load=name=>server.ssrLoadModule('/src/lib/biomechanics/'+name+'.ts')
const save=(name,data)=>writeFileSync(name+'.json',JSON.stringify(data,null,2))
try {
const {generateSimulatedSession,generateScenarioRawSamples,SIMULATION_SCENARIOS}=await load('simulator')
const {computeSessionSummary,generateOfflineRuleCoachReport}=await load('sessionMetrics')
const {FOOTWORK_CLASSES}=await server.ssrLoadModule('/src/types/badminton.ts')
const {exportLabeledDatasetJson}=await server.ssrLoadModule('/src/lib/storage/indexedDb.ts')
const {validateAndParseCustomModel,predictWithCustomModel}=await load('mlClassifier')
const samples=[],runs=[]
for(const [scenario,{drill}] of Object.entries(SIMULATION_SCENARIOS)){
for(const target of scenario==='single_rep_collector'?FOOTWORK_CLASSES:[undefined]){
for(const hand of ['right','left']){
const raw=generateScenarioRawSamples(scenario,hand,target)
const {events,durationSec}=generateSimulatedSession(scenario,hand,target)
const summary=computeSessionSummary(events,durationSec,drill,hand,'physics')
const report=generateOfflineRuleCoachReport(summary)
const id=runs.length
save('raw-'+id,raw)
runs.push({scenario,target,hand,events,summary,report})
console.log(id,target||scenario,hand,raw.leftRaw.length,events.length,events.map(e=>e.footworkClass).join(' '))
if(target && hand==='right')events.forEach((e,i)=>samples.push({id:id+'-'+i,label:target,features:e.features,recordedAt:'2026-01-01T00:00:00Z'}))
}}}
save('runs',runs)
writeFileSync('dataset.json',exportLabeledDatasetJson(samples))
console.log('rows',samples.length,'unique',new Set(samples.map(s=>JSON.stringify(s.features))).size)
if(existsSync('model.json')){
const check=validateAndParseCustomModel(readFileSync('model.json','utf8'))
if(!check.ok)throw Error(check.error)
const malformed=structuredClone(check.model)
for(const tree of malformed.trees){tree[0].l=0;tree[0].r=0}
malformed.trees[0][0].r=0
const accepted=validateAndParseCustomModel(JSON.stringify(malformed))
console.log('cycle accepted',accepted.ok,accepted.ok && predictWithCustomModel(accepted.model,samples[0].features).probabilities.reduce((a,b)=>a+b,0))
const mixed=computeSessionSummary(runs[0].events,runs[0].summary.durationSec,'free','right','custom_ml')
console.log('mode',mixed.classifierMode,runs[0].events[0].classifierSource)
const results=runs.filter(r=>r.target&&r.hand==='left').map(r=>({target:r.target,predictions:r.events.map(e=>predictWithCustomModel(check.model,e.features))}))
save('predictions',results)
for(const r of results)console.log(r.target,r.predictions.map(p=>p.footworkClass))
}
}finally{await server.close()}
