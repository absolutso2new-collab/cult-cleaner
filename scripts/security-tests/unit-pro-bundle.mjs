// src/main/pro-pack.ts
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
var sessionKey = randomBytes(32);
var HIVES = /* @__PURE__ */ new Set(["HKLM", "HKCU"]);
var NAME = /^[^\\/\u0000-\u001f]{0,200}$/;
var REG_PATH = /^[A-Za-z0-9_ .,&#@+(){}\\-]{1,260}$/;
var SVC_NAME = /^[A-Za-z0-9_.-]{1,80}$/;
var TASK_PATH = /^\\[A-Za-z0-9_ .,(){}\\-]{1,260}$/;
var FORBIDDEN = /(\\Run(Once)?(Ex|Services)?(\\|$)|Image File Execution Options|\\Winlogon|AppInit_DLLs|\\Userinit|\\Windows Defender|\\Policies\\Microsoft\\Windows Defender|\\Control\\Lsa|\\SafeBoot|\\Control\\Session Manager\\(BootExecute|PendingFileRenameOperations)|\\Services\\[^\\]+\\(ImagePath|DLL|Parameters\\ServiceDll)|\\Shell Folders|\\Environment$)/i;
var isScalar = (v) => v === null || typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 4294967295 || typeof v === "string" && v.length <= 200;
function validOp(op) {
  if (!op || typeof op !== "object") return false;
  const o = op;
  switch (o.k) {
    case "reg":
      return typeof o.h === "string" && HIVES.has(o.h) && typeof o.p === "string" && REG_PATH.test(o.p) && !FORBIDDEN.test(o.p) && typeof o.n === "string" && NAME.test(o.n) && (o.t === "DWord" || o.t === "String") && isScalar(o.on) && isScalar(o.off);
    case "svc":
      return Array.isArray(o.names) && o.names.length >= 1 && o.names.length <= 20 && o.names.every((n) => typeof n === "string" && SVC_NAME.test(n));
    case "task":
      return Array.isArray(o.paths) && o.paths.length >= 1 && o.paths.length <= 30 && o.paths.every((p) => typeof p === "string" && TASK_PATH.test(p));
    case "key":
      return typeof o.h === "string" && HIVES.has(o.h) && typeof o.p === "string" && REG_PATH.test(o.p) && !FORBIDDEN.test(o.p) && typeof o.root === "string" && REG_PATH.test(o.root) && !FORBIDDEN.test(o.root);
    case "hibernate":
      return true;
    default:
      return false;
  }
}
function validatePack(raw, known) {
  if (!raw || typeof raw !== "object") return null;
  const { version, tweaks } = raw;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) return null;
  if (!tweaks || typeof tweaks !== "object" || Array.isArray(tweaks)) return null;
  const out = {};
  for (const [id, ops] of Object.entries(tweaks)) {
    if (!known.has(id)) continue;
    if (!Array.isArray(ops) || ops.length === 0 || ops.length > 40 || !ops.every(validOp)) return null;
    out[id] = ops;
  }
  return { version, tweaks: out };
}

// scripts/security-tests/stub-device.mjs
var getDeviceId = async () => "dev";

// scripts/security-tests/stub-license.mjs
var readToken = () => globalThis.__payload ?? null;
var trustedNow = () => globalThis.__now ?? 1e3;

// scripts/security-tests/stub-store.mjs
var getState2 = () => ({ license: globalThis.__lic ?? null, aiApiKey: "" });

// src/main/pro-gate.ts
var mismatches = 0;
var suspendAt = 0;
async function tokenSaysPro() {
  const license = getState2().license;
  if (!license) return false;
  const payload = readToken(license.token, await getDeviceId());
  if (!payload) return false;
  const now = trustedNow(payload.iat);
  return (payload.exp === 0 || now < payload.exp) && now < payload.grace;
}
function isSuspended() {
  return suspendAt > 0 && Date.now() >= suspendAt;
}
async function gate(feature, claimedPro) {
  const real = await tokenSaysPro();
  if (!claimedPro) return "free";
  if (real && !isSuspended()) return "ok";
  if (real) return "silent";
  mismatches++;
  if (mismatches >= 2 && suspendAt === 0) suspendAt = Date.now() + (10 + Math.random() * 30) * 6e4;
  console.warn(`[ProGate] \u0440\u0430\u0441\u0445\u043E\u0436\u0434\u0435\u043D\u0438\u0435 \u043F\u0440\u043E\u0432\u0435\u0440\u043E\u043A (${feature})`);
  return "silent";
}

// server/src/pro-pack.ts
var PRO_PACK = {
  "hags": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers",
      "n": "HwSchMode",
      "t": "DWord",
      "on": 2,
      "off": 1
    }
  ],
  "mmcssGames": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games",
      "n": "Priority",
      "t": "DWord",
      "on": 6,
      "off": 2
    },
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games",
      "n": "Scheduling Category",
      "t": "String",
      "on": "High",
      "off": "Medium"
    },
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games",
      "n": "SFIO Priority",
      "t": "String",
      "on": "High",
      "off": "Normal"
    }
  ],
  "systemResponsiveness": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile",
      "n": "SystemResponsiveness",
      "t": "DWord",
      "on": 0,
      "off": 20
    }
  ],
  "networkThrottling": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile",
      "n": "NetworkThrottlingIndex",
      "t": "DWord",
      "on": 4294967295,
      "off": 10
    }
  ],
  "powerThrottling": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SYSTEM\\CurrentControlSet\\Control\\Power\\PowerThrottling",
      "n": "PowerThrottlingOff",
      "t": "DWord",
      "on": 1,
      "off": null
    }
  ],
  "timerResolution": [
    {
      "k": "reg",
      "h": "HKLM",
      "p": "SYSTEM\\CurrentControlSet\\Control\\Session Manager\\kernel",
      "n": "GlobalTimerResolutionRequests",
      "t": "DWord",
      "on": 1,
      "off": null
    }
  ],
  "svc-printer": [
    {
      "k": "svc",
      "names": [
        "Spooler",
        "PrintNotify"
      ]
    }
  ],
  "svc-bluetooth": [
    {
      "k": "svc",
      "names": [
        "bthserv",
        "BthAvctpSvc",
        "BTAGService"
      ]
    }
  ],
  "svc-xbox": [
    {
      "k": "svc",
      "names": [
        "XblAuthManager",
        "XblGameSave",
        "XboxNetApiSvc",
        "XboxGipSvc"
      ]
    }
  ],
  "svc-biometrics": [
    {
      "k": "svc",
      "names": [
        "WbioSrvc"
      ]
    }
  ],
  "svc-diagnostics": [
    {
      "k": "svc",
      "names": [
        "DPS",
        "WdiServiceHost",
        "WdiSystemHost"
      ]
    }
  ],
  "svc-sysmain": [
    {
      "k": "svc",
      "names": [
        "SysMain",
        "WSearch"
      ]
    }
  ],
  "svc-remote": [
    {
      "k": "svc",
      "names": [
        "RemoteRegistry",
        "SCardSvr",
        "ScDeviceEnum",
        "CertPropSvc"
      ]
    }
  ],
  "svc-wlan": [
    {
      "k": "svc",
      "names": [
        "WlanSvc",
        "Wcmsvc"
      ]
    }
  ]
};
export {
  PRO_PACK,
  gate,
  isSuspended,
  validatePack
};
