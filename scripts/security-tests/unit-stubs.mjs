export const app = { getPath: () => process.env.TEMP, isPackaged: false }
export const safeStorage = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() }
