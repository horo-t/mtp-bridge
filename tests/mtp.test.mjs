/**
 * Zero-dependency automated test suite for MTP Bridge.
 * Run with: node --experimental-vm-modules --test tests/mtp.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  MtpClient,
  MtpError,
  PTP_TYPE,
  MTP_OP,
  MTP_RESP,
  MTP_FORMAT,
  MTP_PROP,
  MTP_DATATYPE,
  ROOT_HANDLE,
  encodePtpString,
  parsePtpDate,
  formatPtpDate,
  sanitizeFilename,
  hasInvalidMtpChars,
  classifyMedia,
  guessMimeType,
  guessFormatCode,
  formatBytes,
  formatDate,
} from "../mtp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

/* --------------------------------------------------------------------------
   Binary Packing Helpers (for Mock Android MTP Responder)
   -------------------------------------------------------------------------- */
function concat(...arrays) {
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

function u16(v) {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, true);
  return b;
}

function u32(v) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, true);
  return b;
}

function u64(v) {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, v >>> 0, true);
  dv.setUint32(4, Math.floor(v / 4294967296) >>> 0, true);
  return b;
}

function u16Array(vals) {
  return concat(u32(vals.length), ...vals.map(u16));
}

function u32Array(vals) {
  return concat(u32(vals.length), ...vals.map(u32));
}

function makeContainer(type, code, txId, payload = new Uint8Array(0), lengthOverride = null) {
  const len = lengthOverride != null ? lengthOverride : 12 + payload.byteLength;
  const header = new Uint8Array(12);
  const dv = new DataView(header.buffer);
  dv.setUint32(0, len >>> 0, true);
  dv.setUint16(4, type, true);
  dv.setUint16(6, code, true);
  dv.setUint32(8, txId >>> 0, true);
  return concat(header, payload);
}

function makeResponse(code, txId, params = []) {
  return makeContainer(PTP_TYPE.RESPONSE, code, txId, concat(...params.map(u32)));
}

function readPtpStringFrom(bytes, offset) {
  const len = bytes[offset];
  if (len === 0) return { str: "", next: offset + 1 };
  const dv = new DataView(bytes.buffer, bytes.byteOffset + offset + 1, len * 2);
  let str = "";
  for (let i = 0; i < len; i++) {
    const ch = dv.getUint16(i * 2, true);
    if (ch === 0 && i === len - 1) break;
    str += String.fromCharCode(ch);
  }
  return { str, next: offset + 1 + len * 2 };
}

/**
 * In-memory WebUSB Mock Device implementing Android AOSP MtpServer semantics.
 */
class MockAndroidMtpDevice {
  constructor(options = {}) {
    this.vendorId = 0x18d1;
    this.productId = 0x4ee1;
    this.manufacturerName = "Google";
    this.productName = "Pixel 9 Pro";
    this.opened = false;
    this.configuration = null;
    this.claimedInterface = null;
    this.configurations = [
      {
        configurationValue: 1,
        interfaces: [
          {
            interfaceNumber: 0,
            alternates: [
              {
                alternateSetting: 0,
                interfaceClass: 0x06,
                interfaceSubclass: 0x01,
                interfaceProtocol: 0x01,
                interfaceName: "MTP",
                endpoints: [
                  { endpointNumber: 1, direction: "in", type: "bulk", packetSize: 512 },
                  { endpointNumber: 2, direction: "out", type: "bulk", packetSize: 512 },
                  { endpointNumber: 3, direction: "in", type: "interrupt", packetSize: 28 },
                ],
              },
            ],
          },
        ],
      },
    ];

    this.sessionOpen = Boolean(options.preOpenedSession);
    this.supportedOps = options.supportedOps || [
      MTP_OP.GET_DEVICE_INFO,
      MTP_OP.OPEN_SESSION,
      MTP_OP.CLOSE_SESSION,
      MTP_OP.GET_STORAGE_IDS,
      MTP_OP.GET_STORAGE_INFO,
      MTP_OP.GET_OBJECT_HANDLES,
      MTP_OP.GET_OBJECT_INFO,
      MTP_OP.GET_OBJECT,
      MTP_OP.GET_THUMB,
      MTP_OP.DELETE_OBJECT,
      MTP_OP.SEND_OBJECT_INFO,
      MTP_OP.SEND_OBJECT,
      MTP_OP.GET_PARTIAL_OBJECT,
      MTP_OP.GET_PARTIAL_OBJECT_64,
      MTP_OP.GET_OBJECT_PROP_VALUE,
      MTP_OP.SET_OBJECT_PROP_VALUE,
      MTP_OP.GET_OBJECT_PROP_LIST,
    ];
    this.sendTrailingZlp = Boolean(options.sendTrailingZlp);
    this.useMaxUint32DataHeader = Boolean(options.useMaxUint32DataHeader);
    this.rejectDateModifiedPropList = Boolean(options.rejectDateModifiedPropList);
    this.coalesceDataAndResponse = Boolean(options.coalesceDataAndResponse);
    this.hangOnOp = options.hangOnOp ?? null;
    this.stallNextIn = false;
    this.stallNextOut = false;

    this.storageId = 0x00010001;
    this.nextHandle = 100;
    this.objects = new Map();
    this.pendingSendInfo = null;
    this.outLog = [];
    this.clearHaltCalls = [];
    this.zlpCount = 0;

    // Queue of raw Uint8Array responses ready for transferIn
    this._inQueue = [];
    this._pendingRejectors = [];
    // Active command expecting Data OUT
    this._expectDataOut = null;
    this._dataOutChunks = [];
    this._dataOutExpected = 0;
    this._dataOutReceived = 0;

    // Seed sample filesystem
    const samplePhoto = new Uint8Array(1200);
    for (let i = 0; i < samplePhoto.length; i++) samplePhoto[i] = i & 0xff;
    const sampleThumb = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

    this.objects.set(1, {
      handle: 1,
      storageId: this.storageId,
      parentHandle: 0,
      format: MTP_FORMAT.ASSOCIATION,
      name: "DCIM",
      size: 0,
      modified: "20261224T120000",
      data: new Uint8Array(0),
      thumb: null,
    });
    this.objects.set(2, {
      handle: 2,
      storageId: this.storageId,
      parentHandle: 1,
      format: MTP_FORMAT.JPEG,
      name: "IMG_0001.jpg",
      size: samplePhoto.byteLength,
      modified: "20261224T130000",
      data: samplePhoto,
      thumb: sampleThumb,
    });
  }

