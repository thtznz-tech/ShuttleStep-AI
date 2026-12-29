// Evaluate identical matched feature vectors with both model exports, keeping misses.
import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer } from './sandbox/web/node_modules/vite/dist/node/index.js'

const root = resolve('../ShuttleStep-AI/web')
const server=await createServer({root,configFile:false,cacheDir:resolve('.ml-eval-cache'),
  appType:'custom',resolve:{alias:{'@':resolve(root,'src')}},optimizeDeps:{noDiscovery:true,include:[]},
  server:{middlewareMode:true,hmr:false,ws:false,watch:null}})
try {
  const {predictWithCustomModel,validateAndParseCustomModel} = await server.ssrLoadModule('/src/lib/biomechanics/mlClassifier.ts')
  function model(file) {
    const parsed = validateAndParseCustomModel(readFileSync(file,'utf8'))
    assert.ok(parsed.ok,parsed.error)
    return parsed.model
  }
  const old = model('browser-model.json'), fresh = model('final-model.json')
  const results = []
  for (const file of ['motion-holdout','motion-revised-holdout']) {
    const { runs,summary,dataSha256 }=JSON.parse(readFileSync(file+'.json','utf8'))
    for (const engine of ['baseline','desktop']) {
      for (const [source,select] of Object.entries({physics:e=>e.label,legacy:e=>predictWithCustomModel(old,e.features).footworkClass,fresh:e=>predictWithCustomModel(fresh,e.features).footworkClass})) {
        const matrix = Object.fromEntries(old.classes.map(row=>[row,Object.fromEntries([...old.classes,'missing'].map(c=>[c,0]))]))
        let correct=0, wrong=0, missed=0
        for(const run of runs) {
          assert.equal(run[engine].extras.length,0)
          for(const [i,truth] of run.targets.entries()) {
            const event = run[engine].matched[i]
            const label = event ? select(event) : 'missing'
            matrix[truth.label][label]++
            if(label==='missing') missed++
            else if(label===truth.label) correct++
            else wrong++
          }
        }
        assert.equal(correct+wrong+missed,1600)
        if(source==='physics') assert.equal(correct,summary[engine].total.correct)
        console.log(file,engine,source,correct,wrong,missed)
        results.push({file,dataSha256,engine,source,correct,wrong,missed,matrix})
      }
    }
  }
  writeFileSync('model-comparison.json', JSON.stringify(results,null,2))
} finally {await server.close()}
