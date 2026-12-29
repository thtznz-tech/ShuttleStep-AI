// Windows desktop entry point. Keep a stable origin for IndexedDB and Web Serial.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const url = 'http://127.0.0.1:34461/'
const next = 'node_modules/next/dist/bin/next'
async function running() {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'manual' })
    if (!response.ok || !(await response.text()).includes('ShuttleStep AI')) {
      throw new Error('此連接埠已被其他程式使用。')
    }
    return true
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return false
    throw error
  }
}
async function start() {
  if (!(await running())) {
    if (!existsSync(next) || !existsSync('.next/BUILD_ID')) {
      throw new Error('缺少網站建置檔。請在 web 資料夾內執行 npm ci 和 npm run build。')
    }
    const child = spawn(process.execPath, [next, 'start', '--hostname', '127.0.0.1', '--port', '34461'], {
      stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }
    })
    child.on('exit', code => { process.exitCode = code ?? 1 })
    console.log('測試期間請保留這個視窗。按 Ctrl+C 停止本機網站。')
    for (let i = 0; i < 40 && child.exitCode === null; i++) {
      await wait(250)
      if (await running()) break
    }
    if (!(await running())) {
      child.kill()
      throw new Error('網站啟動失敗，請查看上方訊息。')
    }
  }
  console.log(url)
  if (!process.argv.includes('--check')) {
    const opener = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, stdio: 'ignore' })
    opener.on('error', () => console.log('請在 Chrome 或 Edge 開啟上方網址。'))
    opener.unref()
  }
}
start().catch(error => { console.error(error.message); process.exitCode = 1 })
