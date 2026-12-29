async page => {
  const upload = page.getByTestId('upload-ml-model-input')
  await upload.setInputFiles('browser-bad-tree.json')
  await page.getByText(/形成循環/).waitFor({timeout:3000})
  await upload.setInputFiles('browser-model.json')
  await page.getByText(/成功匯入.*分組資料不足/).waitFor({timeout:3000})
  await page.getByRole('button',{name:'啟用模型'}).click()
  await page.getByRole('tab',{name:'即時訓練監測'}).click()
  await page.getByTestId('quick-demo-btn').click()
  await page.getByRole('tabpanel',{name:'AI 教練報告'}).waitFor({timeout:3000})
  const state = await page.evaluate(async()=>{
    const db = await new Promise(ok=>{const r=indexedDB.open('badminton-footwork-db');r.onsuccess=()=>ok(r.result)})
    const all = store=>new Promise(ok=>{const r=db.transaction(store).objectStore(store).getAll();r.onsuccess=()=>ok(r.result)})
    const [sessions, models, labels]=await Promise.all(['sessions','mlModels','labeledSamples'].map(all))
    const s = sessions[0]
    db.close()
    return {name:s.customModelName,mode:s.classifierMode,summary:s.summary.classifierMode,events:s.events.length,sources:[...new Set(s.events.map(e=>e.classifierSource))],models:models.length,labels:labels.length}
  })
  if(state.name!=='browser-model.json'||state.mode!=='custom_ml'||state.summary!==state.mode||state.sources.join()!==state.mode||state.events!==9||state.models!==1||state.labels!==50) throw Error(JSON.stringify(state))
  return state
}
