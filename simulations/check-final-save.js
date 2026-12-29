async page=>{
  await page.getByTestId('offline-preview-btn').click()
  await page.getByRole('heading',{name:'教練總評摘要'}).waitFor({timeout:4000})
  await page.reload()
  await page.getByRole('tab',{name:'標記與自訓 ML'}).waitFor()
  return 'refreshed'
}
