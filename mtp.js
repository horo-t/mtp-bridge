/**
 * mtp.js — Zero-dependency MTP (Media Transfer Protocol) / PTP (ISO 15740)
 * implementation over WebUSB API.
 *
 * Designed for cross-platform WebUSB transfers (macOS, Linux, ChromeOS, and Android Chrome).
 * Supports:
 *  - Device discovery (Still Image 0x06/0x01/0x01, 0x06/*, vendor-specific 0xFF/0xFF/0x00)
 *  - Session management & stale data draining
 *  - Storage enumeration & StorageInfo (64-bit capacity & free space)
 *  - Fast folder listing via GetObjectPropList (with GetObjectHandles + GetObjectInfo fallback)
 *  - Lazy thumbnail retrieval (GetThumb 0x100A)
 *  - Streaming downloads via GetPartialObject64 / GetPartialObject / GetObject (>4GB safe)
 *  - Streaming uploads via SendObjectInfo + SendObject (512KB chunks + ZLP)
 *  - Folder creation (Association 0x3001)
 *  - Rename (SetObjectPropValue 0x9804 / ObjectFileName 0xDC07)
 *  - Safe delete (DeleteObject 0x100B)
 *  - Exclusive command queue (Android MTP handles 1 transaction at a time)
 */

export const PTP_TYPE = {
  COMMAND: 1,
  DATA: 2,
  RESPONSE: 3,
  EVENT: 4,
};

export const MTP_OP = {
  GET_DEVICE_INFO: 0x1001,
  OPEN_SESSION: 0x1002,
  CLOSE_SESSION: 0x1003,
  GET_STORAGE_IDS: 0x1004,
  GET_STORAGE_INFO: 0x1005,
  GET_NUM_OBJECTS: 0x1006,
  GET_OBJECT_HANDLES: 0x1007,
  GET_OBJECT_INFO: 0x1008,
  GET_OBJECT: 0x1009,
  GET_THUMB: 0x100a,
  DELETE_OBJECT: 0x100b,
  SEND_OBJECT_INFO: 0x100c,
  SEND_OBJECT: 0x100d,
  GET_PARTIAL_OBJECT: 0x101b,
  GET_PARTIAL_OBJECT_64: 0x95c1,
  GET_OBJECT_PROP_VALUE: 0x9803,
  SET_OBJECT_PROP_VALUE: 0x9804,
  GET_OBJECT_PROP_LIST: 0x9805,
};

export const MTP_RESP = {
  OK: 0x2001,
  GENERAL_ERROR: 0x2002,
  SESSION_NOT_OPEN: 0x2003,
  INVALID_TRANSACTION_ID: 0x2004,
  OPERATION_NOT_SUPPORTED: 0x2005,
  PARAMETER_NOT_SUPPORTED: 0x2006,
  INCOMPLETE_TRANSFER: 0x2007,
  INVALID_STORAGE_ID: 0x2008,
  INVALID_OBJECT_HANDLE: 0x2009,
  DEVICE_PROP_NOT_SUPPORTED: 0x200a,
  PARTIAL_DELETION: 0x200b,
  STORE_FULL: 0x200c,
  OBJECT_WRITE_PROTECTED: 0x200d,
  STORE_READ_ONLY: 0x200e,
  ACCESS_DENIED: 0x200f,
  NO_THUMBNAIL_PRESENT: 0x2010,
  SPECIFICATION_BY_FORMAT_UNSUPPORTED: 0x2014,
  NO_VALID_OBJECT_INFO: 0x2015,
  STORE_NOT_AVAILABLE: 0x2017,
  DEVICE_BUSY: 0x2019,
  INVALID_PARENT_OBJECT: 0x201a,
  INVALID_OBJECT_FORMAT_CODE: 0x201b,
  INVALID_PARAMETER: 0x201d,
  SESSION_ALREADY_OPEN: 0x201e,
  TRANSACTION_CANCELLED: 0x201f,
  INVALID_OBJECT_PROP_CODE: 0xa801,
  INVALID_OBJECT_PROP_FORMAT: 0xa802,
  INVALID_OBJECT_PROP_VALUE: 0xa803,
  OBJECT_TOO_LARGE: 0xa809,
  OBJECT_PROP_NOT_SUPPORTED: 0xa80a,
};

export const MTP_RESP_NAMES = Object.fromEntries(
  Object.entries(MTP_RESP).map(([k, v]) => [v, k])
);

export const MTP_FORMAT = {
  UNDEFINED: 0x3000,
  ASSOCIATION: 0x3001, // Folder
  TEXT: 0x3004,
  HTML: 0x3005,
  WAV: 0x3008,
  MP3: 0x3009,
  AVI: 0x300a,
  MPEG: 0x300b,
  ASF: 0x300c,
  MOV: 0x300d,
  JPEG: 0x3801,
  EXIF: 0x3801,
  BMP: 0x3804,
  GIF: 0x3807,
  JFIF: 0x3808,
  PNG: 0x380b,
  TIFF: 0x380d,
  HEIF: 0x3812,
  DNG: 0x3811,
  WMA: 0xb901,
  OGG: 0xb902,
  AAC: 0xb903,
  FLAC: 0xb906,
  WMV: 0xb981,
  MP4: 0xb982,
  M4V: 0xb982,
  THREE_GP: 0xb984,
  MKV: 0x3000,
};

export const MTP_PROP = {
  STORAGE_ID: 0xdc01,
  OBJECT_FORMAT: 0xdc02,
  PROTECTION_STATUS: 0xdc03,
  OBJECT_SIZE: 0xdc04,
  OBJECT_FILE_NAME: 0xdc07,
  DATE_CREATED: 0xdc08,
  DATE_MODIFIED: 0xdc09,
  PARENT_OBJECT: 0xdc0b,
  PERSISTENT_UID: 0xdc41,
};

export const MTP_DATATYPE = {
  INT8: 0x0001,
  UINT8: 0x0002,
  INT16: 0x0003,
  UINT16: 0x0004,
  INT32: 0x0005,
  UINT32: 0x0006,
  INT64: 0x0007,
  UINT64: 0x0008,
  INT128: 0x0009,
  UINT128: 0x000a,
  STR: 0xffff,
};

export const ROOT_HANDLE = 0xffffffff;
const HEADER_SIZE = 12;
const MAX_UINT32 = 0xffffffff;
const UPLOAD_CHUNK_SIZE = 512 * 1024; // 512 KB
const DOWNLOAD_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB
const READ_TRANSFER_SIZE = 64 * 1024; // 64 KB per WebUSB transferIn
const HANDSHAKE_TIMEOUT_MS = 10000; // 10s per connect handshake step
const DISCONNECT_TIMEOUT_MS = 2000; // 2s max wait for CloseSession on disconnect

const IMAGE_EXTS = new Set([
  "jpg", "jpeg", "jpe", "png", "gif", "webp", "bmp", "heic", "heif", "avif",
  "tif", "tiff", "dng", "raw", "arw", "cr2", "nef", "svg",
]);
const VIDEO_EXTS = new Set([
  "mp4", "m4v", "mov", "avi", "mkv", "webm", "3gp", "3g2", "mts", "m2ts",
  "wmv", "mpg", "mpeg", "flv", "ts",
]);
const AUDIO_EXTS = new Set([
  "mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "wma",
]);

const EXT_TO_FORMAT = {
  jpg: MTP_FORMAT.JPEG,
  jpeg: MTP_FORMAT.JPEG,
  jpe: MTP_FORMAT.JPEG,
  png: MTP_FORMAT.PNG,
  gif: MTP_FORMAT.GIF,
  bmp: MTP_FORMAT.BMP,
  tif: MTP_FORMAT.TIFF,
  tiff: MTP_FORMAT.TIFF,
  heic: MTP_FORMAT.HEIF,
  heif: MTP_FORMAT.HEIF,
  dng: MTP_FORMAT.DNG,
  mp4: MTP_FORMAT.MP4,
  m4v: MTP_FORMAT.MP4,
  mov: MTP_FORMAT.MOV,
  avi: MTP_FORMAT.AVI,
  mpg: MTP_FORMAT.MPEG,
  mpeg: MTP_FORMAT.MPEG,
  asf: MTP_FORMAT.ASF,
  wmv: MTP_FORMAT.WMV,
  "3gp": MTP_FORMAT.THREE_GP,
  "3g2": MTP_FORMAT.THREE_GP,
  mp3: MTP_FORMAT.MP3,
  wav: MTP_FORMAT.WAV,
  wma: MTP_FORMAT.WMA,
  ogg: MTP_FORMAT.OGG,
  aac: MTP_FORMAT.AAC,
  flac: MTP_FORMAT.FLAC,
  txt: MTP_FORMAT.TEXT,
  html: MTP_FORMAT.HTML,
  htm: MTP_FORMAT.HTML,
};

