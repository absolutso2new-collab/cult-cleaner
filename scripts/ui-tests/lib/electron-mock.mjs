const noop = () => {}
export const app = { isPackaged:false, getVersion:()=>'0', getPath:()=>process.env.TEMP, name:'x', on:noop, whenReady:()=>Promise.resolve(), getAppPath:()=>'C:/proga' }
export const shell = { openExternal: noop, showItemInFolder: noop }
export const safeStorage = { isEncryptionAvailable:()=>false, encryptString:(s)=>Buffer.from(s), decryptString:(b)=>String(b) }
export const ipcMain = { handle:noop, on:noop }
export const BrowserWindow = class {}
export const dialog = {}, screen = {}, powerMonitor = { on: noop }, Notification = class {}, nativeImage = {}, net = {}, session = {}
export default { app, shell, safeStorage }
