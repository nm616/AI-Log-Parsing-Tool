import { app, shell, BrowserWindow } from 'electron'
import { join } from 'path'
import { registerIpcHandlers, disposeIpc } from './ipc'
import { initAutoUpdates } from './updater'

let mainWindow: BrowserWindow | null = null

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    title: 'AI Log Parser',
    webPreferences: {
      // electron-vite emits the preload as .mjs under "type": "module".
      preload: join(__dirname, '../preload/index.mjs'),
      // Security: the renderer is sandboxed and cannot touch Node/fs directly.
      // Everything goes through the typed `window.api` bridge (see preload).
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false // preload uses Node built-ins; keep contextIsolation as the boundary
    }
  })

  mainWindow = window
  window.on('closed', () => {
    mainWindow = null
  })
  window.on('ready-to-show', () => window.show())

  // Open external links in the OS browser, never in-app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  // electron-vite injects ELECTRON_RENDERER_URL in dev; load the built file in prod.
  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return window
}

app.whenReady().then(() => {
  registerIpcHandlers()
  createWindow()
  initAutoUpdates(() => mainWindow)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Best-effort cleanup of extracted bundle temp dirs before exit.
app.on('before-quit', (event) => {
  event.preventDefault()
  void disposeIpc().finally(() => {
    app.removeAllListeners('before-quit')
    app.quit()
  })
})
