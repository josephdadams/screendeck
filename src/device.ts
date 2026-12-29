import { BrowserWindow, screen } from 'electron'
import * as path from 'path'
import ShortUniqueId from 'short-uuid'
import { showDevTools } from './utils' // Import utility to check if dev tools should be shown
import { updateTrayMenu } from './tray'
import { store } from './store'
import { defaultDeviceConfig, DeviceSettings } from './defaults'

// Read a device's saved settings, filling in the default for any never saved
export function getDeviceSettings(deviceId: string): DeviceSettings {
    const saved = store.get(`device.${deviceId}`, {}) as Partial<DeviceSettings>
    const settings: Record<string, unknown> = {}
    for (const [key, defaultValue] of Object.entries(defaultDeviceConfig)) {
        settings[key] = saved[key as keyof DeviceSettings] ?? defaultValue
    }
    return settings as DeviceSettings
}

// Electron's default always-on-top level ('floating') makes Windows insert the
// window directly behind the taskbar, again on every activation. Windows drops
// a window's topmost status when it is placed behind a non-topmost window, so
// the deck can end up behind everything else whenever the taskbar isn't
// topmost (#88). 'pop-up-menu' is the lowest level that skips that step.
export function applyAlwaysOnTop(win: BrowserWindow, alwaysOnTop: boolean) {
    if (process.platform === 'win32') {
        win.setAlwaysOnTop(alwaysOnTop, 'pop-up-menu')
    } else {
        win.setAlwaysOnTop(alwaysOnTop)
    }
}

export function createDeviceWindows() {
    const deviceIds = store.get('deviceIds') as string[] | undefined
    // Create windows for each device
    deviceIds?.forEach((deviceId) => {
        createDeviceWindow(deviceId)
    })
}

// Create a window for each device
export function createDeviceWindow(deviceId: string) {
    console.log(`Creating window for deviceId: ${deviceId}`)

    //get properties by deviceId
    const {
        columnCount,
        rowCount,
        bitmapSize,
        alwaysOnTop,
        movable,
        resizable,
        disablePress,
        backgroundColor,
        backgroundOpacity,
    } = getDeviceSettings(deviceId)
    const collapsed = store.get(`device.${deviceId}.collapsed`, false)

    const { width, height } = calculateWindowSize(
        columnCount,
        rowCount,
        bitmapSize
    )
    const primaryDisplay = screen.getPrimaryDisplay()
    const { width: screenWidth } = primaryDisplay.workAreaSize

    // Restore position from store or use defaults
    const x = store.get(`device.${deviceId}.x`, screenWidth - width - 20)
    const y = store.get(`device.${deviceId}.y`, 20)

    const win = new BrowserWindow({
        width: width,
        // If this device was collapsed when the app last quit, launch
        // already collapsed instead of flashing full-size first (#40).
        height: collapsed ? COLLAPSED_HEIGHT : height,
        x: x,
        y: y,
        transparent: true,
        frame: false,
        alwaysOnTop: alwaysOnTop,
        // Resizing and collapsing fight each other (aspect-ratio lock vs. a
        // tiny fixed collapsed height), so a collapsed window is never
        // resizable - toggleDeviceCollapsed() restores this on expand.
        resizable: resizable && !collapsed,
        skipTaskbar: true,
        movable: movable,
        hasShadow: false,
        fullscreenable: false,
        focusable: true,
        title: `ScreenDeck - ${deviceId}`,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true, // Enable context isolation for security
            nodeIntegration: false, // Disable nodeIntegration for security
        },
    })

    // On macOS, keep the overlay visible across all Spaces/desktops and over full-screen apps
    if (process.platform === 'darwin') {
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    }

    applyAlwaysOnTop(win, alwaysOnTop)

    if (resizable && !collapsed) {
        applyResizeConstraints(win, columnCount, rowCount)
    }

    win.loadFile(path.join(__dirname, '../public/index.html'), {
        query: { deviceId },
    })

    win.webContents.on('did-finish-load', () => {
        win.webContents.send('updateBackground', {
            backgroundColor,
            backgroundOpacity,
        })

        win.webContents.send('disablePress', disablePress)
    })

    //show devtools
    if (showDevTools) {
        win.webContents.openDevTools({
            mode: 'detach', // Open in a separate window
        })
    }

    //hide the window initially
    win.hide()

    // Handle window events
    win.on('focus', () => {
        win.webContents.send('windowFocused', { deviceId })
        updateTrayMenu()
    })
    win.on('blur', () => {
        win.webContents.send('windowBlurred', { deviceId })
        updateTrayMenu()
    })
    win.on('close', (event) => {
        if (global.isQuitting) {
            return
        }
        event.preventDefault() // Prevent default close behavior
        win.hide() // Hide the window instead of closing it
        win.webContents.send('windowClosed', { deviceId })
        updateTrayMenu()
    })
    win.on('show', () => {
        win.webContents.send('windowShown', { deviceId })
        updateTrayMenu()
    })
    win.on('hide', () => {
        win.webContents.send('windowHidden', { deviceId })
        updateTrayMenu()
    })

    win.on('move', () => {
        const { x, y } = win.getBounds()
        store.set(`device.${deviceId}.x`, x)
        store.set(`device.${deviceId}.y`, y)
    })

    global.deviceWindows.set(deviceId, win)
}