  async open() {
    this.opened = true;
  }

  async close() {
    this.opened = false;
    this.claimedInterface = null;
    const rejectors = this._pendingRejectors.splice(0);
    for (const reject of rejectors) {
      reject(new Error("The transfer was cancelled."));
    }
  }

  async selectConfiguration(v) {
    this.configuration = this.configurations.find((c) => c.configurationValue === v);
  }

  async claimInterface(n) {
    this.claimedInterface = n;
  }

  async releaseInterface(n) {
    if (this.claimedInterface === n) this.claimedInterface = null;
  }

  async selectAlternateInterface() {}

  async clearHalt(direction, endpointNumber) {
    this.clearHaltCalls.push({ direction, endpointNumber });
  }

  _enqueueDataAndResponse(opCode, txId, payload, respCode = MTP_RESP.OK, respParams = []) {
    const lengthOverride = this.useMaxUint32DataHeader ? 0xffffffff : null;
    const dataContainer = makeContainer(PTP_TYPE.DATA, opCode, txId, payload, lengthOverride);
    const respContainer = makeResponse(respCode, txId, respParams);
    if (this.coalesceDataAndResponse) {
      this._inQueue.push(concat(dataContainer, respContainer));
      return;
    }
    // Split data container into 64KB max USB transfer chunks
    const CHUNK = 64 * 1024;
    for (let off = 0; off < dataContainer.byteLength; off += CHUNK) {
      this._inQueue.push(dataContainer.slice(off, Math.min(off + CHUNK, dataContainer.byteLength)));
    }
    if (this.sendTrailingZlp || (this.useMaxUint32DataHeader && dataContainer.byteLength % CHUNK === 0)) {
      this._inQueue.push(new Uint8Array(0));
    }
    this._inQueue.push(respContainer);
  }

  async transferOut(_ep, data) {
    if (this.stallNextOut) {
      this.stallNextOut = false;
      return { status: "stall", bytesWritten: 0 };
    }
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();

    if (bytes.byteLength === 0) {
      this.zlpCount++;
      if (this._expectDataOut && this._dataOutExpected === 0xffffffff) {
        this._finishDataOut();
      }
      return { status: "ok", bytesWritten: 0 };
    }

    if (this._expectDataOut) {
      if (this._dataOutChunks.length === 0) {
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this._dataOutExpected = dv.getUint32(0, true);
        this._dataOutReceived = bytes.byteLength;
        this._dataOutChunks.push(bytes.subarray(12));
      } else {
        this._dataOutReceived += bytes.byteLength;
        this._dataOutChunks.push(bytes);
      }
      if (
        (this._dataOutExpected !== 0xffffffff && this._dataOutReceived >= this._dataOutExpected) ||
        (this._dataOutExpected === 0xffffffff && bytes.byteLength % 512 !== 0)
      ) {
        this._finishDataOut();
      }
      return { status: "ok", bytesWritten: bytes.byteLength };
    }

    // Parse Command Container
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const type = dv.getUint16(4, true);
    const op = dv.getUint16(6, true);
    const txId = dv.getUint32(8, true);
    assert.equal(type, PTP_TYPE.COMMAND);
    const params = [];
    for (let off = 12; off + 4 <= bytes.byteLength; off += 4) {
      params.push(dv.getUint32(off, true));
    }
    this.outLog.push({ op, txId, params });

    if (this.hangOnOp === op) {
      // Simulate a hung device that never queues a response until USB close()
      return { status: "ok", bytesWritten: bytes.byteLength };
    }

    if (
      op === MTP_OP.SEND_OBJECT_INFO ||
      op === MTP_OP.SEND_OBJECT ||
      op === MTP_OP.SET_OBJECT_PROP_VALUE
    ) {
      this._expectDataOut = { op, txId, params };
      this._dataOutChunks = [];
      this._dataOutExpected = 0;
      this._dataOutReceived = 0;
      return { status: "ok", bytesWritten: bytes.byteLength };
    }

    this._handleCommand(op, txId, params);
    return { status: "ok", bytesWritten: bytes.byteLength };
  }

  async transferIn(_ep, maxLen) {
    if (this.stallNextIn) {
      this.stallNextIn = false;
      return { status: "stall", data: new DataView(new ArrayBuffer(0)) };
    }
    if (this._inQueue.length === 0) {
      if (this.hangOnOp != null) {
        return new Promise((_resolve, reject) => {
          this._pendingRejectors.push(reject);
        });
      }
      throw new Error("Mock transferIn called with no pending response (orphaned transferIn!)");
    }
    const next = this._inQueue.shift();
    if (next.byteLength > maxLen) {
      this._inQueue.unshift(next.subarray(maxLen));
      const slice = next.slice(0, maxLen);
      return { status: "ok", data: new DataView(slice.buffer, slice.byteOffset, slice.byteLength) };
    }
    return { status: "ok", data: new DataView(next.buffer, next.byteOffset, next.byteLength) };
  }

