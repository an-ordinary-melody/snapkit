import { app, BrowserWindow, clipboard, ipcMain, screen, systemPreferences, type Display, type Rectangle } from 'electron'
import { readFile, stat } from 'fs/promises'
import { extname, join } from 'path'
import { IPC, type ArmPayload, type CaptureDoc, type CopyExtra, type DecorateResult, type OutputOptions, type HistoryRecord, type PixelsPayload } from '@shared/ipc'
import { grabAllScreens } from './capture'
import { getSettings } from './settings'
import type { CompressPreset } from '@shared/settings'
import { compressPng } from './compress'
import { recognizeText } from './ocr'
import { rememberArea } from './lastArea'
import { copyPng, savePng } from './output'
import { log } from './log'
import { disableWindowAnimations } from './noAnimation'
import { ipcHandle, ipcOn } from './security'
import { createThumb, hasPins, keepPinsOnTop, linkThumbToHistory } from './pin'
import { addToHistory } from './history'
import { scene, sceneArm, sceneGrab } from './scene'

const isMac = process.platform === 'darwin'

/** One preloaded, hidden overlay window per display so capture mode opens instantly. */
const overlays = new Map<number, BrowserWindow>()

let session = 0
let active = false
/** When this capture's overlay went on screen, and whether any input has reached it since. */
let shownAt = 0
let touched = false
/** When capture mode last opened, and how (to open it again the same way). */
let openedAt = 0
let lastOpen: { preset?: { display: Display; rect: Rectangle }; textOnly: boolean } = { textOnly: false }
const modeListeners: ((on: boolean) => void)[] = []
/** Called when capture mode (or an edit session) opens or closes. */
export const onCaptureMode = (cb: (on: boolean) => void) => void modeListeners.push(cb)
function setActive(on: boolean) {
  if (active === on) return
  active = on
  for (const cb of modeListeners) cb(on)
}
/** While editing a floating preview: where the edited result goes. */
let editTarget: ((png: Buffer, doc: CaptureDoc) => void) | null = null

function overlayUrl(win: BrowserWindow) {
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    return win.loadURL(process.env.ELECTRON_RENDERER_URL + '#overlay')
  }
  return win.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'overlay' })
}

function createOverlay(display: Display): BrowserWindow {
  const { x, y, width, height } = display.bounds
  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    enableLargerThanScreen: true,
    roundedCorners: false,
    transparent: true,
    backgroundColor: '#00000000',
    // A non-activating panel can sit above full-screen apps on macOS. Windows: a tool window,
    // so the (always shown, see keepShown) window stays out of Alt+Tab and the taskbar.
    ...(isMac ? { type: 'panel' as const } : { type: 'toolbar' as const }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false
    }
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  win.setBounds(display.bounds)
  win.setOpacity(0)
  disableWindowAnimations(win)
  // Windows: shown once, invisible, and then kept that way between captures (see keepShown).
  if (keepShown) {
    conceal(win)
    win.once('ready-to-show', () => !win.isDestroyed() && !active && win.showInactive())
  }
  overlayUrl(win)
  win.on('closed', () => overlays.delete(display.id))
  // Diagnostics: overlay errors and crashes go to main.log.
  win.webContents.on('console-message', (_e, level, message, line, source) => {
    if (level >= 3) log(`[overlay ${display.id}] ${message} (${source.split('/').pop()}:${line})`)
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    log(`[overlay ${display.id}] renderer gone: ${details.reason} (exit ${details.exitCode})`)
    if (active) endCapture()
    if (!win.isDestroyed()) win.destroy()
    overlays.set(display.id, createOverlay(display))
  })
  win.on('unresponsive', () => {
    log(`[overlay ${display.id}] unresponsive`)
    forceEndCapture('overlay stopped responding')
  })
  return win
}

export function rebuildOverlays() {
  for (const win of overlays.values()) win.destroy()
  overlays.clear()
  for (const d of screen.getAllDisplays()) overlays.set(d.id, createOverlay(d))
}

/** Hide overlays without ever showing a stale frame next time. */
/** Capture mode (or an edit session) is open. */
export const isCapturing = () => active

/** Capture mode closes by itself after this long without any input. */
const IDLE_LIMIT_MS = Number(process.env.SNAPKIT_IDLE_MS) || 3 * 60 * 1000 // the env var is for tests
let idleTimer: NodeJS.Timeout | null = null

function touchIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => forceEndCapture(`no input for ${Math.round(IDLE_LIMIT_MS / 1000)} s`), IDLE_LIMIT_MS)
}