// Show all device windows
// When `ignoreHiddenState` is true, every device window is shown regardless of
// its persisted per-device `hidden` flag. This is used on initial app startup so
// that a device the user previously closed (which sets `hidden = true`) doesn't
// stay hidden forever. During normal operation (tray Hide/Show, in-window close
// button, etc.) callers should omit the argument to keep respecting `hidden`.
export function showWindows(ignoreHiddenState = false) {
    global.deviceWindows.forEach((win, deviceId) => {
        console.log(`Showing window for deviceId: ${deviceId}`)
        const hidden = store.get(`device.${deviceId}.hidden`, false)
        const edgeReveal = store.get(`device.${deviceId}.edgeReveal`, false)
        if (ignoreHiddenState || !hidden) {
            // An edgeReveal device isn't force-shown here (#10) - it starts
            // hidden and the poll loop in startEdgeRevealPolling() reveals
            // it when the cursor nears its corner instead.
            if (edgeReveal) {
                win.hide()
                return
            }
            win.show()
            win.focus()
            win.webContents.send('windowShown', { deviceId })
        } else {
            win.hide()
        }
    })
    console.log('All device windows shown')
}

// Hide every device window, persisting the hidden state for each.
export function hideAllDeviceWindows() {
    global.deviceWindows.forEach((win, deviceId) => {
        if (win.isVisible()) {
            win.hide()
            store.set(`device.${deviceId}.hidden`, true)
        }
    })
    updateTrayMenu()
}

// Show every device window, persisting the hidden state for each.
export function showAllDeviceWindows() {
    global.deviceWindows.forEach((win, deviceId) => {
        if (!win.isVisible()) {
            win.show()
            store.set(`device.${deviceId}.hidden`, false)
        }
    })
    updateTrayMenu()
}

// Toggles all device windows based on aggregate visibility: if any window is
// currently visible, hide all of them; otherwise show all of them. Used by
// the "Show/Hide All" app-level hotkey (issue #38).
export function toggleAllDeviceWindows() {
    const anyVisible = Array.from(global.deviceWindows.values()).some((win) =>
        win.isVisible()
    )
    if (anyVisible) {
        hideAllDeviceWindows()
    } else {
        showAllDeviceWindows()
    }
}

// Toggles a single device window's visibility. Used by the per-device
// "Show/Hide" app-level hotkey (issue #38).
export function toggleDeviceWindow(deviceId: string) {
    const win = global.deviceWindows.get(deviceId)
    if (!win) return

    if (win.isVisible()) {
        win.hide()
        store.set(`device.${deviceId}.hidden`, true)
    } else {
        win.show()
        store.set(`device.${deviceId}.hidden`, false)
    }
    updateTrayMenu()
}

// Show or hide device labels in all windows
export function showDeviceLabels(show: boolean) {
    global.deviceWindows.forEach((win, deviceId) => {
        win.webContents.send('showDeviceLabel', { deviceId, show })
    })
}

// Create a new device with default settings
export function createNewDevice(): string {
    const newDeviceId = generateDeviceId()

    // Also store default per-device settings
    store.set(`device.${newDeviceId}`, { ...defaultDeviceConfig })

    console.log(`Generated new deviceId: ${newDeviceId}`)

    return newDeviceId
}

// Generate a new unique deviceId
function generateDeviceId(): string {
    const uuidGenerator = ShortUniqueId()
    return `screendeck-${uuidGenerator.new()}`
}

// Calculate the window size based on the number of columns, rows, and bitmap size
export function calculateWindowSize(
    columnCount: number,
    rowCount: number,
    bitmapSize: number
) {
    const KEY_WIDTH = bitmapSize
    const KEY_HEIGHT = bitmapSize
    const PADDING = 20
    const GAP = 10
    const rows = rowCount
    const width =
        columnCount * KEY_WIDTH + (columnCount - 1) * GAP + PADDING * 2
    const height = rows * KEY_HEIGHT + (rows - 1) * GAP + PADDING * 2
    return { width, height }
}