  _finishDataOut() {
    const { op, txId, params } = this._expectDataOut;
    const payload = concat(...this._dataOutChunks);
    this._expectDataOut = null;
    this._dataOutChunks = [];

    if (op === MTP_OP.SEND_OBJECT_INFO) {
      const [storageId, rawParent] = params;
      const parentHandle = rawParent === ROOT_HANDLE ? 0 : rawParent;
      const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      const format = dv.getUint16(4, true);
      const size = dv.getUint32(8, true);
      const { str: name } = readPtpStringFrom(payload, 52);
      const handle = this.nextHandle++;
      const obj = {
        handle,
        storageId,
        parentHandle,
        format,
        name,
        size,
        modified: "20261224T190000",
        data: new Uint8Array(0),
        thumb: null,
      };
      this.objects.set(handle, obj);
      if (format !== MTP_FORMAT.ASSOCIATION) {
        this.pendingSendInfo = obj;
      }
      this._inQueue.push(makeResponse(MTP_RESP.OK, txId, [storageId, parentHandle, handle]));
      return;
    }

    if (op === MTP_OP.SEND_OBJECT) {
      assert.ok(this.pendingSendInfo, "SendObjectInfo must precede SendObject");
      this.pendingSendInfo.data = payload;
      this.pendingSendInfo.size = payload.byteLength;
      this.pendingSendInfo = null;
      this._inQueue.push(makeResponse(MTP_RESP.OK, txId));
      return;
    }

    if (op === MTP_OP.SET_OBJECT_PROP_VALUE) {
      const [handle, prop] = params;
      const obj = this.objects.get(handle);
      if (!obj) {
        this._inQueue.push(makeResponse(MTP_RESP.INVALID_OBJECT_HANDLE, txId));
        return;
      }
      if (prop === MTP_PROP.OBJECT_FILE_NAME) {
        const { str: newName } = readPtpStringFrom(payload, 0);
        obj.name = newName;
        this._inQueue.push(makeResponse(MTP_RESP.OK, txId));
        return;
      }
      this._inQueue.push(makeResponse(MTP_RESP.OBJECT_PROP_NOT_SUPPORTED, txId));
    }
  }

