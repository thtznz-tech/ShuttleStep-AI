async page => {
  await page.getByRole('tab',{name:'即時訓練監測'}).click()
  await page.getByLabel('無硬體模擬器劇本').selectOption('recognition_check')
  await page.getByRole('button',{name:'左手 / 左腳'}).click()
  await page.getByTestId('start-simulator-btn').click()
  await page.getByTestId('record-btn').click()
  await page.getByText(/#10 步伐未確定/).first().waitFor({timeout:18000})
  await page.getByTestId('record-btn').click()
  await page.getByRole('tabpanel',{name:'AI 教練報告'}).waitFor()
  await page.reload()
  await page.getByRole('tab',{name:'AI 教練報告'}).click()
  await page.getByText(/動作類型無法確定|無法確定|未能確定/).first().waitFor({timeout:3000}).catch(()=>{})
  const result=await page.evaluate(async()=>{
    const db=await new Promise(ok=>{const r=indexedDB.open('badminton-footwork-db');r.onsuccess=()=>ok(r.result)})
    const sessions=await new Promise(ok=>{const r=db.transaction('sessions').objectStore('sessions').getAll();r.onsuccess=()=>ok(r.result)})
    db.close()
    return sessions.map(s=>({side:s.handedness,scoreCount:s.summary.totalSteps,
      steps:s.events.map(e=>e.footworkClass??e.unclassifiedReason)}))
  })
  for (const s of result) if(s.scoreCount!==8 || s.steps.join()!=='split_step,split_step,chasse,chasse,chasse,lunge,crossover,jump_scissor,uncertain,uncertain') throw Error(JSON.stringify(result))
  if(result.length!==2 || result[0].side===result[1].side) throw Error('missing mirrored replay')
  return result
}