// Bounds on the effective per-key bitmap size a resizable window is allowed
// to be dragged to (issue #13) - keeps keys from shrinking to unusable
// slivers or growing to unreasonably large squares.
export const MIN_BITMAP_SIZE = 30
export const MAX_BITMAP_SIZE = 200

// Window height when a device is collapsed (issue #40) - just tall enough
// to show the drag handle strip so it stays grabbable/double-clickable.
export const COLLAPSED_HEIGHT = 36

// Locks a resizable device window's aspect ratio to the key grid's
// columns:rows so OS resize handles keep every key square, and clamps the
// draggable size range to MIN_BITMAP_SIZE..MAX_BITMAP_SIZE per key (#13).
export function applyResizeConstraints(
    win: BrowserWindow,
    columnCount: number,
    rowCount: number
) {
    win.setAspectRatio(columnCount / rowCount)

    const { width: minWidth, height: minHeight } = calculateWindowSize(
        columnCount,
        rowCount,
        MIN_BITMAP_SIZE
    )
    const { width: maxWidth, height: maxHeight } = calculateWindowSize(
        columnCount,
        rowCount,
        MAX_BITMAP_SIZE
    )
    win.setMinimumSize(minWidth, minHeight)
    win.setMaximumSize(maxWidth, maxHeight)
}

function setDeviceWindowSize(
    win: BrowserWindow,
    deviceId: string,
    width: number,
    height: number
) {
    // Resizing by hand and fitting the window to the used keys fight each
    // other, so Hide Empty Keys wins over Resizable.
    const { resizable, hideEmptyKeys } = getDeviceSettings(deviceId)
    const canResize = resizable && !hideEmptyKeys

    // This runs on every key draw, so only touch the window when needed
    const bounds = win.getBounds()
    if (bounds.width !== width || bounds.height !== height) {
        // On Windows, BrowserWindow.setBounds() can behave unreliably on
        // resizable: false windows, sometimes only applying one axis of the
        // resize (see #33). Temporarily allow resizing around the call as a
        // workaround.
        win.setResizable(true)
        win.setBounds({ ...bounds, width, height })
    }
    if (win.isResizable() !== canResize) {
        win.setResizable(canResize)
    }
}

//this is for the "hide empty keys" feature
export function resizeWindowForDevice(deviceId: string) {
    const win = global.deviceWindows.get(deviceId)
    if (!win) {
        console.warn(`No window found for device ${deviceId}`)
        return
    }

    // Leave a collapsed window alone; expanding it restores the full size
    if (store.get(`device.${deviceId}.collapsed`, false)) return

    const { hideEmptyKeys, bitmapSize, columnCount, rowCount } =
        getDeviceSettings(deviceId)

    const keyMap = global.keyStates.get(deviceId)
    if (!hideEmptyKeys || !keyMap || keyMap.size === 0) {
        // Default grid size
        const { width, height } = calculateWindowSize(
            columnCount,
            rowCount,
            bitmapSize
        )
        setDeviceWindowSize(win, deviceId, width, height)
        return
    }

    // Find used keys
    let minX = Infinity,
        maxX = -Infinity,
        minY = Infinity,
        maxY = -Infinity
    for (const keyIndex of keyMap.keys()) {
        const x = keyIndex % columnCount
        const y = Math.floor(keyIndex / columnCount)
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minY = Math.min(minY, y)
        maxY = Math.max(maxY, y)
    }

    const visibleCols = maxX - minX + 1
    const visibleRows = maxY - minY + 1

    const { width, height } = calculateWindowSize(
        visibleCols,
        visibleRows,
        bitmapSize
    )
    console.log(
        `[Resize] ${deviceId}: ${visibleCols} cols x ${visibleRows} rows → ${width}x${height}`
    )

    setDeviceWindowSize(win, deviceId, width, height)
}

// --- Edge-reveal support (#10) ---
//
// A device with `edgeReveal` enabled stays hidden until the cursor
// approaches whichever screen corner its window is closest to, then shows
// without stealing focus and hides again a short delay after the cursor
// moves away from both the corner and the window itself.

const EDGE_REVEAL_POLL_INTERVAL = 150 // ms between cursor checks
const EDGE_REVEAL_ZONE_SIZE = 40 // px from the exact screen corner
const EDGE_REVEAL_HIDE_DELAY = 500 // ms cursor must be away before hiding

const edgeRevealHideTimers = new Map<string, NodeJS.Timeout>()