  _handleCommand(op, txId, params) {
    switch (op) {
      case MTP_OP.GET_DEVICE_INFO: {
        const payload = concat(
          u16(100),
          u32(6),
          u16(100),
          encodePtpString("microsoft.com: 1.0; android.com: 1.0;"),
          u16(0),
          u16Array(this.supportedOps),
          u16Array([]),
          u16Array([]),
          u16Array([]),
          u16Array([]),
          encodePtpString("Google"),
          encodePtpString("Pixel 9 Pro"),
          encodePtpString("1.0"),
          encodePtpString("SN123456")
        );
        this._enqueueDataAndResponse(op, txId, payload);
        return;
      }
      case MTP_OP.OPEN_SESSION: {
        if (this.sessionOpen) {
          this._inQueue.push(makeResponse(MTP_RESP.SESSION_ALREADY_OPEN, txId, [1]));
          return;
        }
        this.sessionOpen = true;
        this._inQueue.push(makeResponse(MTP_RESP.OK, txId));
        return;
      }
      case MTP_OP.CLOSE_SESSION: {
        this.sessionOpen = false;
        this._inQueue.push(makeResponse(MTP_RESP.OK, txId));
        return;
      }
      case MTP_OP.GET_STORAGE_IDS: {
        this._enqueueDataAndResponse(op, txId, u32Array([this.storageId]));
        return;
      }
      case MTP_OP.GET_STORAGE_INFO: {
        const payload = concat(
          u16(3), // Fixed RAM
          u16(2), // Generic Hierarchical
          u16(0), // Read-Write
          u64(128 * 1024 * 1024 * 1024), // 128 GiB
          u64(74 * 1024 * 1024 * 1024),  // 74 GiB free
          u32(0xffffffff),
          encodePtpString("Internal shared storage"),
          encodePtpString("")
        );
        this._enqueueDataAndResponse(op, txId, payload);
        return;
      }
      case MTP_OP.GET_OBJECT_HANDLES: {
        const [storageId, _fmt, parent] = params;
        const targetParent = parent === ROOT_HANDLE ? 0 : parent;
        const handles = [...this.objects.values()]
          .filter((o) => o.storageId === storageId && o.parentHandle === targetParent)
          .map((o) => o.handle);
        this._enqueueDataAndResponse(op, txId, u32Array(handles));
        return;
      }
      case MTP_OP.GET_OBJECT_INFO: {
        const [handle] = params;
        const o = this.objects.get(handle);
        if (!o) {
          this._inQueue.push(makeResponse(MTP_RESP.INVALID_OBJECT_HANDLE, txId));
          return;
        }
        const fixed = new Uint8Array(52);
        const dv = new DataView(fixed.buffer);
        dv.setUint32(0, o.storageId, true);
        dv.setUint16(4, o.format, true);
        dv.setUint32(8, o.size >= 0xffffffff ? 0xffffffff : o.size, true);
        dv.setUint32(38, o.parentHandle, true);
        const payload = concat(
          fixed,
          encodePtpString(o.name),
          encodePtpString(o.modified),
          encodePtpString(o.modified),
          new Uint8Array([0])
        );
        this._enqueueDataAndResponse(op, txId, payload);
        return;
      }
      case MTP_OP.GET_OBJECT_PROP_VALUE: {
        const [handle, prop] = params;
        const o = this.objects.get(handle);
        if (!o) {
          this._inQueue.push(makeResponse(MTP_RESP.INVALID_OBJECT_HANDLE, txId));
          return;
        }
        if (prop === MTP_PROP.OBJECT_SIZE) {
          this._enqueueDataAndResponse(op, txId, u64(o.size));
          return;
        }
        this._inQueue.push(makeResponse(MTP_RESP.OBJECT_PROP_NOT_SUPPORTED, txId));
        return;
      }
      case MTP_OP.GET_OBJECT_PROP_LIST: {
        const [handle, _fmt, propCode] = params;
        if (this.rejectDateModifiedPropList && propCode === MTP_PROP.DATE_MODIFIED) {
          this._inQueue.push(makeResponse(MTP_RESP.OBJECT_PROP_NOT_SUPPORTED, txId));
          return;
        }
        const children = [...this.objects.values()].filter((o) => o.parentHandle === handle);
        const parts = [u32(children.length)];
        for (const o of children) {
          if (propCode === MTP_PROP.STORAGE_ID) {
            parts.push(u32(o.handle), u16(propCode), u16(MTP_DATATYPE.UINT32), u32(o.storageId));
          } else if (propCode === MTP_PROP.OBJECT_FORMAT) {
            parts.push(u32(o.handle), u16(propCode), u16(MTP_DATATYPE.UINT16), u16(o.format));
          } else if (propCode === MTP_PROP.OBJECT_SIZE) {
            parts.push(u32(o.handle), u16(propCode), u16(MTP_DATATYPE.UINT64), u64(o.size));
          } else if (propCode === MTP_PROP.OBJECT_FILE_NAME) {
            parts.push(u32(o.handle), u16(propCode), u16(MTP_DATATYPE.STR), encodePtpString(o.name));
          } else if (propCode === MTP_PROP.DATE_MODIFIED) {
            parts.push(u32(o.handle), u16(propCode), u16(MTP_DATATYPE.STR), encodePtpString(o.modified));
          } else if (propCode === MTP_PROP.PARENT_OBJECT) {
            parts.push(u32(o.handle), u16(propCode), u16(MTP_DATATYPE.UINT32), u32(o.parentHandle));
          }
        }
        this._enqueueDataAndResponse(op, txId, concat(...parts));
        return;
      }
      case MTP_OP.GET_THUMB: {
        const [handle] = params;
        const o = this.objects.get(handle);
        if (o && o.thumb) {
          this._enqueueDataAndResponse(op, txId, o.thumb);
        } else {
          this._inQueue.push(makeResponse(MTP_RESP.NO_THUMBNAIL_PRESENT, txId));
        }
        return;
      }
      case MTP_OP.GET_PARTIAL_OBJECT_64: {
        const [handle, offLo, offHi, maxBytes] = params;
        const o = this.objects.get(handle);
        if (!o) {
          this._inQueue.push(makeResponse(MTP_RESP.INVALID_OBJECT_HANDLE, txId));
          return;
        }
        const offset = offHi * 4294967296 + offLo;
        const slice = o.data.slice(offset, Math.min(offset + maxBytes, o.data.byteLength));
        this._enqueueDataAndResponse(op, txId, slice, MTP_RESP.OK, [slice.byteLength]);
        return;
      }
      case MTP_OP.GET_PARTIAL_OBJECT: {
        const [handle, offset, maxBytes] = params;
        const o = this.objects.get(handle);
        if (!o) {
          this._inQueue.push(makeResponse(MTP_RESP.INVALID_OBJECT_HANDLE, txId));
          return;
        }
        const slice = o.data.slice(offset, Math.min(offset + maxBytes, o.data.byteLength));
        this._enqueueDataAndResponse(op, txId, slice, MTP_RESP.OK, [slice.byteLength]);
        return;
      }
      case MTP_OP.GET_OBJECT: {
        const [handle] = params;
        const o = this.objects.get(handle);
        if (!o) {
          this._inQueue.push(makeResponse(MTP_RESP.INVALID_OBJECT_HANDLE, txId));
          return;
        }
        this._enqueueDataAndResponse(op, txId, o.data);
        return;
      }
      case MTP_OP.DELETE_OBJECT: {
        const [handle] = params;
        if (!this.objects.has(handle)) {
          this._inQueue.push(makeResponse(MTP_RESP.INVALID_OBJECT_HANDLE, txId));
          return;
        }
        this.objects.delete(handle);
        this._inQueue.push(makeResponse(MTP_RESP.OK, txId));
        return;
      }
      default:
        this._inQueue.push(makeResponse(MTP_RESP.OPERATION_NOT_SUPPORTED, txId));
    }
  }
}

/* --------------------------------------------------------------------------
   1. Static Integrity Tests (ESM Syntax, DOM IDs, English-only)
   -------------------------------------------------------------------------- */
test("mtp.js and app.js parse cleanly as ES Modules with zero syntax errors", () => {
  for (const filename of ["mtp.js", "app.js"]) {
    const code = fs.readFileSync(path.join(ROOT_DIR, filename), "utf8");
    const mod = new vm.SourceTextModule(code, { identifier: filename });
    assert.ok(mod, `${filename} should parse as an ES module`);
  }
});

