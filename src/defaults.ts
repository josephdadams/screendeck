// src/defaults.ts

import os from 'os'

export const defaultSettings = {
    companionIP: '127.0.0.1',
    companionPort: 16622,
    showOnStartup: true,
    deviceIds: [],
    installationName: `ScreenDeck ${os.hostname()}`,
    mdnsEnabled: true,
    restEnabled: true,
    restPort: 9999,
}

// Per-device settings. This is the only place their defaults are defined, so the
// deck window, the Settings window and "Reset to Defaults" can't disagree
// about a setting that was never saved for a device (#88).
export const defaultDeviceConfig = {
    columnCount: 8,
    rowCount: 4,
    bitmapSize: 72,
    alwaysOnTop: true,
    movable: true,
    resizable: false,
    disablePress: false,
    dimOnLeave: false,
    autoHide: false,
    edgeReveal: false,
    hideEmptyKeys: false,
    backgroundColor: '#000000',
    backgroundOpacity: 0.5,
}

export type DeviceSettings = typeof defaultDeviceConfig

export type SettingsType = typeof defaultSettings
