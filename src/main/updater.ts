import { app, dialog, BrowserWindow } from 'electron'
import pkg from 'electron-updater'

// electron-updater is CommonJS; destructure the default export under ESM.
const { autoUpdater } = pkg

/**
 * Wires up auto-updates from GitHub Releases (configured via the `publish`
 * block in electron-builder.yml). On launch (packaged builds only) it checks
 * for a newer release, downloads it in the background, and prompts the user to
 * restart when ready. No-op in dev (the updater requires a packaged app).
 */
export function initAutoUpdates(getWindow: () => BrowserWindow | null): void {
  if (!app.isPackaged) return

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('update-downloaded', (info) => {
    const win = getWindow() ?? undefined
    void dialog
      .showMessageBox(win as BrowserWindow, {
        type: 'info',
        buttons: ['Restart now', 'Later'],
        defaultId: 0,
        cancelId: 1,
        title: 'Update available',
        message: `AI Log Parser ${info.version} is ready to install.`,
        detail: 'Restart the app to apply the update (it will also install automatically on next quit).'
      })
      .then((r) => {
        if (r.response === 0) autoUpdater.quitAndInstall()
      })
  })

  autoUpdater.on('error', (err) => {
    // Don't interrupt the user on update-check failures (offline, no release yet, etc.).
    console.error('[updater]', err == null ? 'unknown error' : (err.stack || err).toString())
  })

  autoUpdater.checkForUpdates().catch((err) => {
    console.error('[updater] check failed:', err)
  })
}
