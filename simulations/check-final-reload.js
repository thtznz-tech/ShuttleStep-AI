async page => {
  const tab = name => page.getByRole('tab',{name}).click()
  const read = ()=>page.evaluate(async()=>{
    const db = await new Promise(ok=>{const r=indexedDB.open('badminton-footwork-db');r.onsuccess=()=>ok(r.result)})
    const all = store=>new Promise(ok=>{const r=db.transaction(store).objectStore(store).getAll();r.onsuccess=()=>ok(r.result)})
    const [sessions,models,labels] = await Promise.all(['sessions','mlModels','labeledSamples'].map(all))
    db.close()
    return {models:models.length,labels:labels.length,sessions:sessions.map(s=>({name:s.customModelName,mode:s.classifierMode,summary:s.summary.classifierMode,events:s.events.length,sources:[...new Set(s.events.map(e=>e.classifierSource))],offline:s.coachReport?.source||null}))}
  })
  const old = await read()
  const verify=(s,mode,model)=>s.mode===mode&&s.name===model&&s.summary===mode&&s.sources.join()===mode&&s.events===9
  if(!verify(old.sessions[0],'custom_ml','final-model.json')||old.labels!==50||old.models!==1) throw Error(JSON.stringify(old))
  await tab('AI 教練報告')
  const restored = await page.getByRole('heading',{name:'教練總評摘要'}).isVisible()
  await tab('即時訓練監測')
  await page.getByTestId('quick-demo-btn').click()
  await page.getByRole('tabpanel',{name:'AI 教練報告'}).waitFor({timeout:3000})
  const after = await read()
  if(!verify(after.sessions.at(-1),'physics',undefined)) throw Error(JSON.stringify(after))
  await tab('標記與自訓 ML')
  await page.getByText(/分組資料不足/).first().waitFor({timeout:3000})
  await page.getByRole('button',{name:'啟用模型'}).click()
  await tab('即時訓練監測')
  await page.getByTestId('quick-demo-btn').click()
  await page.getByRole('tabpanel',{name:'AI 教練報告'}).waitFor({timeout:3000})
  const state=await read()
  if(!verify(state.sessions.at(-1),'custom_ml','final-model.json')) throw Error(JSON.stringify(state))
  if(!restored||old.sessions[0].offline!=='offline_heuristic') throw Error(JSON.stringify({restored,old}))
  return {restored,...state}
}