/**
 * Safety net: close capture mode right now, without waiting for the overlay
 * page (it may be stuck). Used when the hotkey is pressed again, when the
 * overlay doesn't respond, and after a long idle time.
 */
export function forceEndCapture(reason: string) {
  if (!active) return
  log(`capture closed: ${reason}`)
  endCapture()
  for (const win of overlays.values()) if (!win.isDestroyed()) conceal(win)
  releaseFocus()
}

/** A stuck overlay page is replaced so the next capture starts clean. */
/**
 * Windows animates a window every time it's shown (it fades in while growing from about 95%),
 * which left the screen's edges uncovered for a moment when capture mode opened. Turning that
 * off per window (disableWindowAnimations) isn't enough: Chromium resets it when it shows the
 * window. So on Windows the capture window is never hidden: between captures it stays shown,
 * invisible (opacity 0), click-through and behind other windows; capture mode only raises it.
 */
const keepShown = process.platform === 'win32'

/** Out of the way until the next capture: hidden on macOS; on Windows invisible, click-through, not on top. */
function conceal(win: BrowserWindow, immediately = true) {
  win.setOpacity(0)
  if (!keepShown) {
    if (immediately) win.hide()
    return
  }
  win.setIgnoreMouseEvents(true)
  win.setAlwaysOnTop(false)
  if (win.isFocused()) win.blur() // the keyboard goes back to the app below
}

/** On screen for capture mode, still invisible (setOpacity(1) shows it once the dim is drawn). */
function reveal(win: BrowserWindow) {
  if (!keepShown) return win.showInactive()
  win.setIgnoreMouseEvents(false)
  win.setAlwaysOnTop(true, 'screen-saver')
  if (!win.isVisible()) win.showInactive() // e.g. after "Show desktop"
  win.moveTop()
}

/**
 * macOS: after days of running, a capture window can stop reaching the screen. Capture
 * mode opens and takes the keyboard, but nothing shows, so the hotkey seems to do nothing
 * and pressing it again closes what you never saw. A press soon after opening, with no
 * input in between, is taken as that: the windows are replaced, as a restart would.
 * (If you did see it and just changed your mind, rebuilding costs nothing you'd notice.)
 */
const UNSEEN_MS = 15_000
const unseenOverlay = () => isMac && !editTarget && !touched && shownAt > 0 && Date.now() - shownAt < UNSEEN_MS

/** For main.log: what the capture windows look like to Electron. */
function logOverlayState() {
  for (const [id, w] of overlays) {
    if (w.isDestroyed()) continue
    const b = w.getBounds()
    const d = screen.getAllDisplays().find((x) => x.id === id)?.bounds
    log(
      `[overlay ${id}] visible ${w.isVisible()}, opacity ${w.getOpacity()}, focused ${w.isFocused()}, on top ${w.isAlwaysOnTop()}, ` +
        `bounds ${b.x},${b.y} ${b.width}x${b.height} (display ${d ? `${d.x},${d.y} ${d.width}x${d.height}` : 'gone'}), ` +
        `page ${w.webContents.isCrashed() ? 'crashed' : 'alive'}`
    )
  }
}

/**
 * macOS: a capture window can also stop counting as on every Space. Capture mode opened from a
 * full-screen app then makes macOS slide over to the desktop the window is on. The active Space
 * changing right as capture mode opens is taken as that: the windows are replaced and capture
 * mode opens again (once; macOS slides back when it closes).
 */
let lastSpaceFix = 0
export function watchSpaces() {
  if (!isMac) return
  systemPreferences.subscribeWorkspaceNotification('NSWorkspaceActiveSpaceDidChangeNotification', () => {
    if (!active || editTarget || touched || Date.now() - openedAt > 1500) return
    const retry = Date.now() - lastSpaceFix > 30_000
    log(`[overlay] macOS moved to another Space to show capture mode${retry ? ': replacing the capture windows and opening it again' : ' again'}`)
    logOverlayState()
    forceEndCapture('capture window was on another Space')
    rebuildOverlays()
    if (!retry) return
    lastSpaceFix = Date.now()
    const { preset, textOnly } = lastOpen
    setTimeout(() => void startCapture(Date.now(), preset, textOnly), 700) // after macOS slides back
  })
}

function replaceOverlay(display: Display) {
  const old = overlays.get(display.id)
  if (old && !old.isDestroyed()) old.destroy()
  overlays.set(display.id, createOverlay(display))
}