test("every DOM element ID referenced in app.js exists in index.html", () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT_DIR, "app.js"), "utf8");

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const literalIds = [...appJs.matchAll(/\$\("([^"]+)"\)/g)].map((m) => m[1]);
  const templateIds = [];
  for (const m of appJs.matchAll(/\$\(`([^`]+)`\)/g)) {
    const raw = m[1];
    if (raw.includes("${p}")) {
      templateIds.push(raw.replaceAll("${p}", "left"), raw.replaceAll("${p}", "right"));
    }
  }
  const referencedIds = [...literalIds, ...templateIds];
  assert.ok(referencedIds.length > 90, `Expected >90 DOM IDs from app.js, got ${referencedIds.length}`);

  const missing = referencedIds.filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], `Missing element IDs in index.html: ${missing.join(", ")}`);
});

test("all files under project use English only (no Japanese characters)", () => {
  const files = ["index.html", "styles.css", "mtp.js", "app.js", "README.md", "LICENSE"];
  const jpRegex = /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF「」『』、。！？]/;
  for (const f of files) {
    const text = fs.readFileSync(path.join(ROOT_DIR, f), "utf8");
    assert.equal(jpRegex.test(text), false, `${f} should not contain Japanese characters`);
  }
});

test("index.html and README.md include MTP Bridge branding, disclaimer, and Google trademark notice", () => {
  for (const f of ["index.html", "README.md"]) {
    const text = fs.readFileSync(path.join(ROOT_DIR, f), "utf8");
    assert.match(text, /MTP Bridge/, `${f} should include MTP Bridge branding`);
    assert.match(text, /Android is a trademark of Google LLC\./, `${f} should include Google trademark attribution`);
    assert.match(text, /without warranty of any kind/i, `${f} should include no-warranty disclaimer`);
    assert.match(text, /provide (any )?compensation/i, `${f} should disclaim liability and compensation`);
  }
  const html = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT_DIR, "app.js"), "utf8");
  assert.match(html, /href="https:\/\/github\.com\/horo-t\/mtp-bridge"/, "index.html should link to GitHub repo");
  assert.match(html, /rel="noopener noreferrer"/, "external GitHub links should set rel=noopener noreferrer");

  // Verify every data-close-modal target points to a real modal ID
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const closeTargets = [...html.matchAll(/data-close-modal="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(closeTargets.length >= 4, "Expected at least 4 modal close buttons");
  for (const targetId of closeTargets) {
    assert.ok(htmlIds.has(targetId), `Modal close target #${targetId} missing in index.html`);
  }

  // Verify cache-bust query version matches across index.html and app.js
  const cssVer = html.match(/href="\.\/styles\.css\?v=([^"]+)"/)?.[1];
  const appVer = html.match(/src="\.\/app\.js\?v=([^"]+)"/)?.[1];
  const mtpVer = appJs.match(/from "\.\/mtp\.js\?v=([^"]+)"/)?.[1];
  assert.ok(cssVer && appVer && mtpVer, "All static assets should carry a ?v= cache-bust query");
  assert.equal(cssVer, appVer, "styles.css and app.js versions should match");
  assert.equal(appVer, mtpVer, "app.js and mtp.js versions should match");
});

/* --------------------------------------------------------------------------
   2. Pure Protocol & Utility Unit Tests
   -------------------------------------------------------------------------- */
test("PTP UTF-16LE string encoding and date helpers", () => {
  const empty = encodePtpString("");
  assert.deepEqual([...empty], [0]);

  const enc = encodePtpString("DCIM");
  assert.equal(enc[0], 5);
  assert.equal(enc.byteLength, 11);
  assert.equal(enc[1], "D".charCodeAt(0));
  assert.equal(enc[9], 0);
  assert.equal(enc[10], 0);

  const formatted = formatPtpDate(new Date(2026, 11, 24, 18, 30, 45).getTime());
  assert.equal(formatted, "20261224T183045");
  const parsed = new Date(parsePtpDate(formatted));
  assert.equal(parsed.getFullYear(), 2026);
  assert.equal(parsed.getMonth(), 11);
  assert.equal(parsed.getDate(), 24);
  assert.equal(parsePtpDate("invalid"), null);
});

test("filename sanitization and media classification", () => {
  assert.equal(hasInvalidMtpChars("ok_photo.jpg"), false);
  assert.equal(hasInvalidMtpChars("bad:name*.jpg"), true);
  assert.equal(sanitizeFilename('a/b:c*d?e"f<g>h|i.jpg'), "a_b_c_d_e_f_g_h_i.jpg");
  assert.equal(sanitizeFilename(".."), "unnamed");

  const longName = sanitizeFilename("x".repeat(280) + ".mp4");
  assert.ok(longName.length <= 250);
  assert.ok(longName.endsWith(".mp4"));

  assert.equal(classifyMedia("Camera", MTP_FORMAT.ASSOCIATION), "folder");
  assert.equal(classifyMedia("photo.HEIC", MTP_FORMAT.UNDEFINED), "image");
  assert.equal(classifyMedia("clip.mov", MTP_FORMAT.UNDEFINED), "video");
  assert.equal(classifyMedia("note.txt", MTP_FORMAT.TEXT), "other");
  assert.equal(guessFormatCode("clip.mp4"), MTP_FORMAT.MP4);
  assert.equal(guessMimeType("clip.mp4"), "video/mp4");
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatDate(null), "—");
});

/* --------------------------------------------------------------------------
   3. End-to-End MtpClient Protocol Tests with Mock Android Device
   -------------------------------------------------------------------------- */
test("connect opens session first with txId=0, never calls clearHalt unconditionally, and leaves no orphaned transferIn", async () => {
  const dev = new MockAndroidMtpDevice();
  const client = new MtpClient();

  const info = await client.connect(dev);
  assert.equal(client.isConnected, true);
  assert.equal(info.manufacturer, "Google");
  assert.equal(info.model, "Pixel 9 Pro");
  assert.deepEqual(dev.clearHaltCalls, [], "clearHalt must not be called unconditionally on connect");
  assert.equal(dev.outLog[0].op, MTP_OP.OPEN_SESSION);
  assert.equal(dev.outLog[0].txId, 0);
  assert.equal(dev.outLog[1].op, MTP_OP.GET_DEVICE_INFO);
  assert.equal(dev.outLog[1].txId, 1);

  const storages = await client.listStorages();
  assert.equal(storages.length, 1);
  assert.equal(storages[0].storageDescription, "Internal shared storage");
  assert.equal(storages[0].maxCapacity, 128 * 1024 * 1024 * 1024);
  assert.equal(storages[0].freeSpaceInBytes, 74 * 1024 * 1024 * 1024);

  await client.disconnect();
  assert.equal(client.isConnected, false);
  assert.equal(dev.opened, false);
});

