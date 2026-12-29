// Run in ShuttleStep-AI-review with Node 22+.
// node motion-benchmark.mjs dev baseline    (frozen reference only)
// node motion-benchmark.mjs dev             (paired replay)
// node motion-benchmark.mjs holdout         (after development is complete)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer } from './sandbox/web/node_modules/vite/dist/node/index.js'

const [, , partition = 'dev', mode = 'paired'] = process.argv
assert(['dev','holdout'].includes(partition))
assert(['paired','baseline'].includes(mode))
const seedBase = partition === 'dev' ? 30100 : 87400
const profiles = { control: 8, amplitude: 8, timing: 8, noise: 8, combined: 48, quiet: 4 }
const delays = { split_step: 16, lunge: 165, chasse: 105, crossover: 125, jump_scissor: 90 }
const classes = Object.keys(delays)
const axes = ['axG','ayG','azG','gxDps','gyDps','gzDps']
const toleranceMs = 260
const servers = []
const revisedSignal = process.argv.includes('revised-signal')

async function runtime(directory, version) {
  const root = resolve(directory, 'web')
  const server = await createServer({
    root, configFile: false, cacheDir: resolve('.motion-cache', version),
    appType: 'custom', resolve: { alias: { '@': resolve(root, 'src') } },
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  })
  servers.push(server)
  const load = name => server.ssrLoadModule('/src/lib/biomechanics/' + name + '.ts')
  const sourceHashes = {}
  for (const name of ['simulator', 'orientation', 'features', 'stepDetector']) {
    const file = resolve(root,'src/lib/biomechanics/',name+'.ts')
    sourceHashes[name] = createHash('sha256').update(readFileSync(file)).digest('hex')
  }
  return { ...await load('orientation'), ...await load('stepDetector'), sourceHashes,
    generate: (await load('simulator')).generateScenarioRawSamples }
}

function random(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}
function gaussian(rng) {
  return Math.sqrt(-2 * Math.log(1-rng())) * Math.cos(2 * Math.PI * rng())
}

function plan(profile, seed) {
  const rng = random(seed)
  const draw = (min,max) => min + (max - min) * rng()
  const vary = name => profile === 'combined' || profile === name
  const environment = {
    pitch: profile === 'combined' ? draw(18,38) : 28,
    roll: profile === 'combined' ? draw(-10,5) : -4,
    noiseG: vary('noise') || profile === 'quiet' ? draw(0.015,0.065) : 0,
    noiseDps: vary('noise') || profile === 'quiet' ? draw(1,4) : 0,
  }
  const order = profile === 'quiet' ? [] : [...classes, ...classes]
  for (let i=order.length-1; i>0; i--) {
    const j = Math.floor(rng() * (i+1))
    const tmp = order[i]
    order[i] = order[j]
    order[j] = tmp
  }
  let tMs = 1400
  const targets = order.map(label => {
    const target = {
      label, tMs,
      deltaMs: delays[label] + (vary('timing') ? Math.round(draw(-38,38)) : 0),
      stretch: vary('timing') ? draw(0.82,1.17) : 1,
      impact: vary('amplitude') ? draw(0.64,1.32) : 1,
      asymmetry: vary('amplitude') ? draw(0.89,1.11) : 1,
      turn: vary('amplitude') ? draw(0.64,1.28) : 1,
    }
    tMs += vary('timing') ? 10 * Math.round(draw(68,119)) : 1050
    return target
  })
  // Even the shortest interval exceeds twice the scoring window.
  for (let i=1; i<targets.length; i++) assert(targets[i].tMs-targets[i-1].tMs>2*toleranceMs)
  return { profile, seed, environment, targets }
}

// First isolated repetition of each frozen 527c402 template peaks at 1400 ms.
// Rebuild a continuous sequence from the independently specified plan. Adjust
// the trailing foot's physical landing time, never its sensor clock.
function synthesize(generate, session, hand) {
  const { targets, environment: env, seed } = session
  const templates = Object.fromEntries(classes.map(label =>
    [label, generate('single_rep_collector', hand, label, env.pitch, env.roll)]))
  const endMs = targets.length ? targets.at(-1).tMs + 1100 : 10000
  const raw = { left: [], right: [] }
  for (const foot of ['left','right']) {
    const dominant = foot === hand
    const rng = random(seed + (dominant ? 100000 : 200000))
    let cursor = 0
    for (let tMs=0; tMs<=endMs; tMs+=10) {
      while (cursor < targets.length && tMs > targets[cursor].tMs + 330) cursor++
      const action = targets[cursor]
      const active = action && tMs >= action.tMs - 330
      const template = templates[active ? action.label : classes[0]][foot+'Raw']
      const sourceMs = active
        ? 1400 + (dominant ? 0 : delays[action.label])
          + (tMs - action.tMs - (dominant ? 0 : action.deltaMs)) / action.stretch
        : tMs % 600
      const i = Math.floor(sourceMs / 10)
      const fraction = sourceMs / 10 - i
      const values = axes.map(axis => template[i][axis] +
        fraction * (template[i+1][axis] - template[i][axis]))
      if (active) {
        const magnitude = Math.hypot(values[0], values[1], values[2])
        // Scale the excess over gravity only, preserving unloaded flight.
        const gain = action.impact * (dominant ? 1 : action.asymmetry)
        if (magnitude>1) {
          const factor = (1+(magnitude-1)*gain)/magnitude
          for (let k=0; k<3; k++) values[k] *= factor
        }
        for (let k=3; k<6; k++) values[k] *= action.turn / action.stretch
      }
      const sample = { foot, tMs, seq: Math.floor(tMs/50) }
      for (const [k,axis] of axes.entries()) {
        const sigma = k<3 ? env.noiseG : env.noiseDps
        const unit = k<3 ? 2048 : 16.4
        sample[axis] = Math.round((values[k] + sigma * gaussian(rng)) * unit) / unit
        assert(Number.isFinite(sample[axis]))
      }
      raw[foot].push(Object.freeze(sample))
    }
  }
  return raw
}