function endCapture() {
  setActive(false)
  editTarget = null
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = null
  const endedSession = session
  for (const win of overlays.values()) {
    if (win.isDestroyed()) continue
    conceal(win, false) // disappears instantly (Windows: and gives the keyboard back right away)
    win.webContents.send(IPC.reset)
    // macOS: hide only after the renderer has painted an empty frame, so the next
    // show() can't flash the previous screenshot.
    waitFor(IPC.cleared, win, null, 150).then(() => {
      if (!keepShown && !active && session === endedSession && !win.isDestroyed()) win.hide()
      keepPinsOnTop() // Windows: a preview shown while this window was up can lose its on-top place
    })
  }
}

/**
 * macOS: give focus back to the app the user was in. Otherwise Snapkit stays
 * the frontmost app with no visible window after a copy, and the next capture
 * is slow or seems to do nothing until the user clicks elsewhere.
 */
function releaseFocus() {
  if (!isMac) return
  returnFocus()
}

/** Give focus back to the app the user was in (keeping pins on screen). */
export function returnFocus() {
  if (!isMac) return
  app.hide()
  // Hiding the app hides pins too: bring them back without taking focus.
  if (hasPins()) app.show()
}

/** `preset`: "Capture last area" opens with that area selected on its display. `textOnly`: "Capture text". */
export async function startCapture(t0 = Date.now(), preset?: { display: Display; rect: Rectangle }, textOnly = false) {
  // The hotkey again closes capture mode, whatever state it's in: a way out
  // that doesn't depend on the overlay page responding.
  if (active) {
    const unseen = unseenOverlay()
    if (unseen) logOverlayState() // before closing hides them
    forceEndCapture(unseen ? 'hotkey pressed again, no input since it opened' : 'hotkey pressed again')
    if (unseen) rebuildOverlays()
    return
  }
  setActive(true)
  const id = ++session
  shownAt = 0
  touched = false
  openedAt = Date.now()
  lastOpen = { preset, textOnly }
  const settings = getSettings()
  const ms = () => `${Date.now() - t0}ms`

  let grabs
  try {
    grabs = scene ? sceneGrab() : await grabAllScreens()
  } catch (err) {
    log('capture failed', err)
    setActive(false)
    return
  }
  if (id !== session) return
  log(`grabbed ${grabs.length} display(s) at ${ms()}`)

  // Displays may have changed since the overlays were built.
  if (grabs.some((g) => !overlays.has(g.display.id))) rebuildOverlays()

  if (isMac) app.show() // undo releaseFocus() so the overlays can appear

  const focusDisplay = preset?.display ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())

  await Promise.all(
    grabs.map(async (g) => {
      const win = overlays.get(g.display.id)
      if (!win || win.isDestroyed()) return
      if (win.webContents.isLoading()) await new Promise<void>((r) => win.webContents.once('did-finish-load', () => r()))

      // Step 1: show the dim right away over the live screen (it still looks identical).
      const arm: ArmPayload = { session: id, displayId: g.display.id, width: g.width, height: g.height, settings }
      if (textOnly) arm.textOnly = true
      if (preset && preset.display.id === g.display.id) arm.area = { x: preset.rect.x, y: preset.rect.y, w: preset.rect.width, h: preset.rect.height }
      if (scene) {
        win.setBounds(g.display.bounds) // the scene's screen size, before the page measures itself
        sceneArm(arm)
      }
      const armed = waitFor(IPC.armed, win, id, 1000)
      win.webContents.send(IPC.arm, arm)
      if (!(await armed)) {
        // Showing a page that doesn't answer could leave a dim you can't get out of.
        forceEndCapture(`overlay ${g.display.id} didn't respond`)
        replaceOverlay(g.display)
        return
      }
      if (id !== session || !active) return
      win.setBounds(g.display.bounds)
      reveal(win)
      // Windows: a hidden window draws nothing, so right after showing it Windows paints a blank
      // white surface until the page's first frame. Keep it invisible until the page has drawn the
      // dim (at most 150 ms, so capture never waits on a stuck page).
      if (!isMac) {
        const drawn = waitFor(IPC.frameReady, win, id, 150)
        win.webContents.send(IPC.frame, id)
        await drawn
        if (id !== session || !active) return
      }
      win.setOpacity(1)
      if (g.display.id === focusDisplay.id) {
        if (isMac) app.focus({ steal: true })
        win.focus()
      }
      log(`display ${g.display.id} shown at ${ms()}`)
      shownAt ||= Date.now()
      touchIdleTimer()

      // Step 2: transfer the frozen image and paint it under the dim.
      const pixels = await g.pixels()
      if (id !== session || !active) return
      const painted = waitFor(IPC.painted, win, id, 2000)
      const payload: PixelsPayload = { session: id, pixels, width: g.width, height: g.height }
      win.webContents.send(IPC.pixels, payload)
      if (!(await painted)) {
        forceEndCapture(`overlay ${g.display.id} never showed the frozen image`)
        replaceOverlay(g.display)
        return
      }
      log(`display ${g.display.id} frozen image painted at ${ms()} (${g.width}x${g.height})`)
    })
  )
}