test("connect recovers automatically when Android reports SESSION_ALREADY_OPEN", async () => {
  const dev = new MockAndroidMtpDevice({ preOpenedSession: true });
  const client = new MtpClient();

  await client.connect(dev);
  assert.equal(client.isConnected, true);
  assert.equal(dev.sessionOpen, true);
  assert.deepEqual(dev.clearHaltCalls, []);
  const ops = dev.outLog.map((x) => x.op);
  assert.deepEqual(ops, [
    MTP_OP.OPEN_SESSION,
    MTP_OP.CLOSE_SESSION,
    MTP_OP.OPEN_SESSION,
    MTP_OP.GET_DEVICE_INFO,
  ]);
  await client.disconnect();
});

test("listFolder works via GetObjectPropList, tolerates missing DATE_MODIFIED, and falls back to GetObjectInfo", async () => {
  // Fast path (PropList) with missing DATE_MODIFIED
  const dev1 = new MockAndroidMtpDevice({ rejectDateModifiedPropList: true });
  const c1 = new MtpClient();
  await c1.connect(dev1);
  const root = await c1.listFolder(dev1.storageId, ROOT_HANDLE);
  assert.equal(root.length, 1);
  assert.equal(root[0].name, "DCIM");
  assert.equal(root[0].isFolder, true);

  const dcim = await c1.listFolder(dev1.storageId, root[0].handle);
  assert.equal(dcim.length, 1);
  assert.equal(dcim[0].name, "IMG_0001.jpg");
  assert.equal(dcim[0].size, 1200);
  assert.equal(dcim[0].kind, "image");
  await c1.disconnect();

  // Fallback path (device without GetObjectPropList) + >4GB ObjectSize lookup
  const dev2 = new MockAndroidMtpDevice({
    supportedOps: [
      MTP_OP.GET_DEVICE_INFO,
      MTP_OP.OPEN_SESSION,
      MTP_OP.CLOSE_SESSION,
      MTP_OP.GET_STORAGE_IDS,
      MTP_OP.GET_STORAGE_INFO,
      MTP_OP.GET_OBJECT_HANDLES,
      MTP_OP.GET_OBJECT_INFO,
      MTP_OP.GET_OBJECT_PROP_VALUE,
    ],
  });
  const bigSize = 5 * 1024 * 1024 * 1024 + 123;
  dev2.objects.set(3, {
    handle: 3,
    storageId: dev2.storageId,
    parentHandle: 1,
    format: MTP_FORMAT.MP4,
    name: "Concert_4K.mp4",
    size: bigSize,
    modified: "20261224T140000",
    data: new Uint8Array(0),
    thumb: null,
  });
  const c2 = new MtpClient();
  await c2.connect(dev2);
  assert.equal(c2.supportsGetPropList, false);
  const items = await c2.listFolder(dev2.storageId, 1);
  const big = items.find((i) => i.name === "Concert_4K.mp4");
  assert.equal(big.size, bigSize);
  await c2.disconnect();
});

test("downloadObjectStream handles GetPartialObject64, GetPartialObject, GetObject, MAX_UINT32 length, and trailing ZLPs", async () => {
  // 1. GetPartialObject64 with trailing ZLP
  const dev1 = new MockAndroidMtpDevice({ sendTrailingZlp: true });
  const c1 = new MtpClient();
  await c1.connect(dev1);
  const chunks1 = [];
  const received1 = await c1.downloadObjectStream(
    { handle: 2, size: 1200 },
    async (ch) => chunks1.push(ch.slice())
  );
  assert.equal(received1, 1200);
  assert.deepEqual(concat(...chunks1), dev1.objects.get(2).data);
  await c1.disconnect();

  // 2. GetObject with MAX_UINT32 data header (short packet termination)
  const dev2 = new MockAndroidMtpDevice({
    supportedOps: [MTP_OP.GET_DEVICE_INFO, MTP_OP.OPEN_SESSION, MTP_OP.GET_OBJECT],
    useMaxUint32DataHeader: true,
  });
  const payload70k = new Uint8Array(70_000);
  for (let i = 0; i < payload70k.length; i++) payload70k[i] = (i * 7) & 0xff;
  dev2.objects.get(2).data = payload70k;
  dev2.objects.get(2).size = payload70k.byteLength;

  const c2 = new MtpClient();
  await c2.connect(dev2);
  const chunks2 = [];
  const received2 = await c2.downloadObjectStream(
    { handle: 2, size: payload70k.byteLength },
    async (ch) => chunks2.push(ch.slice())
  );
  assert.equal(received2, payload70k.byteLength);
  assert.deepEqual(concat(...chunks2), payload70k);
  await c2.disconnect();

  // 3. GetObject with MAX_UINT32 header when entire file fits in first chunk (< 64KB)
  const dev3 = new MockAndroidMtpDevice({
    supportedOps: [MTP_OP.GET_DEVICE_INFO, MTP_OP.OPEN_SESSION, MTP_OP.GET_OBJECT],
    useMaxUint32DataHeader: true,
  });
  // 1012 bytes payload + 12 bytes header = 1024 bytes (exact multiple of 512, < 64KB)
  const payload1012 = new Uint8Array(1012);
  payload1012.fill(0xab);
  dev3.objects.get(2).data = payload1012;
  dev3.objects.get(2).size = payload1012.byteLength;

  const c3 = new MtpClient();
  await c3.connect(dev3);
  const chunks3 = [];
  const received3 = await c3.downloadObjectStream(
    { handle: 2, size: 1012 },
    async (ch) => chunks3.push(ch.slice())
  );
  assert.equal(received3, 1012);
  assert.deepEqual(concat(...chunks3), payload1012);
  await c3.disconnect();
});

