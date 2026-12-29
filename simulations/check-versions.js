async page => {
  const tab=()=>page.getByRole('tab',{name:'標記與自訓 ML'}).click()
  const upload=page.getByTestId('upload-ml-model-input')
  await upload.setInputFiles('v2-model.json')
  await page.getByText(/特徵 v2/).first().waitFor({timeout:4000})
  await upload.setInputFiles('browser-model.json')
  await page.getByText(/特徵版本不同或未標示，辨識可能失準/).waitFor({timeout:4000})
  await page.getByText('browser-model.json',{exact:true}).locator('../..').getByRole('button',{name:'啟用模型'}).click()
  const toggle = page.getByTestId('classifier-mode-toggle')
  if(!(await toggle.innerText()).includes('特徵版本待確認')) throw Error('No indication of old model')
  await page.getByText('v2-model.json',{exact:true}).locator('../..').getByRole('button',{name:'啟用模型'}).click()
  if((await toggle.innerText()).includes('特徵版本待確認')) throw Error('Incorrect warning for v2')
  const number=await page.evaluate(async()=>{
    const db=await new Promise(ok=>{const r=indexedDB.open('badminton-footwork-db');r.onsuccess=()=>ok(r.result)})
    const all=await new Promise(ok=>{const r=db.transaction('labeledSamples').objectStore('labeledSamples').getAll();r.onsuccess=()=>ok(r.result)})
    if(!all.every(s=>s.featureVersion===2)) throw Error('version missing')
    const extra={...all[0],id:'synthetic-legacy-sample'}
    delete extra.featureVersion
    await new Promise(ok=>{const tx=db.transaction('labeledSamples','readwrite');tx.objectStore('labeledSamples').put(extra);tx.oncomplete=()=>ok()})
    db.close()
    return all.length
  })
  await page.reload()
  await tab()
  await page.getByText(/總計 51 筆/).waitFor({timeout:4000})
  const pending=page.waitForEvent('download')
  await page.getByRole('button',{name:'只匯出新版 50 筆'}).click()
  await (await pending).saveAs('v2-only.json')
  return {number,warning:'legacy only',mixed:51}
}