/**
 * Reopen a capture in the editor (from a floating preview). The overlay on
 * the display under the cursor opens straight into the background editor.
 */
export async function startEdit(doc: CaptureDoc, onDone: (png: Buffer, doc: CaptureDoc) => void) {
  if (active) return
  setActive(true)
  const id = ++session
  editTarget = onDone
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  if (!overlays.has(display.id)) rebuildOverlays()
  const win = overlays.get(display.id)
  if (!win || win.isDestroyed()) return endCapture()
  if (win.webContents.isLoading()) await new Promise<void>((r) => win.webContents.once('did-finish-load', () => r()))
  if (isMac) app.show()
  const arm: ArmPayload = { session: id, displayId: display.id, width: doc.width, height: doc.height, settings: getSettings(), edit: doc }
  const armed = waitFor(IPC.armed, win, id, 300)
  win.webContents.send(IPC.arm, arm)
  await armed
  if (id !== session || !active) return
  win.setBounds(display.bounds)
  reveal(win)
  win.setOpacity(1)
  if (isMac) app.focus({ steal: true })
  win.focus()
}

/**
 * Resolve true when `win` sends `channel` (for `session`, if given), or false
 * after `timeout` ms. Listens with ipcMain directly (the sender is checked
 * here) so the listener can be removed again.
 */
function waitFor(channel: string, win: BrowserWindow, session: number | null, timeout: number) {
  // Kept from the start: the window may be destroyed (replaced) before the answer comes.
  const contents = win.webContents
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      log(`timeout waiting for ${channel}`)
      done(false)
    }, timeout)
    function onMsg(e: Electron.IpcMainEvent, s?: number) {
      if (e.sender === contents && (session === null || s === session)) done(true)
    }
    function done(ok: boolean) {
      clearTimeout(timer)
      ipcMain.off(channel, onMsg)
      resolve(ok)
    }
    ipcMain.on(channel, onMsg)
  })
}

let decorateId = 0
/**
 * Put a full-screen capture on the default background ("Background on by
 * default"), drawn by a capture page (the main process has no canvas). Null
 * when the background is off, or if the page doesn't answer in time: the
 * capture then goes out plain rather than not at all.
 */
export function decorateCapture(png: Buffer, scale: number): Promise<{ png: Buffer; beautify: unknown } | null> {
  const win = [...overlays.values()].find((w) => !w.isDestroyed())
  if (!win || !getSettings().beautify.applyOnCopy) return Promise.resolve(null)
  const id = ++decorateId
  const contents = win.webContents // the window may be replaced before it answers
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      log('[fullscreen] background took too long; copying without it')
      done(null)
    }, 3000)
    function onMsg(e: Electron.IpcMainEvent, gotId: number, result: DecorateResult | null) {
      if (e.sender === contents && gotId === id) done(result ? { png: Buffer.from(result.png), beautify: result.beautify } : null)
    }
    function done(r: { png: Buffer; beautify: unknown } | null) {
      clearTimeout(timer)
      ipcMain.off(IPC.decorated, onMsg)
      resolve(r)
    }
    ipcMain.on(IPC.decorated, onMsg)
    contents.send(IPC.decorate, { id, png: new Uint8Array(png), scale, settings: getSettings() })
  })
}

const IMAGE_TYPES = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic'])

/** "Capture last area": remember the area just copied or saved, on the display of the overlay it came from. */
function rememberSelection(sender: Electron.WebContents, out?: OutputOptions) {
  const a = out?.area
  if (!a) return
  const displayId = [...overlays].find(([, w]) => !w.isDestroyed() && w.webContents === sender)?.[0]
  const display = screen.getAllDisplays().find((d) => d.id === displayId)
  if (display) rememberArea(display, { x: a.x, y: a.y, width: a.w, height: a.h })
}

