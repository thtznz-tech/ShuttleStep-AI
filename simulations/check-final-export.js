async page=>{
  await page.getByRole('tab',{name:'標記與自訓 ML'}).click()
  await page.getByTestId('generate-demo-samples-btn').click()
  await page.getByText(/總計 50 筆/).waitFor({timeout:4000})
  const pending=page.waitForEvent('download')
  await page.getByRole('button',{name:'匯出訓練集 JSON'}).click()
  await (await pending).saveAs('final-dataset.json')
  return 'dataset downloaded'
}