function replay(api, raw, hand) {
  const cal = api.calibrateNeutralStance(raw.left.slice(0,60), raw.right.slice(0,60), api.createDefaultCalibration())
  const filters = { left: new api.MadgwickAHRS(0.12), right: new api.MadgwickAHRS(0.12) }
  const analyzer = new api.FootworkAnalyzer(hand)
  const events = []
  function emit(event) {
    if (!event) return
    assert.equal(event.classifierSource, 'physics')
    const { tMs, footworkClass, features, flags } = event
    events.push({ tMs, label: footworkClass, flags, features: features.map(n=>Number(n.toFixed(4))) })
  }
  for (let i=0; i<raw.left.length; i++) {
    for (const foot of ['left','right']) {
      const sample = api.processFootSample(raw[foot][i], cal, filters[foot], 0.01)
      emit(analyzer.pushSample(sample))
    }
  }
  emit(analyzer.flush())
  return events
}

// Non-overlapping ±260 ms intervals. Pick closest in time without looking at
// labels. One prediction per target. All unused events are counted as extras.
function match(targets, events) {
  const unused = new Set(events)
  const matched = targets.map(target => {
    let nearest = null
    let distance = toleranceMs + 1
    for (const event of unused) {
      const error = Math.abs(event.tMs-target.tMs)
      if (error<=toleranceMs && error<distance) {
        nearest = event
        distance = error
      }
    }
    if (nearest) unused.delete(nearest)
    return nearest
  })
  return { matched, extras: [...unused] }
}

function summarize(runs, version) {
  const count = () => ({ targets: 0, correct: 0, wrong: 0, unknown: 0, missed: 0, extras: 0 })
  const total = count()
  const byProfile = Object.fromEntries(Object.keys(profiles).map(p=>[p,count()]))
  const byHand = { left: count(), right: count() }
  const confusion = Object.fromEntries([...classes,'extra'].map(truth =>
    [truth, Object.fromEntries([...classes,'unknown','missed'].map(c=>[c,0]))]))
  for (const run of runs) {
    const { matched, extras } = run[version]
    const groups = [total, byProfile[run.profile], byHand[run.hand]]
    for (const [i,truth] of run.targets.entries()) {
      const observed = matched[i] ? matched[i].label ?? 'unknown' : 'missed'
      const field = observed==='missed' || observed==='unknown' ? observed : observed===truth.label ? 'correct' : 'wrong'
      confusion[truth.label][observed]++
      for (const group of groups) {
        group.targets++
        group[field]++
      }
    }
    for (const group of groups) group.extras+=extras.length
    for (const event of extras) confusion.extra[event.label ?? 'unknown']++
  }
  assert.equal(total.targets, total.correct + total.wrong + total.unknown + total.missed)
  return { total, byProfile, byHand, confusion }
}

try {
  execFileSync('git', ['-C', 'sandbox', 'diff', '--quiet', '527c4024bfa46252636e7de367e5f1adec3f3989', '--', 'web/src/lib/biomechanics', 'web/src/types'])
  const engines = { baseline: await runtime('sandbox','baseline') }
  if (mode==='paired') engines.desktop = await runtime('../ShuttleStep-AI','desktop')
  const rawHash = createHash('sha256')
  const runs = []
  let seed = seedBase
  for (const [profile,pairs] of Object.entries(profiles)) {
    for (let i=0; i<pairs; i++) {
      const session = plan(profile, seed++)
      for (const hand of ['left','right']) {
        const raw = synthesize(revisedSignal ? engines.desktop.generate : engines.baseline.generate, session, hand)
        rawHash.update(JSON.stringify(raw))
        const run = { ...session, hand }
        for (const [version, api] of Object.entries(engines)) {
          run[version] = match(session.targets, replay(api, raw, hand))
        }
        runs.push(run)
      }
    }
  }
  const dataSha256 = rawHash.digest('hex')
  const summary = {}
  console.log(partition, runs.length, 'sessions', dataSha256)
  for (const [version, engine] of Object.entries(engines)) {
    summary[version] = { sourceHashes: engine.sourceHashes, ...summarize(runs,version) }
    const { total, byProfile, byHand, confusion } = summary[version]
    console.log(version, total)
    console.table(byProfile)
    console.table(byHand)
    console.table(confusion)
  }
  const file = 'round3-motion-'+(revisedSignal?'revised-':'')+partition+(mode==='paired'?'':'-baseline')+'.json'
  writeFileSync(file, JSON.stringify({ partition, dataSha256, toleranceMs, summary, runs },null,2))
} finally {
  for (const server of servers) await server.close()
}