test("uploadFile sends exact payload across ZLP boundary (500B), multi-chunk (>512KB), and 0B files", async () => {
  const dev = new MockAndroidMtpDevice();
  const client = new MtpClient();
  await client.connect(dev);

  // 1. 500-byte payload (+ 12B header = 512B exact packet boundary -> requires ZLP)
  const bytes500 = new Uint8Array(500);
  for (let i = 0; i < 500; i++) bytes500[i] = i & 0xff;
  const blob500 = new Blob([bytes500]);
  const zlpBefore = dev.zlpCount;
  const up1 = await client.uploadFile(dev.storageId, 1, blob500, "exact500.jpg");
  assert.ok(up1.handle >= 100);
  assert.equal(dev.zlpCount, zlpBefore + 1, "Should send ZLP on 512B container boundary");
  assert.deepEqual(dev.objects.get(up1.handle).data, bytes500);

  // 2. Multi-chunk 1.2 MB upload (> 512 KB UPLOAD_CHUNK_SIZE)
  const bytesBig = new Uint8Array(1_200_000);
  for (let i = 0; i < bytesBig.length; i++) bytesBig[i] = (i * 13) & 0xff;
  let progressCalls = 0;
  let lastProgress = 0;
  const up2 = await client.uploadFile(dev.storageId, 1, new Blob([bytesBig]), "video.mp4", {
    onProgress: (done) => {
      progressCalls++;
      lastProgress = done;
    },
  });
  assert.ok(progressCalls >= 3);
  assert.equal(lastProgress, bytesBig.byteLength);
  assert.deepEqual(dev.objects.get(up2.handle).data, bytesBig);

  // 3. 0-byte file
  const up3 = await client.uploadFile(dev.storageId, ROOT_HANDLE, new Blob([]), "empty.txt");
  assert.equal(dev.objects.get(up3.handle).size, 0);
  assert.equal(dev.objects.get(up3.handle).parentHandle, 0);

  await client.disconnect();
});

test("createFolder, renameObject, deleteObject, getThumb, and concurrent queue serialization", async () => {
  const dev = new MockAndroidMtpDevice();
  const client = new MtpClient();
  await client.connect(dev);

  // Create folder in root
  const folderHandle = await client.createFolder(dev.storageId, ROOT_HANDLE, "Trip:2026");
  assert.ok(folderHandle >= 100);
  assert.equal(dev.objects.get(folderHandle).name, "Trip_2026");
  assert.equal(dev.objects.get(folderHandle).format, MTP_FORMAT.ASSOCIATION);

  // Rename
  const renamed = await client.renameObject(folderHandle, "Japan_2026");
  assert.equal(renamed, "Japan_2026");
  assert.equal(dev.objects.get(folderHandle).name, "Japan_2026");

  // Thumbnail (present vs missing)
  const thumb = await client.getThumb(2);
  assert.ok(thumb && thumb.byteLength === 8);
  const noThumb = await client.getThumb(folderHandle);
  assert.equal(noThumb, null);

  // Concurrent calls must serialize cleanly without colliding on USB pipes
  const [r1, r2, r3] = await Promise.all([
    client.getObjectInfo(1),
    client.getObjectInfo(2),
    client.getStorageIDs(),
  ]);
  assert.equal(r1.name, "DCIM");
  assert.equal(r2.name, "IMG_0001.jpg");
  assert.deepEqual(r3, [dev.storageId]);

  // Delete
  await client.deleteObject(folderHandle);
  assert.equal(dev.objects.has(folderHandle), false);

  await client.disconnect();
});

test("clearHalt is called reactively only when transferIn or transferOut returns stall", async () => {
  const dev = new MockAndroidMtpDevice();
  const client = new MtpClient();
  await client.connect(dev);
  assert.deepEqual(dev.clearHaltCalls, []);

  // Simulate IN endpoint stall
  dev.stallNextIn = true;
  await assert.rejects(() => client.getStorageIDs(), /USB IN endpoint stalled/);
  assert.deepEqual(dev.clearHaltCalls, [{ direction: "in", endpointNumber: 1 }]);

  // Simulate OUT endpoint stall
  dev.stallNextOut = true;
  await assert.rejects(() => client.getStorageIDs(), /USB OUT endpoint stalled/);
  assert.deepEqual(dev.clearHaltCalls, [
    { direction: "in", endpointNumber: 1 },
    { direction: "out", endpointNumber: 2 },
  ]);

  await client.disconnect();
});

test("connect times out cleanly when Android stops responding and closes the USB device", async () => {
  const dev = new MockAndroidMtpDevice({ hangOnOp: MTP_OP.OPEN_SESSION });
  const logs = [];
  const client = new MtpClient({ onLog: (e) => logs.push(e) });

  await assert.rejects(
    () => client.connect(dev, { timeoutMs: 80 }),
    (err) => {
      assert.ok(err instanceof MtpError);
      assert.equal(err.timedOut, true);
      assert.equal(err.step, "OpenSession (wait for response)");
      assert.match(err.message, /Timed out/);
      return true;
    }
  );
  assert.equal(client.isConnected, false);
  assert.equal(dev.opened, false, "Timed-out connect must close the USB device");
  assert.ok(logs.some((l) => l.msg.includes("Sending OpenSession")));
  assert.ok(logs.some((l) => l.msg.includes("OpenSession sent; waiting for Android response")));
});

