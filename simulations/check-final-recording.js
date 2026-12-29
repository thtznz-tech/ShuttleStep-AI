async page => {
  const tab = name=>page.getByRole('tab',{name}).click()
  await tab('即時訓練監測')
  await page.getByTestId('start-simulator-btn').click()
  await page.getByTestId('record-btn').click()
  await page.waitForTimeout(2750)
  if(!(await page.getByTestId('classifier-mode-toggle').isDisabled())) throw Error('unlocked')
  await page.waitForTimeout(2150)
  await page.getByTestId('record-btn').click()
  await page.getByRole('tabpanel',{name:'AI 教練報告'}).waitFor({timeout:3000})
  const result = await page.evaluate(async()=>{
    const db = await new Promise(ok=>{const r=indexedDB.open('badminton-footwork-db');r.onsuccess=()=>ok(r.result)})
    const all = store=>new Promise(ok=>{const r=db.transaction(store).objectStore(store).getAll();r.onsuccess=()=>ok(r.result)})
    const sessions=await all('sessions')
    const s=sessions.sort((a,b)=>b.recordedAt.localeCompare(a.recordedAt))[0]
    const m=(await all('mlModels'))[0]
    m.id='invalid-historical-model'
    m.model.trees[0][0].l=0
    await new Promise(ok=>{const tx=db.transaction('mlModels','readwrite');tx.objectStore('mlModels').put(m);tx.oncomplete=()=>ok()})
    db.close()
    return {mode:s.classifierMode,summary:s.summary.classifierMode,source:s.source,events:s.events.map(e=>e.classifierSource)}
  })
  await page.reload()
  await page.getByText(/略過驗證失敗/).waitFor({timeout:4000})
  await tab('標記與自訓 ML')
  const models=await page.getByRole('button',{name:'啟用模型'}).count()
  if(models!==1) throw Error('Unexpected number of models '+models)
  if(result.mode!=='physics'||result.summary!==result.mode||!result.events.length||result.events.some(e=>e!==result.mode)) throw Error(JSON.stringify(result))
  return {...result,validModels:models}
}