interface ScreenPoint {
    x: number
    y: number
}

interface ScreenRect {
    x: number
    y: number
    width: number
    height: number
}

// Whichever corner of `workArea` the window's center is closest to.
function getNearestCorner(
    windowBounds: ScreenRect,
    workArea: ScreenRect
): ScreenPoint {
    const centerX = windowBounds.x + windowBounds.width / 2
    const centerY = windowBounds.y + windowBounds.height / 2
    const isLeft = centerX < workArea.x + workArea.width / 2
    const isTop = centerY < workArea.y + workArea.height / 2

    return {
        x: isLeft ? workArea.x : workArea.x + workArea.width,
        y: isTop ? workArea.y : workArea.y + workArea.height,
    }
}

function isPointNearCorner(
    point: ScreenPoint,
    corner: ScreenPoint,
    zoneSize: number
): boolean {
    return (
        Math.abs(point.x - corner.x) <= zoneSize &&
        Math.abs(point.y - corner.y) <= zoneSize
    )
}

function isPointInBounds(point: ScreenPoint, bounds: ScreenRect): boolean {
    return (
        point.x >= bounds.x &&
        point.x <= bounds.x + bounds.width &&
        point.y >= bounds.y &&
        point.y <= bounds.y + bounds.height
    )
}

// Starts a single persistent poll loop covering every device window, rather
// than one timer per device - cheap no-op for devices without edgeReveal
// enabled. Call once at app startup.
export function startEdgeRevealPolling() {
    setInterval(() => {
        const cursor = screen.getCursorScreenPoint()

        global.deviceWindows.forEach((win, deviceId) => {
            const edgeReveal = store.get(`device.${deviceId}.edgeReveal`, false)
            if (!edgeReveal) return

            // Manually hidden via the tray/close button takes precedence -
            // edgeReveal doesn't reveal a device the user explicitly hid.
            const hidden = store.get(`device.${deviceId}.hidden`, false)
            if (hidden) return

            const windowBounds = win.getBounds()
            const display = screen.getDisplayNearestPoint({
                x: windowBounds.x,
                y: windowBounds.y,
            })
            const corner = getNearestCorner(windowBounds, display.workArea)
            const nearCorner = isPointNearCorner(
                cursor,
                corner,
                EDGE_REVEAL_ZONE_SIZE
            )
            const overWindow = isPointInBounds(cursor, windowBounds)

            if (nearCorner || overWindow) {
                const existingTimer = edgeRevealHideTimers.get(deviceId)
                if (existingTimer) {
                    clearTimeout(existingTimer)
                    edgeRevealHideTimers.delete(deviceId)
                }
                if (!win.isVisible()) {
                    win.showInactive()
                }
            } else if (win.isVisible() && !edgeRevealHideTimers.has(deviceId)) {
                const timer = setTimeout(() => {
                    win.hide()
                    edgeRevealHideTimers.delete(deviceId)
                }, EDGE_REVEAL_HIDE_DELAY)
                edgeRevealHideTimers.set(deviceId, timer)
            }
        })
    }, EDGE_REVEAL_POLL_INTERVAL)
}

// --- Window hover tracking ---
//
// The renderer can't work this out on its own: most of a deck window's
// surface is a `-webkit-app-region: drag` region, and Chromium doesn't deliver
// mouse events over drag regions - so moving the cursor off a key and onto the
// keypad background fires a spurious `mouseleave` on <body> even though the
// cursor never left the window. That made dim-on-leave dim the deck, and the
// close button disappear, while the mouse was still inside it.
//
// Polling the real cursor position against the window bounds (same approach as
// edge-reveal above) gives the renderer a hover state that covers the whole
// window, drag regions included.

const WINDOW_HOVER_POLL_INTERVAL = 100 // ms between cursor checks

// Last hover state pushed to each device's renderer, so the poll only sends
// on transitions rather than every tick.
const windowHoverStates = new Map<string, boolean>()

export function startWindowHoverPolling() {
    setInterval(() => {
        const cursor = screen.getCursorScreenPoint()

        global.deviceWindows.forEach((win, deviceId) => {
            if (win.isDestroyed() || !win.isVisible()) {
                // Forget the cached state so the next poll after this window
                // comes back pushes a fresh one.
                windowHoverStates.delete(deviceId)
                return
            }

            const hovered = isPointInBounds(cursor, win.getBounds())
            if (windowHoverStates.get(deviceId) === hovered) return

            windowHoverStates.set(deviceId, hovered)
            win.webContents.send('windowHover', hovered)
        })
    }, WINDOW_HOVER_POLL_INTERVAL)
}