const EXT_TO_MIME = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
  "3gp": "video/3gpp",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  flac: "audio/flac",
  ogg: "audio/ogg",
};

export function getExtension(filename) {
  const idx = filename.lastIndexOf(".");
  if (idx <= 0 || idx === filename.length - 1) return "";
  return filename.slice(idx + 1).toLowerCase();
}

export function classifyMedia(filename, formatCode) {
  if (formatCode === MTP_FORMAT.ASSOCIATION) return "folder";
  const ext = getExtension(filename);
  if (IMAGE_EXTS.has(ext)) return "image";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (
    formatCode === MTP_FORMAT.JPEG ||
    formatCode === MTP_FORMAT.PNG ||
    formatCode === MTP_FORMAT.GIF ||
    formatCode === MTP_FORMAT.BMP ||
    formatCode === MTP_FORMAT.TIFF ||
    formatCode === MTP_FORMAT.HEIF ||
    formatCode === MTP_FORMAT.DNG
  ) {
    return "image";
  }
  if (
    formatCode === MTP_FORMAT.MP4 ||
    formatCode === MTP_FORMAT.MOV ||
    formatCode === MTP_FORMAT.AVI ||
    formatCode === MTP_FORMAT.MPEG ||
    formatCode === MTP_FORMAT.WMV ||
    formatCode === MTP_FORMAT.THREE_GP ||
    formatCode === MTP_FORMAT.ASF
  ) {
    return "video";
  }
  return "other";
}

export function guessMimeType(filename) {
  return EXT_TO_MIME[getExtension(filename)] || "application/octet-stream";
}

export function guessFormatCode(filename) {
  return EXT_TO_FORMAT[getExtension(filename)] || MTP_FORMAT.UNDEFINED;
}

/**
 * Sanitize filenames for Android MTP / FAT-like constraints.
 */