test("connect can be cancelled via cancelConnect() and recovers cleanly on the next connection", async () => {
  const hungDev = new MockAndroidMtpDevice({ hangOnOp: MTP_OP.OPEN_SESSION });
  const client = new MtpClient();

  const p = client.connect(hungDev, { timeoutMs: 5000 });
  setTimeout(() => client.cancelConnect(), 40);

  await assert.rejects(
    () => p,
    (err) => {
      assert.ok(err instanceof MtpError);
      assert.equal(err.cancelled, true);
      return true;
    }
  );
  assert.equal(hungDev.opened, false);
  assert.equal(client.isConnected, false);

  // Subsequent connection on a healthy device must not be blocked by the previous queue
  const goodDev = new MockAndroidMtpDevice();
  const info = await client.connect(goodDev, { timeoutMs: 2000 });
  assert.equal(client.isConnected, true);
  assert.equal(info.model, "Pixel 9 Pro");
  await client.disconnect();
});

test("coalesced Data + Response containers in a single Bulk IN transfer parse without hanging", async () => {
  const dev = new MockAndroidMtpDevice({ coalesceDataAndResponse: true });
  const client = new MtpClient();
  const info = await client.connect(dev, { timeoutMs: 2000 });
  assert.equal(info.model, "Pixel 9 Pro");

  const storages = await client.listStorages({ timeoutMs: 2000 });
  assert.equal(storages.length, 1);
  assert.equal(storages[0].storageDescription, "Internal shared storage");

  // Also test streaming download when Data + Response arrive coalesced
  const chunks = [];
  const received = await client.downloadObjectStream(
    { handle: 2, size: 1200 },
    async (ch) => chunks.push(ch.slice())
  );
  assert.equal(received, 1200);
  assert.deepEqual(concat(...chunks), dev.objects.get(2).data);

  await client.disconnect();
});

test("two simultaneous MtpClient devices stream 500B (ZLP), 1.2MB multi-chunk, and 0B files directly device-to-device", async () => {
  const srcDev = new MockAndroidMtpDevice();
  srcDev.productName = "Pixel";
  const dstDev = new MockAndroidMtpDevice();
  dstDev.productName = "Pixel 11 Pro";

  // Seed a 500B ZLP-boundary file, a 1.2MB video, and a 0B file on srcDev
  const data500 = new Uint8Array(500);
  for (let i = 0; i < data500.length; i++) data500[i] = (i * 3) & 0xff;
  srcDev.objects.set(10, {
    handle: 10,
    storageId: srcDev.storageId,
    parentHandle: 1,
    format: MTP_FORMAT.JPEG,
    name: "zlp500.jpg",
    size: data500.byteLength,
    modified: "20261224T150000",
    data: data500,
    thumb: null,
  });

  const dataBig = new Uint8Array(1_200_000);
  for (let i = 0; i < dataBig.length; i++) dataBig[i] = (i * 11) & 0xff;
  srcDev.objects.set(11, {
    handle: 11,
    storageId: srcDev.storageId,
    parentHandle: 1,
    format: MTP_FORMAT.MP4,
    name: "trip_4k.mp4",
    size: dataBig.byteLength,
    modified: "20261224T160000",
    data: dataBig,
    thumb: null,
  });

  srcDev.objects.set(12, {
    handle: 12,
    storageId: srcDev.storageId,
    parentHandle: 1,
    format: MTP_FORMAT.TEXT,
    name: "empty.txt",
    size: 0,
    modified: "20261224T170000",
    data: new Uint8Array(0),
    thumb: null,
  });

  const srcClient = new MtpClient();
  const dstClient = new MtpClient();
  await Promise.all([srcClient.connect(srcDev), dstClient.connect(dstDev)]);
  assert.equal(srcClient.isConnected, true);
  assert.equal(dstClient.isConnected, true);

  // 1. Stream 500B file (500 + 12 = 512B boundary -> must emit ZLP on dstDev)
  const zlpBefore = dstDev.zlpCount;
  const up1 = await dstClient.uploadFromStream(
    dstDev.storageId,
    1,
    { name: "zlp500.jpg", size: data500.byteLength },
    async (writeChunk) => {
      await srcClient.downloadObjectStream({ handle: 10, size: data500.byteLength }, writeChunk);
    }
  );
  assert.equal(dstDev.zlpCount, zlpBefore + 1);
  assert.deepEqual(dstDev.objects.get(up1.handle).data, data500);

  // 2. Stream 1.2MB multi-chunk file across devices
  let progressEvents = 0;
  let lastBytes = 0;
  const up2 = await dstClient.uploadFromStream(
    dstDev.storageId,
    1,
    {
      name: "trip_4k.mp4",
      size: dataBig.byteLength,
      onProgress: (done) => {
        progressEvents++;
        lastBytes = done;
      },
    },
    async (writeChunk) => {
      await srcClient.downloadObjectStream({ handle: 11, size: dataBig.byteLength }, writeChunk);
    }
  );
  assert.ok(progressEvents >= 3, "Expected multiple 512KB chunk progress updates");
  assert.equal(lastBytes, dataBig.byteLength);
  assert.deepEqual(dstDev.objects.get(up2.handle).data, dataBig);

  // 3. Stream 0B file
  const up3 = await dstClient.uploadFromStream(
    dstDev.storageId,
    1,
    { name: "empty.txt", size: 0 },
    async (writeChunk) => {
      await srcClient.downloadObjectStream({ handle: 12, size: 0 }, writeChunk);
    }
  );
  assert.equal(dstDev.objects.get(up3.handle).size, 0);

  // Disconnecting srcClient must leave dstClient fully operational
  await srcClient.disconnect();
  assert.equal(srcClient.isConnected, false);
  assert.equal(dstClient.isConnected, true);
  const dstItems = await dstClient.listFolder(dstDev.storageId, 1);
  assert.ok(dstItems.some((i) => i.name === "trip_4k.mp4"));

  await dstClient.disconnect();
});