/** Sessions that copied, saved or finished an edit: only these may add to history (the entry comes after the output). */
const outputSessions = new Set<number>()

export function registerOverlayIpc() {
  const valid = (s: number) => active && s === session

  ipcHandle(IPC.ocr, async (_e, png: ArrayBuffer, languages?: unknown) => {
    if (!(png instanceof ArrayBuffer)) return { error: 'No image' }
    try {
      const override = Array.isArray(languages) ? (languages as import('@shared/ocr').OcrLanguage[]) : undefined
      return await recognizeText(Buffer.from(png), override)
    } catch (err) {
      log('[ocr] failed:', String(err))
      return { error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcOn(IPC.copyText, (_e, s: number, text: string, closeAfterMs?: number) => {
    if (!valid(s) || typeof text !== 'string') return
    clipboard.writeText(text)
    const close = () => {
      if (!valid(s)) return
      endCapture()
      releaseFocus()
    }
    if (closeAfterMs) setTimeout(close, Math.min(Number(closeAfterMs) || 0, 2000))
    else close()
  })

  ipcHandle(IPC.compressedSize, async (_e, png: ArrayBuffer, scale: number, preset: CompressPreset) => {
    if (!(png instanceof ArrayBuffer) || (preset !== 'standard' && preset !== 'smallest')) return 0
    return (await compressPng(Buffer.from(png), Number(scale) || 1, preset)).length
  })

  // Image backgrounds for beautify: only image files a background setting points at, and not huge ones.
  ipcHandle(IPC.readImage, async (_e, path: unknown) => {
    if (typeof path !== 'string' || !IMAGE_TYPES.has(extname(path).toLowerCase())) return null
    const allowed = getSettings().beautify.presets.some((p) => p.background.type === 'image' && p.background.path === path)
    if (!allowed) return null
    try {
      if ((await stat(path)).size > 40 * 1024 * 1024) return null
      return new Uint8Array(await readFile(path))
    } catch (err) {
      log('background image unreadable', path, String(err))
      return null
    }
  })

  ipcOn(IPC.selectionStarted, (e, s: number) => {
    if (!valid(s)) return
    for (const win of overlays.values()) {
      if (!win.isDestroyed() && win.webContents !== e.sender) win.webContents.send(IPC.clearSelection)
    }
  })
  ipcOn(IPC.cancel, (_e, s: number) => {
    if (!valid(s)) return
    endCapture()
    releaseFocus()
  })
  ipcOn(IPC.copy, (e, s: number, png: ArrayBuffer, extra: CopyExtra | undefined, out?: OutputOptions) => {
    if (!valid(s)) return
    outputSessions.add(s)
    rememberSelection(e.sender, out)
    const target = editTarget
    const origin = BrowserWindow.fromWebContents(e.sender)?.getBounds() ?? { x: 0, y: 0 }
    endCapture()
    const buf = Buffer.from(png)
    void copyPng(buf, out)
    if (extra && target) target(buf, extra.doc) // editing a floating preview: update it
    else if (extra) {
      const r = extra.rect
      createThumb(buf, extra.doc, { x: origin.x + r.x, y: origin.y + r.y, width: r.w, height: r.h }, s)
    }
    releaseFocus()
  })
  // Any input in capture mode pushes the idle timeout back.
  ipcOn(IPC.activity, (_e, s: number) => {
    if (s !== session || !active) return
    touched = true
    touchIdleTimer()
  })
  // Sent right after an output; the session has usually ended by then. A capture closed before its
  // output went out (Esc right after ⌘C) has none, so it isn't kept.
  ipcOn(IPC.historyAdd, (_e, r: HistoryRecord) => {
    if (!outputSessions.delete(r?.session)) return
    void addToHistory(r).then((id) => id && linkThumbToHistory(r.session, id))
  })
  ipcOn(IPC.editDone, (_e, s: number, png: ArrayBuffer, doc: CaptureDoc) => {
    if (!valid(s)) return
    outputSessions.add(s)
    editTarget?.(Buffer.from(png), doc)
    endCapture()
    releaseFocus()
  })
  ipcOn(IPC.save, async (e, s: number, png: ArrayBuffer, out?: OutputOptions) => {
    if (!valid(s)) return
    outputSessions.add(s)
    rememberSelection(e.sender, out)
    endCapture() // hide first so the save dialog isn't covered by the overlay
    await savePng(Buffer.from(png), out)
    releaseFocus()
  })
}