export function sanitizeFilename(name) {
  let clean = name.replace(/[\\/:*?"<>|]/g, "_").trim();
  if (!clean || clean === "." || clean === "..") clean = "unnamed";
  // MTP string length is stored in uint8 (max 254 chars + NUL terminator)
  if (clean.length > 250) {
    const ext = getExtension(clean);
    if (ext && ext.length < 16) {
      const base = clean.slice(0, 250 - ext.length - 1);
      clean = `${base}.${ext}`;
    } else {
      clean = clean.slice(0, 250);
    }
  }
  return clean;
}

export function hasInvalidMtpChars(name) {
  return /[\\/:*?"<>|]/.test(name);
}

/**
 * Parse PTP DateTime string: YYYYMMDDTHHMMSS[.s][Z|+/-HHMM]
 */
export function parsePtpDate(str) {
  if (!str || str.length < 15) return null;
  const m = str.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const dt = new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s)
  );
  return Number.isNaN(dt.getTime()) ? null : dt.getTime();
}

export function formatPtpDate(timestampMs) {
  const dt = new Date(timestampMs || Date.now());
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}` +
    `T${pad(dt.getHours())}${pad(dt.getMinutes())}${pad(dt.getSeconds())}`
  );
}

/**
 * Helper class for reading Little-Endian PTP/MTP binary structures.
 */
class BinaryReader {
  constructor(uint8) {
    this.bytes = uint8;
    this.view = new DataView(uint8.buffer, uint8.byteOffset, uint8.byteLength);
    this.offset = 0;
  }

  get remaining() {
    return this.bytes.byteLength - this.offset;
  }

  readInt8() {
    const v = this.view.getInt8(this.offset);
    this.offset += 1;
    return v;
  }

  readUint8() {
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  readInt16() {
    const v = this.view.getInt16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readUint16() {
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readInt32() {
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readUint32() {
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readUint64() {
    const lo = this.view.getUint32(this.offset, true);
    const hi = this.view.getUint32(this.offset + 4, true);
    this.offset += 8;
    return hi * 4294967296 + lo;
  }

  readInt64() {
    const v = this.view.getBigInt64(this.offset, true);
    this.offset += 8;
    return Number(v);
  }

  readBytes(len) {
    const slice = this.bytes.slice(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  readUint16Array() {
    if (this.remaining < 4) return [];
    const count = this.readUint32();
    const arr = [];
    for (let i = 0; i < count && this.remaining >= 2; i++) {
      arr.push(this.readUint16());
    }
    return arr;
  }

  readUint32Array() {
    if (this.remaining < 4) return [];
    const count = this.readUint32();
    const arr = [];
    for (let i = 0; i < count && this.remaining >= 4; i++) {
      arr.push(this.readUint32());
    }
    return arr;
  }

  readString() {
    if (this.remaining < 1) return "";
    const numChars = this.readUint8();
    if (numChars === 0) return "";
    const byteLen = numChars * 2;
    if (this.remaining < byteLen) {
      this.offset = this.bytes.byteLength;
      return "";
    }
    let out = "";
    for (let i = 0; i < numChars; i++) {
      const code = this.view.getUint16(this.offset + i * 2, true);
      if (code === 0 && i === numChars - 1) break;
      out += String.fromCharCode(code);
    }
    this.offset += byteLen;
    return out;
  }
}

/**
 * Encode a JS string into PTP UTF-16LE string bytes (length byte + chars + NUL).
 */
export function encodePtpString(str) {
  if (!str) return new Uint8Array([0]);
  const truncated = str.length > 254 ? str.slice(0, 254) : str;
  const numChars = truncated.length + 1; // include NUL terminator
  const buf = new Uint8Array(1 + numChars * 2);
  const view = new DataView(buf.buffer);
  buf[0] = numChars;
  for (let i = 0; i < truncated.length; i++) {
    view.setUint16(1 + i * 2, truncated.charCodeAt(i), true);
  }
  view.setUint16(1 + truncated.length * 2, 0, true);
  return buf;
}

function concatUint8(arrays) {
  let total = 0;
  for (const a of arrays) total += a.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const a of arrays) {
    out.set(a, pos);
    pos += a.byteLength;
  }
  return out;
}

export class MtpError extends Error {
  constructor(message, code = null, details = null) {
    super(message);
    this.name = "MtpError";
    this.code = code;
    this.codeName = code != null ? MTP_RESP_NAMES[code] || `0x${code.toString(16).toUpperCase()}` : null;
    this.details = details;
  }
}

export class MtpClient {
  constructor({ onLog } = {}) {
    this.onLog = onLog || (() => {});
    this.device = null;
    this.interfaceNumber = null;
    this.epIn = null;
    this.epOut = null;
    this.epInt = null;
    this.epOutPacketSize = 512;
    this.epInPacketSize = 512;
    this.sessionId = 1;
    this.txId = 0;
    this.sessionOpen = false;
    this.deviceInfo = null;
    this.supportsGetPropList = true;
    this.supportsPartial64 = true;
    this.supportsPartial32 = true;
    this.supportsSetPropValue = true;
    this.sendZlp = true;
    this._queue = Promise.resolve();
    this._rxPending = [];
    this._connectAbort = null;
  }

  log(level, msg, data = null) {
    this.onLog({ time: new Date(), level, msg, data });
  }

  get isConnected() {
    return Boolean(this.device && this.device.opened && this.sessionOpen);
  }

  /**
   * Abort an in-progress connection handshake and close the USB device.
   */
  cancelConnect() {
    if (this._connectAbort && !this._connectAbort.signal.aborted) {
      const err = new MtpError("Connection cancelled.");
      err.cancelled = true;
      this._connectAbort.abort(err);
    }
  }

  /**
   * Serialize all MTP transactions so only one command runs at a time.
   */
  _enqueue(fn) {
    const run = () => fn();
    const p = this._queue.then(run, run);
    this._queue = p.catch(() => {});
    return p;
  }

  _nextTxId() {
    this.txId = (this.txId + 1) >>> 0;
    if (this.txId === 0) this.txId = 1;
    return this.txId;
  }

  /**
   * Request an Android MTP device via WebUSB picker.
   */
  static async requestDevice({ showAll = false } = {}) {
    if (!("usb" in navigator)) {
      throw new MtpError(
        "This browser does not support the WebUSB API. Please use Chrome (desktop or Android), Edge, or Opera on macOS, Linux, ChromeOS, or Android."
      );
    }
    const filters = showAll
      ? []
      : [
          { classCode: 0x06, subclassCode: 0x01, protocolCode: 0x01 },
          { classCode: 0x06 },
          { classCode: 0xff, subclassCode: 0xff, protocolCode: 0x00 },
        ];
    return navigator.usb.requestDevice({ filters });
  }

  static async getPairedDevices() {
    if (!("usb" in navigator)) return [];
    return navigator.usb.getDevices();
  }

  /**
   * Find the best matching MTP interface and bulk endpoints.
   */
  _findMtpInterface(device) {
    const candidates = [];
    for (const config of device.configurations) {
      for (const iface of config.interfaces) {
        for (const alt of iface.alternates) {
          const epIn = alt.endpoints.find(
            (e) => e.direction === "in" && e.type === "bulk"
          );
          const epOut = alt.endpoints.find(
            (e) => e.direction === "out" && e.type === "bulk"
          );
          const epInt = alt.endpoints.find(
            (e) => e.direction === "in" && e.type === "interrupt"
          );
          if (!epIn || !epOut) continue;

          let score = 0;
          if (
            alt.interfaceClass === 0x06 &&
            alt.interfaceSubclass === 0x01 &&
            alt.interfaceProtocol === 0x01
          ) {
            score = 100;
          } else if (alt.interfaceClass === 0x06) {
            score = 80;
          } else if (
            alt.interfaceClass === 0xff &&
            alt.interfaceSubclass === 0xff &&
            alt.interfaceProtocol === 0x00
          ) {
            score = 60;
          }
          if (
            alt.interfaceName &&
            /mtp|ptp/i.test(alt.interfaceName)
          ) {
            score += 30;
          }
          if (score > 0) {
            candidates.push({
              configValue: config.configurationValue,
              interfaceNumber: iface.interfaceNumber,
              alternateSetting: alt.alternateSetting,
              epIn,
              epOut,
              epInt,
              score,
              alt,
            });
          }
        }
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0] || null;
  }

  async _forceCloseDevice(dev) {
    if (!dev) return;
    this.sessionOpen = false;
    this._rxPending = [];
    this._queue = Promise.resolve();
    if (dev.opened) {
      await dev.close().catch(() => {});
    }
    if (this.device === dev) {
      this.device = null;
      this.interfaceNumber = null;
      this.deviceInfo = null;
    }
  }

  /**
   * Run an async USB/MTP handshake step with timeout and AbortSignal support.
   * On timeout or user cancel, closes the USB device so pending transfers
   * are aborted cleanly at the WebUSB layer (never leaving orphaned transferIn calls).
   */
  async _runWithGuard(stepLabel, timeoutMs, dev, signal, fn) {
    if (signal?.aborted) {
      const err =
        signal.reason instanceof MtpError
          ? signal.reason
          : new MtpError("Connection cancelled.");
      err.cancelled = true;
      err.step = stepLabel;
      await this._forceCloseDevice(dev);
      throw err;
    }

    let timer = null;
    let abortErr = null;
    let onAbort = null;

    const guardPromise = new Promise((_, reject) => {
      const trigger = (err) => {
        if (abortErr) return;
        abortErr = err;
        this.log(
          "warn",
          `${err.cancelled ? "Connection cancelled" : "Handshake timed out"} at "${stepLabel}"`
        );
        this._forceCloseDevice(dev).catch(() => {});
        reject(err);
      };

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          const secs = Math.max(1, Math.round(timeoutMs / 1000));
          const err = new MtpError(
            `Timed out waiting for Android response at "${stepLabel}" (${secs}s). Unlock your phone, switch USB mode to "No data transfer / Charging" and back to "File Transfer", then try again.`
          );
          err.timedOut = true;
          err.step = stepLabel;
          trigger(err);
        }, timeoutMs);
      }

      if (signal) {
        onAbort = () => {
          const err =
            signal.reason instanceof MtpError
              ? signal.reason
              : new MtpError("Connection cancelled.");
          err.cancelled = true;
          err.step = stepLabel;
          trigger(err);
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });

    const fnPromise = Promise.resolve().then(fn);
    // Absorb late rejection from dev.close() if guardPromise settles first
    fnPromise.catch(() => {});

    try {
      return await Promise.race([fnPromise, guardPromise]);
    } catch (err) {
      if (abortErr) throw abortErr;
      throw err;
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  async connect(device, { timeoutMs = HANDSHAKE_TIMEOUT_MS, signal = null, onStatus = null } = {}) {
    if (this.device) {
      await this.disconnect().catch(() => {});
    }
    this.device = device;
    this.interfaceNumber = null;
    this.txId = 0;
    this.sessionOpen = false;
    this.deviceInfo = null;
    this.supportsGetPropList = true;
    this.supportsPartial64 = true;
    this.supportsPartial32 = true;
    this.supportsSetPropValue = true;
    this._rxPending = [];
    this._queue = Promise.resolve();

    const ac = new AbortController();
    this._connectAbort = ac;
    const forwardAbort = () => {
      if (!ac.signal.aborted) {
        const err =
          signal.reason instanceof MtpError
            ? signal.reason
            : new MtpError("Connection cancelled.");
        err.cancelled = true;
        ac.abort(err);
      }
    };
    if (signal) {
      if (signal.aborted) forwardAbort();
      else signal.addEventListener("abort", forwardAbort, { once: true });
    }

    const notify = (text) => {
      if (onStatus) onStatus(text);
    };
    const guarded = (step, fn) =>
      this._runWithGuard(step, timeoutMs, device, ac.signal, fn);

    try {
      this.log(
        "info",
        `Opening USB device: ${device.manufacturerName || ""} ${device.productName || "Android Device"} (VID: 0x${device.vendorId.toString(16).padStart(4, "0")}, PID: 0x${device.productId.toString(16).padStart(4, "0")})`
      );

      notify("Opening USB device...");
      if (!device.opened) {
        await guarded("USB device open", () => device.open());
      }

      const match = this._findMtpInterface(device);
      if (!match) {
        await this._forceCloseDevice(device);
        throw new MtpError(
          "No MTP/PTP interface found. On Android, tap the USB notification and select File Transfer (MTP)."
        );
      }

      if (
        !device.configuration ||
        device.configuration.configurationValue !== match.configValue
      ) {
        this.log("info", `Selecting USB configuration #${match.configValue}...`);
        await guarded("selectConfiguration", () =>
          device.selectConfiguration(match.configValue)
        );
      } else {
        this.log("info", `USB configuration #${match.configValue} already active`);
      }

      notify("Claiming USB interface...");
      try {
        await guarded("claimInterface", () =>
          device.claimInterface(match.interfaceNumber)
        );
      } catch (err) {
        if (err instanceof MtpError) throw err;
        await this._forceCloseDevice(device);
        throw new MtpError(
          "Unable to claim the USB interface. Quit Preview, Photos, Image Capture, OpenMTP, Android File Transfer, or adb and try again.",
          null,
          err?.message
        );
      }

      if (match.alternateSetting !== 0) {
        await guarded("selectAlternateInterface", () =>
          device.selectAlternateInterface(
            match.interfaceNumber,
            match.alternateSetting
          )
        );
      }

      this.interfaceNumber = match.interfaceNumber;
      this.epIn = match.epIn.endpointNumber;
      this.epOut = match.epOut.endpointNumber;
      this.epInt = match.epInt ? match.epInt.endpointNumber : null;
      this.epInPacketSize = match.epIn.packetSize || 512;
      this.epOutPacketSize = match.epOut.packetSize || 512;

      this.log(
        "info",
        `Claimed interface #${this.interfaceNumber} (class=0x${match.alt.interfaceClass.toString(16)}, IN=${this.epIn}/${this.epInPacketSize}B, OUT=${this.epOut}/${this.epOutPacketSize}B)`
      );

      // NOTE: Do NOT call clearHalt() unconditionally on connect.
      // Sending CLEAR_FEATURE(ENDPOINT_HALT) to non-halted bulk endpoints on
      // newer Android devices (e.g. Pixel with dwc3/f_ffs) freezes the MTP
      // responder or desyncs USB DATA0/DATA1 toggles. clearHalt() is invoked
      // only reactively when a transfer actually returns status === "stall".

      // 1. Open MTP session first (with txId=0) before querying DeviceInfo
      notify("Opening MTP session...");
      await this._openSessionInternal({ timeoutMs, signal: ac.signal });

      // 2. Fetch DeviceInfo inside the open session
      notify("Reading device info...");
      this.log("info", "Fetching DeviceInfo...");
      try {
        this.deviceInfo = await guarded("GetDeviceInfo", () =>
          this.getDeviceInfo()
        );
        const ops = new Set(this.deviceInfo.operationsSupported);
        this.supportsGetPropList = ops.has(MTP_OP.GET_OBJECT_PROP_LIST);
        this.supportsPartial64 = ops.has(MTP_OP.GET_PARTIAL_OBJECT_64);
        this.supportsPartial32 = ops.has(MTP_OP.GET_PARTIAL_OBJECT);
        this.supportsSetPropValue = ops.has(MTP_OP.SET_OBJECT_PROP_VALUE);
        this.log(
          "info",
          `Device info loaded: ${this.deviceInfo.manufacturer} ${this.deviceInfo.model} (PropList=${this.supportsGetPropList}, Partial64=${this.supportsPartial64}, Rename=${this.supportsSetPropValue})`
        );
      } catch (err) {
        if (err?.cancelled || err?.timedOut) throw err;
        this.log(
          "warn",
          `GetDeviceInfo failed (continuing with defaults): ${err.message}`
        );
      }

      return this.deviceInfo;
    } catch (err) {
      await this._forceCloseDevice(device);
      throw err;
    } finally {
      if (signal) signal.removeEventListener("abort", forwardAbort);
      if (this._connectAbort === ac) this._connectAbort = null;
    }
  }

  async _openSessionInternal({ timeoutMs = 0, signal = null } = {}) {
    const dev = this.device;
    const guarded = (step, fn) =>
      timeoutMs > 0 || signal
        ? this._runWithGuard(step, timeoutMs, dev, signal, fn)
        : fn();

    const resp = await this._enqueue(async () => {
      const txId = 0;
      this.log("info", `Sending OpenSession (session=${this.sessionId})...`);
      await guarded("OpenSession (send)", () =>
        this._sendCommand(MTP_OP.OPEN_SESSION, txId, [this.sessionId])
      );
      this.log("info", "OpenSession sent; waiting for Android response...");
      return guarded("OpenSession (wait for response)", () =>
        this._readResponseOnly(txId)
      );
    });

    const respName = MTP_RESP_NAMES[resp.code] || `0x${resp.code.toString(16)}`;
    this.log("info", `OpenSession response: ${respName}`);

    if (
      resp.code !== MTP_RESP.OK &&
      resp.code !== MTP_RESP.SESSION_ALREADY_OPEN
    ) {
      throw new MtpError(`Failed to open session (${respName})`, resp.code);
    }

    if (resp.code === MTP_RESP.SESSION_ALREADY_OPEN) {
      this.log("warn", "Existing MTP session detected; closing and reopening...");
      const reopenResp = await this._enqueue(async () => {
        const txId = this._nextTxId();
        await guarded("CloseSession (send)", () =>
          this._sendCommand(MTP_OP.CLOSE_SESSION, txId, [])
        );
        try {
          await guarded("CloseSession (wait for response)", () =>
            this._readResponseOnly(txId)
          );
        } catch (err) {
          if (err?.cancelled || err?.timedOut) throw err;
        }
        const tx2 = 0;
        await guarded("OpenSession reopen (send)", () =>
          this._sendCommand(MTP_OP.OPEN_SESSION, tx2, [this.sessionId])
        );
        return guarded("OpenSession reopen (wait for response)", () =>
          this._readResponseOnly(tx2)
        );
      });
      if (
        reopenResp.code !== MTP_RESP.OK &&
        reopenResp.code !== MTP_RESP.SESSION_ALREADY_OPEN
      ) {
        const reopenName =
          MTP_RESP_NAMES[reopenResp.code] || `0x${reopenResp.code.toString(16)}`;
        throw new MtpError(
          `Failed to reopen session (${reopenName})`,
          reopenResp.code
        );
      }
    }
    this.txId = 0;
    this.sessionOpen = true;
    this.log("ok", "MTP session opened");
  }

  async disconnect() {
    this.cancelConnect();
    if (!this.device) return;
    const dev = this.device;
    const iface = this.interfaceNumber;
    try {
      if (dev.opened && this.sessionOpen) {
        await this._runWithGuard(
          "CloseSession",
          DISCONNECT_TIMEOUT_MS,
          dev,
          null,
          () =>
            this._enqueue(async () => {
              const txId = this._nextTxId();
              await this._sendCommand(MTP_OP.CLOSE_SESSION, txId, []);
              await this._readResponseOnly(txId).catch(() => {});
            })
        ).catch(() => {});
      }
    } finally {
      this.sessionOpen = false;
      this._rxPending = [];
      this._queue = Promise.resolve();
      if (dev.opened) {
        if (iface != null) {
          await dev.releaseInterface(iface).catch(() => {});
        }
        await dev.close().catch(() => {});
      }
      if (this.device === dev) {
        this.device = null;
        this.interfaceNumber = null;
        this.deviceInfo = null;
      }
      this.log("info", "Device disconnected");
    }
  }

  async _transferOutChecked(bytes, label) {
    const res = await this.device.transferOut(this.epOut, bytes);
    if (res.status === "stall") {
      await this.device.clearHalt("out", this.epOut).catch(() => {});
      throw new MtpError(`USB OUT endpoint stalled (${label})`);
    }
    if (res.status !== "ok") {
      throw new MtpError(`USB send error (${label}): ${res.status}`);
    }
    return res;
  }

  async _sendCommand(opcode, txId, params = []) {
    const len = HEADER_SIZE + params.length * 4;
    const buf = new ArrayBuffer(len);
    const view = new DataView(buf);
    view.setUint32(0, len, true);
    view.setUint16(4, PTP_TYPE.COMMAND, true);
    view.setUint16(6, opcode, true);
    view.setUint32(8, txId, true);
    for (let i = 0; i < params.length; i++) {
      view.setUint32(HEADER_SIZE + i * 4, params[i] >>> 0, true);
    }
    await this._transferOutChecked(
      new Uint8Array(buf),
      `command 0x${opcode.toString(16)}`
    );
  }

  async _sendDataBuffer(opcode, txId, payload) {
    const payloadLen = payload ? payload.byteLength : 0;
    const totalLen = HEADER_SIZE + payloadLen;
    const header = new Uint8Array(HEADER_SIZE);
    const view = new DataView(header.buffer);
    view.setUint32(0, totalLen, true);
    view.setUint16(4, PTP_TYPE.DATA, true);
    view.setUint16(6, opcode, true);
    view.setUint32(8, txId, true);

    const packet = payload ? concatUint8([header, payload]) : header;
    await this._transferOutChecked(packet, `data 0x${opcode.toString(16)}`);
    if (this.sendZlp && totalLen % this.epOutPacketSize === 0) {
      await this._transferOutChecked(new Uint8Array(0), `ZLP 0x${opcode.toString(16)}`);
    }
  }

  async _readContainerChunk() {
    if (this._rxPending.length > 0) {
      return this._rxPending.shift();
    }
    const res = await this.device.transferIn(this.epIn, READ_TRANSFER_SIZE);
    if (res.status === "stall") {
      await this.device.clearHalt("in", this.epIn).catch(() => {});
      throw new MtpError("USB IN endpoint stalled");
    }
    if (res.status !== "ok") {
      throw new MtpError(`USB receive error: ${res.status}`);
    }
    return new Uint8Array(
      res.data.buffer,
      res.data.byteOffset,
      res.data.byteLength
    );
  }

  async _readNonEmptyContainerChunk() {
    while (true) {
      const chunk = await this._readContainerChunk();
      if (chunk.byteLength === 0) continue; // ignore stray ZLP
      return chunk;
    }
  }

  _parseHeader(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      length: view.getUint32(0, true),
      type: view.getUint16(4, true),
      code: view.getUint16(6, true),
      txId: view.getUint32(8, true),
    };
  }

  _parseResponse(bytes) {
    const header = this._parseHeader(bytes);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const params = [];
    for (let off = HEADER_SIZE; off + 4 <= bytes.byteLength; off += 4) {
      params.push(view.getUint32(off, true));
    }
    return { ...header, params };
  }

  async _readResponseOnly(expectedTxId) {
    while (true) {
      const chunk = await this._readNonEmptyContainerChunk();
      if (chunk.byteLength < HEADER_SIZE) {
        throw new MtpError(`Invalid container header length: ${chunk.byteLength}B`);
      }
      const header = this._parseHeader(chunk);
      if (header.type === PTP_TYPE.RESPONSE) {
        if (header.length >= HEADER_SIZE && chunk.byteLength > header.length) {
          this._rxPending.unshift(chunk.subarray(header.length));
          return this._parseResponse(chunk.subarray(0, header.length));
        }
        return this._parseResponse(chunk);
      }
      if (header.type === PTP_TYPE.EVENT) {
        if (header.length >= HEADER_SIZE && chunk.byteLength > header.length) {
          this._rxPending.unshift(chunk.subarray(header.length));
        }
        this.log("info", `MTP Event 0x${header.code.toString(16)}`);
        continue;
      }
      // Unexpected data block — drain it cleanly
      if (header.type === PTP_TYPE.DATA) {
        if (header.length === MAX_UINT32) {
          let ended = chunk.byteLength < READ_TRANSFER_SIZE;
          while (!ended) {
            const next = await this._readContainerChunk();
            if (next.byteLength === 0 || next.byteLength < READ_TRANSFER_SIZE) {
              ended = true;
            }
          }
        } else if (chunk.byteLength > header.length) {
          this._rxPending.unshift(chunk.subarray(header.length));
        } else {
          let received = chunk.byteLength;
          while (received < header.length) {
            const next = await this._readContainerChunk();
            if (next.byteLength === 0) break;
            const remaining = header.length - received;
            if (next.byteLength > remaining) {
              this._rxPending.unshift(next.subarray(remaining));
              break;
            }
            received += next.byteLength;
          }
        }
        continue;
      }
      throw new MtpError(
        `Unexpected container type: ${header.type} (tx=${expectedTxId})`
      );
    }
  }

  /**
   * Perform a standard Command -> [Data IN] -> Response transaction.
   */
  async _transactionIn(opcode, params = [], { txIdOverride = null } = {}) {
    return this._enqueue(async () => {
      const txId = txIdOverride != null ? txIdOverride : this._nextTxId();
      await this._sendCommand(opcode, txId, params);

      const first = await this._readNonEmptyContainerChunk();
      if (first.byteLength < HEADER_SIZE) {
        throw new MtpError(`Invalid container header length: ${first.byteLength}B`);
      }
      const header = this._parseHeader(first);

      if (header.type === PTP_TYPE.RESPONSE) {
        if (header.length >= HEADER_SIZE && first.byteLength > header.length) {
          this._rxPending.unshift(first.subarray(header.length));
          return { data: null, response: this._parseResponse(first.subarray(0, header.length)) };
        }
        return { data: null, response: this._parseResponse(first) };
      }
      if (header.type !== PTP_TYPE.DATA) {
        throw new MtpError(`Unexpected container type: ${header.type}`);
      }

      const chunks = [];
      const declaredLen = header.length;
      let totalReceived = 0;

      if (declaredLen !== MAX_UINT32) {
        if (first.byteLength > declaredLen) {
          if (declaredLen > HEADER_SIZE) {
            chunks.push(first.subarray(HEADER_SIZE, declaredLen));
          }
          this._rxPending.unshift(first.subarray(declaredLen));
          totalReceived = declaredLen;
        } else {
          if (first.byteLength > HEADER_SIZE) {
            chunks.push(first.subarray(HEADER_SIZE));
          }
          totalReceived = first.byteLength;
          while (totalReceived < declaredLen) {
            const c = await this._readContainerChunk();
            if (c.byteLength === 0) break;
            const remaining = declaredLen - totalReceived;
            if (c.byteLength > remaining) {
              chunks.push(c.subarray(0, remaining));
              this._rxPending.unshift(c.subarray(remaining));
              totalReceived = declaredLen;
              break;
            }
            chunks.push(c);
            totalReceived += c.byteLength;
          }
        }
      } else {
        if (first.byteLength > HEADER_SIZE) {
          chunks.push(first.subarray(HEADER_SIZE));
        }
        totalReceived = first.byteLength;
        if (first.byteLength === READ_TRANSFER_SIZE) {
          while (true) {
            const c = await this._readContainerChunk();
            if (c.byteLength === 0) break;
            chunks.push(c);
            totalReceived += c.byteLength;
            if (c.byteLength < READ_TRANSFER_SIZE) break;
          }
        }
      }

      const data =
        chunks.length === 0
          ? new Uint8Array(0)
          : chunks.length === 1
          ? chunks[0]
          : concatUint8(chunks);
      const response = await this._readResponseOnly(txId);
      return { data, response };
    });
  }

  /**
   * Perform a streaming Command -> Data IN -> Response transaction,
   * calling onChunk(Uint8Array) for every payload slice so large files
   * never reside completely in memory.
   */
  async _transactionInStream(opcode, params, onChunk) {
    return this._enqueue(async () => {
      const txId = this._nextTxId();
      await this._sendCommand(opcode, txId, params);

      const first = await this._readNonEmptyContainerChunk();
      if (first.byteLength < HEADER_SIZE) {
        throw new MtpError(`Invalid response header length: ${first.byteLength}`);
      }
      const header = this._parseHeader(first);
      if (header.type === PTP_TYPE.RESPONSE) {
        if (header.length >= HEADER_SIZE && first.byteLength > header.length) {
          this._rxPending.unshift(first.subarray(header.length));
          return { payloadLength: 0, response: this._parseResponse(first.subarray(0, header.length)) };
        }
        return { payloadLength: 0, response: this._parseResponse(first) };
      }
      if (header.type !== PTP_TYPE.DATA) {
        throw new MtpError(`Unexpected container type: ${header.type}`);
      }

      const declaredLen = header.length;
      let totalReceived = 0;
      let payloadReceived = 0;

      if (declaredLen !== MAX_UINT32) {
        if (first.byteLength > declaredLen) {
          if (declaredLen > HEADER_SIZE) {
            const slice = first.subarray(HEADER_SIZE, declaredLen);
            await onChunk(slice);
            payloadReceived += slice.byteLength;
          }
          this._rxPending.unshift(first.subarray(declaredLen));
          totalReceived = declaredLen;
        } else {
          if (first.byteLength > HEADER_SIZE) {
            const slice = first.subarray(HEADER_SIZE);
            await onChunk(slice);
            payloadReceived += slice.byteLength;
          }
          totalReceived = first.byteLength;
          while (totalReceived < declaredLen) {
            const c = await this._readContainerChunk();
            if (c.byteLength === 0) break;
            const remaining = declaredLen - totalReceived;
            if (c.byteLength > remaining) {
              const slice = c.subarray(0, remaining);
              await onChunk(slice);
              payloadReceived += slice.byteLength;
              this._rxPending.unshift(c.subarray(remaining));
              totalReceived = declaredLen;
              break;
            }
            await onChunk(c);
            totalReceived += c.byteLength;
            payloadReceived += c.byteLength;
          }
        }
      } else {
        if (first.byteLength > HEADER_SIZE) {
          const slice = first.subarray(HEADER_SIZE);
          await onChunk(slice);
          payloadReceived += slice.byteLength;
        }
        totalReceived = first.byteLength;
        if (first.byteLength === READ_TRANSFER_SIZE) {
          while (true) {
            const c = await this._readContainerChunk();
            if (c.byteLength === 0) break;
            await onChunk(c);
            totalReceived += c.byteLength;
            payloadReceived += c.byteLength;
            if (c.byteLength < READ_TRANSFER_SIZE) break;
          }
        }
      }

      const response = await this._readResponseOnly(txId);
      return { payloadLength: payloadReceived, response };
    });
  }

  /**
   * Perform a Command -> Data OUT -> Response transaction.
   */
  async _transactionOut(opcode, params, payload) {
    return this._enqueue(async () => {
      const txId = this._nextTxId();
      await this._sendCommand(opcode, txId, params);
      await this._sendDataBuffer(opcode, txId, payload);
      const response = await this._readResponseOnly(txId);
      return { response };
    });
  }

  _assertOk(response, opName) {
    if (!response || response.code !== MTP_RESP.OK) {
      const code = response?.code;
      const codeName = code != null ? MTP_RESP_NAMES[code] || `0x${code.toString(16)}` : "UNKNOWN";
      throw new MtpError(`${opName} failed (${codeName})`, code);
    }
  }

  async getDeviceInfo({ preSession = false } = {}) {
    const { data, response } = await this._transactionIn(
      MTP_OP.GET_DEVICE_INFO,
      [],
      { txIdOverride: preSession ? 0 : null }
    );
    this._assertOk(response, "GetDeviceInfo");
    const r = new BinaryReader(data);
    return {
      standardVersion: r.readUint16(),
      vendorExtensionId: r.readUint32(),
      vendorExtensionVersion: r.readUint16(),
      vendorExtensionDesc: r.readString(),
      functionalMode: r.readUint16(),
      operationsSupported: r.readUint16Array(),
      eventsSupported: r.readUint16Array(),
      devicePropertiesSupported: r.readUint16Array(),
      captureFormats: r.readUint16Array(),
      imageFormats: r.readUint16Array(),
      manufacturer: r.readString(),
      model: r.readString(),
      deviceVersion: r.readString(),
      serialNumber: r.readString(),
    };
  }

  async getStorageIDs() {
    const { data, response } = await this._transactionIn(MTP_OP.GET_STORAGE_IDS);
    this._assertOk(response, "GetStorageIDs");
    if (!data || data.byteLength < 4) return [];
    const r = new BinaryReader(data);
    return r.readUint32Array();
  }

  async getStorageInfo(storageId) {
    const { data, response } = await this._transactionIn(
      MTP_OP.GET_STORAGE_INFO,
      [storageId]
    );
    this._assertOk(response, "GetStorageInfo");
    const r = new BinaryReader(data);
    const storageType = r.readUint16();
    const filesystemType = r.readUint16();
    const accessCapability = r.readUint16();
    const maxCapacity = r.readUint64();
    const freeSpaceInBytes = r.readUint64();
    const freeSpaceInObjects = r.readUint32();
    const storageDescription = r.readString();
    const volumeIdentifier = r.readString();
    return {
      storageId,
      storageType,
      filesystemType,
      accessCapability,
      maxCapacity,
      freeSpaceInBytes,
      freeSpaceInObjects,
      storageDescription: storageDescription || `Storage 0x${storageId.toString(16)}`,
      volumeIdentifier,
    };
  }

  async listStorages({ timeoutMs = 0, signal = null } = {}) {
    const dev = this.device;
    const guarded = (step, fn) =>
      timeoutMs > 0 || signal
        ? this._runWithGuard(step, timeoutMs, dev, signal, fn)
        : fn();

    this.log("info", "Fetching StorageIDs...");
    const ids = await guarded("GetStorageIDs", () => this.getStorageIDs());
    this.log("info", `Found ${ids.length} storage ID(s)`);
    const list = [];
    for (const id of ids) {
      try {
        list.push(
          await guarded(`GetStorageInfo(0x${id.toString(16)})`, () =>
            this.getStorageInfo(id)
          )
        );
      } catch (err) {
        if (err?.cancelled || err?.timedOut) throw err;
        this.log("warn", `Failed to get StorageInfo (0x${id.toString(16)}): ${err.message}`);
      }
    }
    return list;
  }

  async getObjectHandles(storageId, parentHandle = ROOT_HANDLE) {
    const { data, response } = await this._transactionIn(
      MTP_OP.GET_OBJECT_HANDLES,
      [storageId, 0x00000000, parentHandle]
    );
    this._assertOk(response, "GetObjectHandles");
    if (!data || data.byteLength < 4) return [];
    const r = new BinaryReader(data);
    return r.readUint32Array();
  }

  async getObjectInfo(handle) {
    const { data, response } = await this._transactionIn(
      MTP_OP.GET_OBJECT_INFO,
      [handle]
    );
    this._assertOk(response, "GetObjectInfo");
    const r = new BinaryReader(data);
    const storageId = r.readUint32();
    const format = r.readUint16();
    const protectionStatus = r.readUint16();
    const compressedSize = r.readUint32();
    const thumbFormat = r.readUint16();
    const thumbSize = r.readUint32();
    const thumbWidth = r.readUint32();
    const thumbHeight = r.readUint32();
    const imageWidth = r.readUint32();
    const imageHeight = r.readUint32();
    const imageBitDepth = r.readUint32();
    const parentHandle = r.readUint32();
    const associationType = r.readUint16();
    const associationDesc = r.readUint32();
    const sequenceNumber = r.readUint32();
    const name = r.readString();
    const captureDate = r.readString();
    const modDate = r.readString();
    r.readString(); // keywords

    const isFolder = format === MTP_FORMAT.ASSOCIATION;
    return {
      handle,
      storageId,
      format,
      protectionStatus,
      size: compressedSize,
      thumbSize,
      width: imageWidth,
      height: imageHeight,
      thumbWidth,
      thumbHeight,
      parentHandle,
      associationType,
      name: name || `object_${handle}`,
      modifiedAt: parsePtpDate(modDate) || parsePtpDate(captureDate) || null,
      isFolder,
      kind: classifyMedia(name || "", format),
    };
  }

  _readPropValue(r, datatype) {
    switch (datatype) {
      case MTP_DATATYPE.INT8:
        return r.readInt8();
      case MTP_DATATYPE.UINT8:
        return r.readUint8();
      case MTP_DATATYPE.INT16:
        return r.readInt16();
      case MTP_DATATYPE.UINT16:
        return r.readUint16();
      case MTP_DATATYPE.INT32:
        return r.readInt32();
      case MTP_DATATYPE.UINT32:
        return r.readUint32();
      case MTP_DATATYPE.INT64:
        return r.readInt64();
      case MTP_DATATYPE.UINT64:
        return r.readUint64();
      case MTP_DATATYPE.INT128:
      case MTP_DATATYPE.UINT128:
        return r.readBytes(16);
      case MTP_DATATYPE.STR:
        return r.readString();
      default:
        // Array types (0x4001..0x400A)
        if ((datatype & 0xf000) === 0x4000) {
          const count = r.readUint32();
          const elemType = datatype & 0x0fff;
          const elemSizes = { 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4, 7: 8, 8: 8, 9: 16, 10: 16 };
          const sz = elemSizes[elemType];
          if (sz) r.offset += count * sz;
          return null;
        }
        return null;
    }
  }

  async _listViaPropList(storageId, parentHandle) {
    // Request core properties in batch. Using depth=1 returns direct children.
    // Some Android phones expect 0x00000000 vs 0xFFFFFFFF for root in PropList,
    // so we handle parent filtering carefully.
    const props = [
      MTP_PROP.STORAGE_ID,
      MTP_PROP.OBJECT_FORMAT,
      MTP_PROP.OBJECT_SIZE,
      MTP_PROP.OBJECT_FILE_NAME,
      MTP_PROP.DATE_MODIFIED,
      MTP_PROP.PARENT_OBJECT,
    ];
    const items = new Map();

    const queryHandle = parentHandle;
    for (const propCode of props) {
      const { data, response } = await this._transactionIn(
        MTP_OP.GET_OBJECT_PROP_LIST,
        [queryHandle, 0x00000000, propCode, 0x00000000, 1]
      );
      if (response.code !== MTP_RESP.OK || !data || data.byteLength < 4) {
        if (propCode === MTP_PROP.DATE_MODIFIED) continue;
        throw new MtpError(`GetObjectPropList unsupported (${MTP_RESP_NAMES[response.code] || response.code})`, response.code);
      }
      const r = new BinaryReader(data);
      const count = r.readUint32();
      for (let i = 0; i < count && r.remaining >= 8; i++) {
        const handle = r.readUint32();
        const pCode = r.readUint16();
        const dType = r.readUint16();
        const val = this._readPropValue(r, dType);
        if (handle === parentHandle) continue;

        if (!items.has(handle)) {
          items.set(handle, {
            handle,
            storageId,
            format: MTP_FORMAT.UNDEFINED,
            size: 0,
            name: "",
            modifiedAt: null,
            parentHandle: parentHandle === ROOT_HANDLE ? 0 : parentHandle,
            isFolder: false,
            kind: "other",
            thumbSize: 1, // try lazy thumb fetch for images/videos
          });
        }
        const entry = items.get(handle);
        if (pCode === MTP_PROP.STORAGE_ID) entry.storageId = val;
        else if (pCode === MTP_PROP.OBJECT_FORMAT) entry.format = val;
        else if (pCode === MTP_PROP.OBJECT_SIZE) entry.size = val;
        else if (pCode === MTP_PROP.OBJECT_FILE_NAME) entry.name = val;
        else if (pCode === MTP_PROP.DATE_MODIFIED) entry.modifiedAt = parsePtpDate(val);
        else if (pCode === MTP_PROP.PARENT_OBJECT) entry.parentHandle = val;
      }
    }

    const result = [];
    for (const entry of items.values()) {
      // Filter to active storage and direct parent
      if (entry.storageId && entry.storageId !== storageId) continue;
      if (parentHandle === ROOT_HANDLE) {
        if (entry.parentHandle !== 0 && entry.parentHandle !== ROOT_HANDLE) continue;
      } else {
        if (entry.parentHandle !== parentHandle) continue;
      }
      if (!entry.name) continue;
      entry.isFolder = entry.format === MTP_FORMAT.ASSOCIATION;
      entry.kind = classifyMedia(entry.name, entry.format);
      result.push(entry);
    }
    return result;
  }

  /**
   * List direct children of a folder. Uses GetObjectPropList when available
   * (orders of magnitude faster on folders with hundreds of photos) and falls
   * back cleanly to GetObjectHandles + GetObjectInfo.
   */
  async listFolder(storageId, parentHandle = ROOT_HANDLE, { onProgress } = {}) {
    if (this.supportsGetPropList && parentHandle !== ROOT_HANDLE) {
      try {
        const fast = await this._listViaPropList(storageId, parentHandle);
        if (fast.length > 0) {
          return this._sortEntries(fast);
        }
      } catch (err) {
        this.log("warn", `GetObjectPropList fallback: ${err.message}`);
      }
    }

    const handles = await this.getObjectHandles(storageId, parentHandle);
    const items = [];
    for (let i = 0; i < handles.length; i++) {
      const h = handles[i];
      try {
        const info = await this.getObjectInfo(h);
        // For >4GB files (compressedSize === 0xFFFFFFFF), try reading 64-bit ObjectSize
        if (info.size === MAX_UINT32 && !info.isFolder) {
          const size64 = await this._tryGetObjectSize64(h);
          if (size64 != null) info.size = size64;
        }
        items.push(info);
      } catch (err) {
        this.log("warn", `Skipping ObjectInfo(0x${h.toString(16)}): ${err.message}`);
      }
      if (onProgress && (i % 5 === 0 || i === handles.length - 1)) {
        onProgress(i + 1, handles.length);
      }
    }
    return this._sortEntries(items);
  }

  async _tryGetObjectSize64(handle) {
    try {
      const { data, response } = await this._transactionIn(
        MTP_OP.GET_OBJECT_PROP_VALUE,
        [handle, MTP_PROP.OBJECT_SIZE]
      );
      if (response.code === MTP_RESP.OK && data && data.byteLength >= 8) {
        const r = new BinaryReader(data);
        return r.readUint64();
      }
    } catch {
      // ignore
    }
    return null;
  }

  _sortEntries(items) {
    return items.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
  }

  /**
   * Fetch JPEG/image thumbnail for an object (returns Uint8Array or null).
   */
  async getThumb(handle) {
    try {
      const { data, response } = await this._transactionIn(MTP_OP.GET_THUMB, [handle]);
      if (response.code === MTP_RESP.OK && data && data.byteLength > 0) {
        return data;
      }
    } catch {
      // thumbnails are optional
    }
    return null;
  }

  /**
   * Stream download an object via GetPartialObject64 / GetPartialObject / GetObject.
   * Calls onChunk(Uint8Array) and onProgress(bytesReceived, totalBytes).
   */
  async downloadObjectStream(item, onChunk, { onProgress, shouldAbort } = {}) {
    const total = item.size;
    let received = 0;

    // Strategy 1: Partial reads for large files (or whenever supported)
    if (total > 0 && (this.supportsPartial64 || (this.supportsPartial32 && total < MAX_UINT32))) {
      try {
        while (received < total) {
          if (shouldAbort && shouldAbort()) {
            throw new MtpError("Transfer cancelled", null, "ABORTED");
          }
          const reqLen = Math.min(DOWNLOAD_CHUNK_SIZE, total - received);
          let res;
          if (this.supportsPartial64) {
            const offsetLo = received >>> 0;
            const offsetHi = Math.floor(received / 4294967296) >>> 0;
            res = await this._transactionInStream(
              MTP_OP.GET_PARTIAL_OBJECT_64,
              [item.handle, offsetLo, offsetHi, reqLen],
              async (chunk) => {
                await onChunk(chunk);
              }
            );
          } else {
            res = await this._transactionInStream(
              MTP_OP.GET_PARTIAL_OBJECT,
              [item.handle, received >>> 0, reqLen],
              async (chunk) => {
                await onChunk(chunk);
              }
            );
          }
          if (res.response.code !== MTP_RESP.OK) {
            if (
              received === 0 &&
              (res.response.code === MTP_RESP.OPERATION_NOT_SUPPORTED ||
                res.response.code === MTP_RESP.PARAMETER_NOT_SUPPORTED)
            ) {
              this.log("warn", "GetPartialObject unsupported, falling back to GetObject");
              this.supportsPartial64 = false;
              this.supportsPartial32 = false;
              break;
            }
            throw new MtpError(
              `Failed to read file (${MTP_RESP_NAMES[res.response.code] || res.response.code})`,
              res.response.code
            );
          }
          if (res.payloadLength === 0) break;
          received += res.payloadLength;
          if (onProgress) onProgress(received, total);
        }
        if (received > 0 || total === 0) {
          return received;
        }
      } catch (err) {
        if (err?.details === "ABORTED" || received > 0) throw err;
        this.log("warn", `Partial read failed, falling back to GetObject: ${err.message}`);
      }
    }

    // Strategy 2: Full GetObject streaming
    received = 0;
    const res = await this._transactionInStream(
      MTP_OP.GET_OBJECT,
      [item.handle],
      async (chunk) => {
        await onChunk(chunk);
        received += chunk.byteLength;
        if (onProgress) onProgress(received, total || received);
      }
    );
    this._assertOk(res.response, "GetObject");
    return received;
  }

  /**
   * Build the 52-byte + strings ObjectInfo dataset for SendObjectInfo.
   */
  _buildObjectInfo({ storageId, parentHandle, format, size, name, modifiedAt }) {
    const fixed = new Uint8Array(52);
    const v = new DataView(fixed.buffer);
    v.setUint32(0, storageId, true);
    v.setUint16(4, format, true);
    v.setUint16(6, 0, true); // ProtectionStatus: none
    // MTP caps ObjectCompressedSize at 0xFFFFFFFF for files >= 4 GiB
    v.setUint32(8, size >= MAX_UINT32 ? MAX_UINT32 : size >>> 0, true);
    // Thumb fields (12..25) = 0
    // Image fields (26..37) = 0
    v.setUint32(38, parentHandle >>> 0, true);
    v.setUint16(42, format === MTP_FORMAT.ASSOCIATION ? 0x0001 : 0x0000, true);
    v.setUint32(44, 0, true); // AssociationDesc
    v.setUint32(48, 0, true); // SequenceNumber

    const nameBytes = encodePtpString(name);
    const dateStr = formatPtpDate(modifiedAt);
    const dateBytes = encodePtpString(dateStr);
    const keywordsBytes = new Uint8Array([0]);

    return concatUint8([fixed, nameBytes, dateBytes, dateBytes, keywordsBytes]);
  }

  /**
   * Create a folder inside parentHandle (returns new object handle).
   */
  async createFolder(storageId, parentHandle, folderName) {
    const safeName = sanitizeFilename(folderName);
    const infoBytes = this._buildObjectInfo({
      storageId,
      parentHandle,
      format: MTP_FORMAT.ASSOCIATION,
      size: 0,
      name: safeName,
      modifiedAt: Date.now(),
    });
    const { response } = await this._transactionOut(
      MTP_OP.SEND_OBJECT_INFO,
      [storageId, parentHandle],
      infoBytes
    );
    this._assertOk(response, "CreateFolder(SendObjectInfo)");
    return response.params[2] ?? null;
  }

  /**
   * Upload a File (or Blob) to Android storage in 512 KB chunks via SendObjectInfo + SendObject.
   * Combines the 12-byte Data header with the first payload chunk to avoid short-packet issues.
   */
  async uploadFile(storageId, parentHandle, file, targetName, { onProgress } = {}) {
    const safeName = sanitizeFilename(targetName || file.name);
    const format = guessFormatCode(safeName);
    const totalSize = file.size;

    const infoBytes = this._buildObjectInfo({
      storageId,
      parentHandle,
      format,
      size: totalSize,
      name: safeName,
      modifiedAt: file.lastModified || Date.now(),
    });

    const infoRes = await this._transactionOut(
      MTP_OP.SEND_OBJECT_INFO,
      [storageId, parentHandle],
      infoBytes
    );
    this._assertOk(infoRes.response, "SendObjectInfo");
    const newHandle = infoRes.response.params[2] ?? null;

    await this._enqueue(async () => {
      const txId = this._nextTxId();
      await this._sendCommand(MTP_OP.SEND_OBJECT, txId, []);

      const totalContainerLen =
        HEADER_SIZE + totalSize >= MAX_UINT32 ? MAX_UINT32 : HEADER_SIZE + totalSize;
      const header = new Uint8Array(HEADER_SIZE);
      const hv = new DataView(header.buffer);
      hv.setUint32(0, totalContainerLen, true);
      hv.setUint16(4, PTP_TYPE.DATA, true);
      hv.setUint16(6, MTP_OP.SEND_OBJECT, true);
      hv.setUint32(8, txId, true);

      let sentPayload = 0;
      let sentContainer = 0;

      if (totalSize === 0) {
        await this._transferOutChecked(header, "SendObject header");
        sentContainer = header.byteLength;
      } else {
        // First chunk combined with header
        const firstSliceLen = Math.min(UPLOAD_CHUNK_SIZE - HEADER_SIZE, totalSize);
        const firstBuf = new Uint8Array(await file.slice(0, firstSliceLen).arrayBuffer());
        const combined = concatUint8([header, firstBuf]);
        await this._transferOutChecked(combined, "SendObject chunk 0");
        sentPayload += firstBuf.byteLength;
        sentContainer += combined.byteLength;
        if (onProgress) onProgress(sentPayload, totalSize);

        // Remaining chunks
        while (sentPayload < totalSize) {
          const end = Math.min(sentPayload + UPLOAD_CHUNK_SIZE, totalSize);
          const sliceBuf = new Uint8Array(await file.slice(sentPayload, end).arrayBuffer());
          await this._transferOutChecked(sliceBuf, "SendObject chunk");
          sentPayload += sliceBuf.byteLength;
          sentContainer += sliceBuf.byteLength;
          if (onProgress) onProgress(sentPayload, totalSize);
        }
      }

      if (this.sendZlp && sentContainer % this.epOutPacketSize === 0) {
        await this._transferOutChecked(new Uint8Array(0), "SendObject ZLP");
      }

      const resp = await this._readResponseOnly(txId);
      this._assertOk(resp, "SendObject");
    });

    return { handle: newHandle, name: safeName };
  }

  /**
   * Stream an upload directly from an async chunk producer (such as another
   * MtpClient's downloadObjectStream) to Android storage without buffering the
   * entire file in memory. Combines the 12-byte MTP DATA header with the first
   * 512 KB transferOut chunk and sends a trailing ZLP on exact packet boundaries.
   */
  async uploadFromStream(
    storageId,
    parentHandle,
    { name, size, modifiedAt = Date.now(), onProgress = null },
    producerFn
  ) {
    const safeName = sanitizeFilename(name);
    const format = guessFormatCode(safeName);
    const totalSize = Math.max(0, Number(size) || 0);

    const infoBytes = this._buildObjectInfo({
      storageId,
      parentHandle,
      format,
      size: totalSize,
      name: safeName,
      modifiedAt,
    });

    const infoRes = await this._transactionOut(
      MTP_OP.SEND_OBJECT_INFO,
      [storageId, parentHandle],
      infoBytes
    );
    this._assertOk(infoRes.response, "SendObjectInfo");
    const newHandle = infoRes.response.params[2] ?? null;

    await this._enqueue(async () => {
      const txId = this._nextTxId();
      await this._sendCommand(MTP_OP.SEND_OBJECT, txId, []);

      const totalContainerLen =
        HEADER_SIZE + totalSize >= MAX_UINT32 ? MAX_UINT32 : HEADER_SIZE + totalSize;
      const header = new Uint8Array(HEADER_SIZE);
      const hv = new DataView(header.buffer);
      hv.setUint32(0, totalContainerLen, true);
      hv.setUint16(4, PTP_TYPE.DATA, true);
      hv.setUint16(6, MTP_OP.SEND_OBJECT, true);
      hv.setUint32(8, txId, true);

      const outBuf = new Uint8Array(UPLOAD_CHUNK_SIZE);
      outBuf.set(header, 0);
      let bufUsed = HEADER_SIZE;
      let sentPayload = 0;
      let sentContainer = 0;
      let headerSent = false;

      const flush = async () => {
        if (bufUsed === 0) return;
        const slice = outBuf.subarray(0, bufUsed);
        await this._transferOutChecked(slice, "SendObject stream chunk");
        const payloadInSlice = headerSent ? bufUsed : Math.max(0, bufUsed - HEADER_SIZE);
        headerSent = true;
        sentPayload += payloadInSlice;
        sentContainer += bufUsed;
        bufUsed = 0;
        if (onProgress) onProgress(sentPayload, totalSize || sentPayload);
      };

      const writeChunk = async (chunk) => {
        if (!chunk || chunk.byteLength === 0) return;
        let offset = 0;
        while (offset < chunk.byteLength) {
          const space = UPLOAD_CHUNK_SIZE - bufUsed;
          const toCopy = Math.min(space, chunk.byteLength - offset);
          outBuf.set(chunk.subarray(offset, offset + toCopy), bufUsed);
          bufUsed += toCopy;
          offset += toCopy;
          if (bufUsed === UPLOAD_CHUNK_SIZE) {
            await flush();
          }
        }
      };

      await producerFn(writeChunk);
      await flush();

      if (this.sendZlp && sentContainer % this.epOutPacketSize === 0) {
        await this._transferOutChecked(new Uint8Array(0), "SendObject stream ZLP");
      }

      const resp = await this._readResponseOnly(txId);
      this._assertOk(resp, "SendObject");
    });

    return { handle: newHandle, name: safeName };
  }

  /**
   * Rename an object via SetObjectPropValue (ObjectFileName 0xDC07).
   */
  async renameObject(handle, newName) {
    const safeName = sanitizeFilename(newName);
    const nameBytes = encodePtpString(safeName);
    const { response } = await this._transactionOut(
      MTP_OP.SET_OBJECT_PROP_VALUE,
      [handle, MTP_PROP.OBJECT_FILE_NAME],
      nameBytes
    );
    this._assertOk(response, "Rename(SetObjectPropValue)");
    return safeName;
  }

  /**
   * Permanently delete a file or folder (formatCode = 0).
   */
  async deleteObject(handle) {
    const { response } = await this._transactionIn(
      MTP_OP.DELETE_OBJECT,
      [handle, 0x00000000]
    );
    this._assertOk(response, "DeleteObject");
  }
}

export function formatBytes(bytes) {
  if (bytes == null || Number.isNaN(bytes)) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatDate(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
