/**
 * app.js — Zero-dependency Symmetric Dual-Pane UI & Multi-Device Transfer Orchestrator.
 *
 * Supports:
 *  - Multiple simultaneous Android devices over WebUSB (each with its own MtpClient)
 *  - Symmetric Left & Right panes: either pane can display any connected Android
 *    device, Demo Mode, or a local folder (File System Access API)
 *  - Identical UI on both Android and Local panes: Grid & List views, lazy thumbnails,
 *    type filters, live search, sorting, breadcrumbs, preview lightbox, rename, delete
 *  - All 4 transfer directions: Android <-> Local, direct streaming Android <-> Android,
 *    and Local <-> Local, plus file manager & cross-pane Drag & Drop
 */

import {
  MtpClient,
  MtpError,
  ROOT_HANDLE,
  classifyMedia,
  formatBytes,
  formatDate,
  guessMimeType,
  hasInvalidMtpChars,
  sanitizeFilename,
} from "./mtp.js?v=3";

/* --------------------------------------------------------------------------
   SVG Icons (inline, zero external dependencies)
   -------------------------------------------------------------------------- */
const ICONS = {
  phoneHeader: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>`,
  localHeader: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>`,
  folder: `<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" opacity="0.9"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg>`,
  folderSm: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg>`,
  image: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  imageSm: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  video: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><polygon points="10 9 16 12 10 15 10 9" fill="currentColor"/></svg>`,
  videoSm: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><polygon points="10 9 16 12 10 15 10 9" fill="currentColor"/></svg>`,
  file: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
  fileSm: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
  check: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  playTiny: `<svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
};

const PANE_DRAG_MIME = "application/x-mtp-pane-transfer";
const PANE_IDS = ["left", "right"];

/* --------------------------------------------------------------------------
   Demo Mode Data Generator (procedural SVG data URLs, 100% offline)
   -------------------------------------------------------------------------- */
function makeDemoImage(label, c1, c2, shape = "hills") {
  const art =
    shape === "hills"
      ? `<circle cx="320" cy="86" r="32" fill="#fff7ed" opacity="0.88"/>
         <path d="M0 220 L110 120 L215 190 L315 105 L400 185 L400 300 L0 300 Z" fill="rgba(0,0,0,0.22)"/>
         <path d="M0 250 L145 170 L280 230 L400 160 L400 300 L0 300 Z" fill="rgba(0,0,0,0.34)"/>`
      : shape === "city"
      ? `<rect x="42" y="130" width="46" height="170" fill="rgba(0,0,0,0.28)"/>
         <rect x="102" y="90" width="60" height="210" fill="rgba(0,0,0,0.36)"/>
         <rect x="178" y="145" width="52" height="155" fill="rgba(0,0,0,0.26)"/>
         <rect x="246" y="75" width="58" height="225" fill="rgba(0,0,0,0.4)"/>
         <rect x="318" y="120" width="48" height="180" fill="rgba(0,0,0,0.28)"/>
         <circle cx="132" cy="120" r="3" fill="#fef08a"/><circle cx="272" cy="110" r="3" fill="#fef08a"/>
         <circle cx="272" cy="135" r="3" fill="#fef08a"/><circle cx="132" cy="150" r="3" fill="#fef08a"/>`
      : `<circle cx="200" cy="145" r="78" fill="rgba(255,255,255,0.18)"/>
         <circle cx="200" cy="145" r="46" fill="rgba(255,255,255,0.26)"/>
         <path d="M0 230 Q100 190 200 225 T400 215 L400 300 L0 300 Z" fill="rgba(0,0,0,0.28)"/>`;
  const safeLabel = String(label)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/>
    </linearGradient></defs>
    <rect width="400" height="300" fill="url(#g)"/>
    ${art}
    <text x="16" y="280" fill="rgba(255,255,255,0.88)" font-family="-apple-system,sans-serif" font-size="14" font-weight="600">${safeLabel}</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function createDemoFilesystem() {
  const now = Date.now();
  const h = 3600 * 1000;
  return {
    storages: [
      {
        storageId: 0x00010001,
        storageDescription: "Internal Shared Storage (Demo)",
        maxCapacity: 128 * 1024 * 1024 * 1024,
        freeSpaceInBytes: 74.6 * 1024 * 1024 * 1024,
      },
      {
        storageId: 0x00020001,
        storageDescription: "SD Card (Demo)",
        maxCapacity: 64 * 1024 * 1024 * 1024,
        freeSpaceInBytes: 41.2 * 1024 * 1024 * 1024,
      },
    ],
    nextHandle: 500,
    nodes: {
      [ROOT_HANDLE]: [
        { handle: 1, name: "DCIM", isFolder: true, kind: "folder", size: 0, modifiedAt: now - 2 * h, storageId: 0x00010001 },
        { handle: 2, name: "Pictures", isFolder: true, kind: "folder", size: 0, modifiedAt: now - 8 * h, storageId: 0x00010001 },
        { handle: 3, name: "Movies", isFolder: true, kind: "folder", size: 0, modifiedAt: now - 20 * h, storageId: 0x00010001 },
        { handle: 4, name: "Download", isFolder: true, kind: "folder", size: 0, modifiedAt: now - 30 * h, storageId: 0x00010001 },
      ],
      1: [
        { handle: 10, name: "Camera", isFolder: true, kind: "folder", size: 0, modifiedAt: now - 1 * h, storageId: 0x00010001 },
        { handle: 11, name: "Screenshots", isFolder: true, kind: "folder", size: 0, modifiedAt: now - 6 * h, storageId: 0x00010001 },
      ],
      10: [
        { handle: 101, name: "PXL_20261224_101522.jpg", isFolder: false, kind: "image", size: 4_820_114, modifiedAt: now - 1 * h, thumbUrl: makeDemoImage("Kamakura Sea", "#0f766e", "#1e3a5f", "wave") },
        { handle: 102, name: "PXL_20261224_114809.jpg", isFolder: false, kind: "image", size: 5_340_921, modifiedAt: now - 3 * h, thumbUrl: makeDemoImage("Mt. Fuji Morning", "#3b82f6", "#0f766e", "hills") },
        { handle: 103, name: "PXL_20261223_182041.mp4", isFolder: false, kind: "video", size: 184_220_512, modifiedAt: now - 12 * h, thumbUrl: makeDemoImage("Tokyo Sunset 4K", "#ea580c", "#1f2937", "city") },
        { handle: 104, name: "PXL_20261223_160512.jpg", isFolder: false, kind: "image", size: 3_918_440, modifiedAt: now - 16 * h, thumbUrl: makeDemoImage("Autumn Park", "#b45309", "#78350f", "hills") },
        { handle: 105, name: "PXL_20261222_210344.mp4", isFolder: false, kind: "video", size: 528_410_880, modifiedAt: now - 28 * h, thumbUrl: makeDemoImage("Night Harbor", "#0f172a", "#0f766e", "city") },
        { handle: 106, name: "PXL_20261222_093108.jpg", isFolder: false, kind: "image", size: 4_120_330, modifiedAt: now - 36 * h, thumbUrl: makeDemoImage("Coastal Road", "#0284c7", "#065f46", "wave") },
        { handle: 107, name: "IMG_20261221_140019.heic", isFolder: false, kind: "image", size: 2_610_220, modifiedAt: now - 48 * h, thumbUrl: makeDemoImage("Cafe Window", "#78716c", "#292524", "hills") },
        { handle: 108, name: "PXL_20261220_195510.mp4", isFolder: false, kind: "video", size: 4_420_000_000, modifiedAt: now - 72 * h, thumbUrl: makeDemoImage("Concert Full (>4GB)", "#1e293b", "#0f766e", "city") },
      ],
      11: [
        { handle: 111, name: "Screenshot_20261224-0912.png", isFolder: false, kind: "image", size: 682_400, modifiedAt: now - 4 * h, thumbUrl: makeDemoImage("Map Route", "#334155", "#0f766e", "city") },
        { handle: 112, name: "Screenshot_20261223-2201.png", isFolder: false, kind: "image", size: 410_120, modifiedAt: now - 18 * h, thumbUrl: makeDemoImage("Receipt Note", "#475569", "#1e293b", "wave") },
      ],
      2: [
        { handle: 201, name: "Edited_01.jpg", isFolder: false, kind: "image", size: 2_980_000, modifiedAt: now - 10 * h, thumbUrl: makeDemoImage("Edited Shot", "#0d9488", "#115e59", "wave") },
      ],
      3: [
        { handle: 301, name: "Travel_Clip.mp4", isFolder: false, kind: "video", size: 96_500_000, modifiedAt: now - 40 * h, thumbUrl: makeDemoImage("Travel Reel", "#c2410c", "#1e293b", "hills") },
      ],
      4: [
        { handle: 401, name: "notes.txt", isFolder: false, kind: "other", size: 12_400, modifiedAt: now - 5 * h },
      ],
    },
    sdRoot: [
      { handle: 901, name: "Backup_Photos", isFolder: true, kind: "folder", size: 0, modifiedAt: now - 100 * h, storageId: 0x00020001 },
    ],
  };
}

/* --------------------------------------------------------------------------
   App & Pane State
   -------------------------------------------------------------------------- */
function createPaneState(id, defaultSourceType) {
  return {
    id,
    sourceType: defaultSourceType, // "android" | "local"
    deviceId: null,
    storageId: null,
    androidPath: [{ handle: ROOT_HANDLE, name: "Root" }],
    localRootHandle: null,
    localPath: [], // [{ name, handle }]
    items: [], // normalized PaneItem[]
    selected: new Set(), // Set<string> (item.key)
    lastIndex: null,
    filter: "all", // "all" | "image" | "video" | "folder"
    search: "",
    sort: "name", // "name" | "date" | "size" | "type"
    view: "grid", // "grid" | "list"
    localThumbCache: new Map(), // key -> objectURL
    thumbToken: 0,
  };
}

const state = {
  devices: new Map(), // deviceId -> DeviceRecord
  deviceSeq: 1,
  connecting: false,
  connectingPaneId: null,
  connectAbort: null,
  connectingClient: null,
  sendZlp: true,

  panes: {
    left: createPaneState("left", "android"),
    right: createPaneState("right", "local"),
  },
  activePaneId: "left",
  uploadTargetPaneId: "left",

  // Transfer queue
  transfers: [],
  transferRunning: false,
  stopRequested: false,
  dockOpen: false,
  dockTab: "queue", // "queue" | "logs"

  // Logs
  logs: [],

  // Preview modal
  previewPaneId: "left",
  previewItems: [],
  previewIndex: -1,
  previewObjectUrl: null,
};

/* --------------------------------------------------------------------------
   DOM Helpers & Element Maps
   -------------------------------------------------------------------------- */
const $ = (id) => document.getElementById(id);

function buildPaneEls(p) {
  return {
    pane: $(`pane-${p}`),
    sourceIcon: $(`${p}-source-icon`),
    sourceSelect: $(`${p}-source-select`),
    storageSelect: $(`${p}-storage-select`),
    capacityWrap: $(`${p}-capacity-wrap`),
    capacityFill: $(`${p}-capacity-fill`),
    capacityText: $(`${p}-capacity-text`),
    btnChooseFolder: $(`btn-${p}-choose-folder`),
    btnNewFolder: $(`btn-${p}-new-folder`),
    btnRefresh: $(`btn-${p}-refresh`),
    toolbar: $(`${p}-toolbar`),
    btnUp: $(`btn-${p}-up`),
    breadcrumbs: $(`${p}-breadcrumbs`),
    btnUploadFiles: $(`btn-${p}-upload-files`),
    filterBar: $(`${p}-filter-bar`),
    search: $(`${p}-search`),
    sort: $(`${p}-sort`),
    btnViewGrid: $(`btn-${p}-view-grid`),
    btnViewList: $(`btn-${p}-view-list`),
    loading: $(`${p}-loading`),
    loadingText: $(`${p}-loading-text`),
    btnCancelConnect: $(`btn-${p}-cancel-connect`),
    body: $(`${p}-body`),
    empty: $(`${p}-empty`),
    emptyAndroid: $(`${p}-empty-android`),
    emptyLocal: $(`${p}-empty-local`),
    btnConnectEmpty: $(`btn-${p}-connect-empty`),
    btnDemoStart: $(`btn-${p}-demo-start`),
    btnOpenLocalAlt: $(`btn-${p}-open-local-alt`),
    btnPickLocal: $(`btn-${p}-pick-local`),
    btnConnectLocalAlt: $(`btn-${p}-connect-local-alt`),
    btnSendFiles: $(`btn-${p}-send-files`),
    btnSendFolder: $(`btn-${p}-send-folder`),
    files: $(`${p}-files`),
    selectionBar: $(`${p}-selection-bar`),
    selectionText: $(`${p}-selection-text`),
    btnCopy: $(`btn-${p}-copy`),
    btnPreview: $(`btn-${p}-preview`),
    btnRename: $(`btn-${p}-rename`),
    btnDelete: $(`btn-${p}-delete`),
    btnClear: $(`btn-${p}-clear`),
  };
}

const paneEls = {
  left: buildPaneEls("left"),
  right: buildPaneEls("right"),
};

const els = {
  deviceChips: $("device-chips"),
  btnConnect: $("btn-connect"),
  btnConnectLabel: $("btn-connect-label"),
  btnEnvDemo: $("btn-env-demo"),
  btnTheme: $("btn-theme"),
  iconMoon: $("icon-moon"),
  iconSun: $("icon-sun"),
  btnGuide: $("btn-guide"),
  envBanner: $("env-banner"),
  envBannerMsg: $("env-banner-msg"),

  tabLeft: $("tab-left"),
  tabRight: $("tab-right"),
  btnBridgeLR: $("btn-bridge-lr"),
  btnBridgeSwap: $("btn-bridge-swap"),
  btnBridgeRL: $("btn-bridge-rl"),

  dockHeader: $("dock-header"),
  dockTabQueue: $("dock-tab-queue"),
  dockTabLogs: $("dock-tab-logs"),
  queueCount: $("queue-count"),
  logCount: $("log-count"),
  dockStatusText: $("dock-status-text"),
  dockMiniWrap: $("dock-mini-wrap"),
  dockMiniFill: $("dock-mini-fill"),
  dockSpeedText: $("dock-speed-text"),
  btnStopQueue: $("btn-stop-queue"),
  btnToggleDock: $("btn-toggle-dock"),
  dockChevron: $("dock-chevron"),
  dockBody: $("dock-body"),
  panelQueue: $("panel-queue"),
  panelLogs: $("panel-logs"),
  chkZlp: $("chk-zlp"),
  btnCopyLogs: $("btn-copy-logs"),
  btnClearLogs: $("btn-clear-logs"),
  logList: $("log-list"),

  inputUploadFiles: $("input-upload-files"),
  inputUploadFolder: $("input-upload-folder"),

  modalGuide: $("modal-guide"),
  btnCopyIoreg: $("btn-copy-ioreg"),
  btnConnectAll: $("btn-connect-all"),
  modalPreview: $("modal-preview"),
  previewTitle: $("modal-preview-title"),
  previewStage: $("preview-stage"),
  previewMeta: $("preview-meta"),
  btnPreviewPrev: $("btn-preview-prev"),
  btnPreviewNext: $("btn-preview-next"),
  btnPreviewSave: $("btn-preview-save"),

  modalDialog: $("modal-dialog"),
  dialogTitle: $("modal-dialog-title"),
  dialogMsg: $("modal-dialog-msg"),
  dialogInputWrap: $("modal-dialog-input-wrap"),
  dialogInputLabel: $("modal-dialog-input-label"),
  dialogInput: $("modal-dialog-input"),
  dialogApplyAllWrap: $("modal-dialog-apply-all-wrap"),
  dialogApplyAll: $("modal-dialog-apply-all"),
  dialogFooter: $("modal-dialog-footer"),
  btnDialogClose: $("btn-dialog-close"),

  toastContainer: $("toast-container"),
};

/* --------------------------------------------------------------------------
   Pane Helpers
   -------------------------------------------------------------------------- */
function otherPaneId(paneId) {
  return paneId === "left" ? "right" : "left";
}

function getPaneDevice(pane) {
  if (pane.sourceType !== "android" || !pane.deviceId) return null;
  return state.devices.get(pane.deviceId) || null;
}

function isPaneReady(pane) {
  if (pane.sourceType === "android") {
    return Boolean(getPaneDevice(pane));
  }
  return Boolean(pane.localRootHandle);
}

function currentAndroidHandle(pane) {
  return pane.androidPath[pane.androidPath.length - 1]?.handle ?? ROOT_HANDLE;
}

function currentLocalDirHandle(pane) {
  return pane.localPath[pane.localPath.length - 1]?.handle || pane.localRootHandle;
}

function paneShortLabel(pane) {
  if (pane.sourceType === "android") {
    const dev = getPaneDevice(pane);
    return dev ? dev.name : "Android";
  }
  return pane.localRootHandle ? pane.localRootHandle.name : "Local";
}

function normalizeAndroidItem(raw) {
  return {
    key: String(raw.handle),
    handle: raw.handle,
    storageId: raw.storageId ?? null,
    fsHandle: null,
    name: raw.name,
    isFolder: Boolean(raw.isFolder),
    kind: raw.kind || (raw.isFolder ? "folder" : classifyMedia(raw.name, raw.format || 0)),
    size: raw.size || 0,
    modifiedAt: raw.modifiedAt || null,
    thumbUrl: raw.thumbUrl || null,
  };
}

function normalizeLocalItem({ name, handle, isFolder, size, modifiedAt }) {
  return {
    key: name,
    handle: null,
    storageId: null,
    fsHandle: handle,
    name,
    isFolder,
    kind: isFolder ? "folder" : classifyMedia(name, 0),
    size: size || 0,
    modifiedAt: modifiedAt || null,
    thumbUrl: null,
  };
}

function clearLocalThumbCache(pane) {
  for (const url of pane.localThumbCache.values()) {
    if (url.startsWith("blob:")) URL.revokeObjectURL(url);
  }
  pane.localThumbCache.clear();
}

function clearDeviceThumbCache(dev) {
  if (!dev?.thumbCache) return;
  for (const url of dev.thumbCache.values()) {
    if (url.startsWith("blob:")) URL.revokeObjectURL(url);
  }
  dev.thumbCache.clear();
}

function setPaneLoading(paneId, loading, text = "Loading...", { cancelable = false } = {}) {
  const pe = paneEls[paneId];
  pe.loading.classList.toggle("hidden", !loading);
  pe.loadingText.textContent = text;
  pe.btnCancelConnect.classList.toggle("hidden", !loading || !cancelable);
}

/* --------------------------------------------------------------------------
   Toasts, Logging, Theme, Modals
   -------------------------------------------------------------------------- */
function showToast(msg, type = "info", duration = 3600) {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  els.toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.2s ease";
    setTimeout(() => el.remove(), 220);
  }, duration);
}

function addLog(level, msg, data = null) {
  const now = new Date();
  const ts = now.toTimeString().slice(0, 8);
  const full = data ? `${msg} (${String(data)})` : msg;
  state.logs.push({ ts, level, msg: full });
  if (state.logs.length > 400) state.logs.shift();
  els.logCount.textContent = String(state.logs.length);
  renderLogs();
}

function renderLogs() {
  if (els.dockBody.classList.contains("hidden") || state.dockTab !== "logs") return;
  const frag = document.createDocumentFragment();
  for (const l of state.logs) {
    const row = document.createElement("div");
    row.className = `log-row ${l.level}`;
    const t = document.createElement("span");
    t.className = "log-time";
    t.textContent = l.ts;
    const m = document.createElement("span");
    m.className = "log-msg";
    m.textContent = l.msg;
    row.append(t, m);
    frag.appendChild(row);
  }
  els.logList.replaceChildren(frag);
  els.logList.scrollTop = els.logList.scrollHeight;
}

function setTheme(theme) {
  if (theme === "dark") {
    document.documentElement.setAttribute("data-theme", "dark");
    els.iconMoon.classList.add("hidden");
    els.iconSun.classList.remove("hidden");
  } else {
    document.documentElement.removeAttribute("data-theme");
    els.iconMoon.classList.remove("hidden");
    els.iconSun.classList.add("hidden");
  }
  try {
    localStorage.setItem("mtp-theme", theme);
  } catch {
    // ignore storage errors
  }
}

function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem("mtp-theme");
  } catch {
    // ignore
  }
  if (saved) setTheme(saved);
  else if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) setTheme("dark");
}

function openModal(id) {
  const el = $(id);
  if (el) el.classList.remove("hidden");
}

function closeModal(id) {
  const el = $(id);
  if (el) el.classList.add("hidden");
  if (id === "modal-preview" && state.previewObjectUrl) {
    URL.revokeObjectURL(state.previewObjectUrl);
    state.previewObjectUrl = null;
    els.previewStage.replaceChildren();
  }
}

function showDialog({
  title,
  message,
  input = null,
  buttons = [],
  showApplyAll = false,
}) {
  return new Promise((resolve) => {
    els.dialogTitle.textContent = title;
    els.dialogMsg.textContent = message;
    els.dialogApplyAll.checked = false;
    els.dialogApplyAllWrap.classList.toggle("hidden", !showApplyAll);

    if (input) {
      els.dialogInputWrap.classList.remove("hidden");
      els.dialogInputLabel.textContent = input.label || "Name";
      els.dialogInput.value = input.value || "";
      els.dialogInput.placeholder = input.placeholder || "";
    } else {
      els.dialogInputWrap.classList.add("hidden");
    }

    const done = (val) => {
      els.modalDialog.classList.add("hidden");
      els.btnDialogClose.onclick = null;
      els.dialogInput.onkeydown = null;
      resolve({
        action: val,
        value: els.dialogInput.value.trim(),
        applyAll: els.dialogApplyAll.checked,
      });
    };

    els.dialogFooter.replaceChildren();
    for (const b of buttons) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `btn btn-sm ${b.variant === "primary" ? "btn-primary" : b.variant === "danger" ? "btn-danger" : ""}`;
      btn.textContent = b.label;
      btn.onclick = () => done(b.value);
      els.dialogFooter.appendChild(btn);
    }

    els.btnDialogClose.onclick = () => done(null);
    els.dialogInput.onkeydown = (e) => {
      if (e.key === "Enter") {
        const primary = buttons.find((b) => b.variant === "primary");
        if (primary) done(primary.value);
      } else if (e.key === "Escape") {
        done(null);
      }
    };

    els.modalDialog.classList.remove("hidden");
    if (input) {
      setTimeout(() => {
        els.dialogInput.focus();
        const dot = els.dialogInput.value.lastIndexOf(".");
        if (dot > 0) els.dialogInput.setSelectionRange(0, dot);
        else els.dialogInput.select();
      }, 30);
    }
  });
}

/* --------------------------------------------------------------------------
   Environment Detection
   -------------------------------------------------------------------------- */
function checkEnvironment() {
  const isSecure = window.isSecureContext;
  const hasWebUsb = "usb" in navigator;
  const isWindows = /Windows/i.test(navigator.userAgent);
  const hasFsa = "showDirectoryPicker" in window;

  if (!isSecure) {
    els.envBanner.classList.remove("hidden");
    els.envBannerMsg.textContent =
      "WebUSB requires opening this page over https:// or http://localhost.";
  } else if (!hasWebUsb) {
    els.envBanner.classList.remove("hidden");
    els.envBannerMsg.textContent =
      "This browser does not support WebUSB. Please use Chrome (desktop or Android), Edge, or Opera on macOS, Linux, ChromeOS, or Android (you can still try the UI in Demo Mode).";
  } else if (isWindows) {
    els.envBanner.classList.remove("hidden");
    els.envBannerMsg.textContent =
      "On Windows, the built-in MTP driver claims the device, so WebUSB is blocked unless replaced with WinUSB.";
  }

  if (!hasFsa) {
    for (const p of PANE_IDS) {
      paneEls[p].btnChooseFolder.title =
        "This browser does not support the File System Access API (falling back to downloads and file picker).";
    }
  }

  addLog("info", `Environment check: secure=${isSecure}, WebUSB=${hasWebUsb}, FSA=${hasFsa}`);
}

/* --------------------------------------------------------------------------
   Header Device Chips & Multi-Device Management
   -------------------------------------------------------------------------- */
function pickAutoTargetPaneForNewDevice(preferredPaneId = null) {
  if (preferredPaneId && PANE_IDS.includes(preferredPaneId)) {
    return preferredPaneId;
  }
  if (!isPaneReady(state.panes.left)) return "left";
  if (!isPaneReady(state.panes.right)) return "right";
  // If right is Local and left is already an Android device, put the 2nd Android on right
  if (state.panes.left.sourceType === "android" && state.panes.right.sourceType === "local") {
    return "right";
  }
  return "left";
}

function makeUniqueDeviceName(baseName, serial) {
  const existingNames = new Set([...state.devices.values()].map((d) => d.name));
  if (!existingNames.has(baseName)) return baseName;
  if (serial && serial.length >= 4) {
    const suffix = serial.slice(-4);
    const cand = `${baseName} (${suffix})`;
    if (!existingNames.has(cand)) return cand;
  }
  let idx = 2;
  while (existingNames.has(`${baseName} #${idx}`)) idx++;
  return `${baseName} #${idx}`;
}

function renderHeaderDevices() {
  const frag = document.createDocumentFragment();

  if (state.connecting) {
    const pill = document.createElement("div");
    pill.className = "status-pill connecting";
    pill.innerHTML = `<span class="status-dot"></span><span>Connecting...</span>`;
    frag.appendChild(pill);
  }

  for (const dev of state.devices.values()) {
    const chip = document.createElement("div");
    chip.className = `device-chip ${dev.type === "demo" ? "demo" : ""}`;
    chip.title = `${dev.name}${dev.serial ? ` (SN: ${dev.serial})` : ""} — click to focus in a pane`;

    const dot = document.createElement("span");
    dot.className = "status-dot";
    const label = document.createElement("span");
    label.className = "device-chip-name";
    label.textContent = dev.name;

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "device-chip-close";
    closeBtn.title = `Disconnect ${dev.name}`;
    closeBtn.setAttribute("aria-label", `Disconnect ${dev.name}`);
    closeBtn.textContent = "×";
    closeBtn.onclick = (e) => {
      e.stopPropagation();
      disconnectDevice(dev.id);
    };

    chip.onclick = () => {
      const shown = PANE_IDS.find((id) => state.panes[id].sourceType === "android" && state.panes[id].deviceId === dev.id);
      if (shown) {
        state.activePaneId = shown;
        showToast(`${dev.name} is open in the ${shown === "left" ? "Left" : "Right"} pane`, "info", 2000);
      } else {
        const target = pickAutoTargetPaneForNewDevice();
        assignDeviceToPane(state.panes[target], dev.id);
      }
    };

    chip.append(dot, label, closeBtn);
    frag.appendChild(chip);
  }

  if (state.devices.size === 0 && !state.connecting) {
    const pill = document.createElement("div");
    pill.className = "status-pill";
    pill.innerHTML = `<span class="status-dot"></span><span>No devices</span>`;
    frag.appendChild(pill);
  }

  els.deviceChips.replaceChildren(frag);

  if (state.connecting) {
    els.btnConnectLabel.textContent = "Cancel";
    els.btnConnect.classList.remove("btn-primary");
  } else {
    els.btnConnectLabel.textContent =
      state.devices.size > 0 ? "Add Android" : "Connect Android";
    els.btnConnect.classList.add("btn-primary");
  }

  for (const p of PANE_IDS) {
    paneEls[p].btnConnectEmpty.disabled = state.connecting;
    paneEls[p].btnConnectLocalAlt.disabled = state.connecting;
  }
}

function cancelPendingConnect() {
  if (state.connectAbort && !state.connectAbort.signal.aborted) {
    const err = new MtpError("Connection cancelled.");
    err.cancelled = true;
    state.connectAbort.abort(err);
  }
  if (state.connectingClient) {
    state.connectingClient.cancelConnect();
  }
}

async function connectUsb({ showAll = false, targetPaneId = null } = {}) {
  if (state.connecting) return;

  let usbDevice;
  try {
    usbDevice = await MtpClient.requestDevice({ showAll });
  } catch (err) {
    if (err?.name === "NotFoundError") return; // user dismissed chooser
    addLog("error", `USB picker error: ${err.message}`);
    showToast(err.message, "error", 5000);
    return;
  }

  // Prevent opening the exact same physical USB device twice
  const already = [...state.devices.values()].find(
    (d) =>
      d.type === "usb" &&
      (d.client?.device === usbDevice ||
        (usbDevice.serialNumber && d.serial && d.serial === usbDevice.serialNumber))
  );
  if (already) {
    const target = targetPaneId || pickAutoTargetPaneForNewDevice();
    await assignDeviceToPane(state.panes[target], already.id);
    showToast(`${already.name} is already connected`, "info");
    return;
  }

  const paneId = pickAutoTargetPaneForNewDevice(targetPaneId);
  const ac = new AbortController();
  const client = new MtpClient({
    onLog: (entry) => addLog(entry.level, entry.msg, entry.data),
  });
  client.sendZlp = state.sendZlp;

  state.connecting = true;
  state.connectingPaneId = paneId;
  state.connectAbort = ac;
  state.connectingClient = client;
  renderHeaderDevices();
  setPaneLoading(paneId, true, "Connecting to Android device...", { cancelable: true });

  try {
    const info = await client.connect(usbDevice, {
      timeoutMs: 10000,
      signal: ac.signal,
      onStatus: (msg) => setPaneLoading(paneId, true, msg, { cancelable: true }),
    });

    setPaneLoading(paneId, true, "Loading storage...", { cancelable: true });
    const storages = await client.listStorages({
      timeoutMs: 10000,
      signal: ac.signal,
    });
    if (storages.length === 0) {
      throw new MtpError(
        "No storage found. Unlock your Android screen and toggle USB mode to Charging, then back to File Transfer (MTP)."
      );
    }

    const baseName =
      [info?.manufacturer, info?.model].filter(Boolean).join(" ") ||
      usbDevice.productName ||
      "Android Device";
    const name = makeUniqueDeviceName(baseName, usbDevice.serialNumber || "");
    const devId = `usb:${usbDevice.serialNumber || `${usbDevice.vendorId.toString(16)}_${usbDevice.productId.toString(16)}_${state.deviceSeq++}`}`;

    const record = {
      id: devId,
      type: "usb",
      name,
      serial: usbDevice.serialNumber || "",
      vendorId: usbDevice.vendorId,
      productId: usbDevice.productId,
      client,
      demo: null,
      storages,
      thumbCache: new Map(),
      busyTransfer: false,
    };
    state.devices.set(devId, record);

    state.connecting = false;
    state.connectingPaneId = null;
    state.connectAbort = null;
    state.connectingClient = null;
    setPaneLoading(paneId, false);
    renderHeaderDevices();
    updateAllPaneSourceSelects();

    await assignDeviceToPane(state.panes[paneId], devId);
    showToast(`Connected to ${name}`, "ok");
  } catch (err) {
    await client.disconnect().catch(() => {});
    if (err?.cancelled) {
      addLog("warn", "Connection cancelled by user");
      showToast("Connection cancelled", "warn");
    } else {
      addLog("error", `Connection error: ${err.message}`, err.details);
      showToast(err.message, "error", 7000);
      setDockTab("logs");
    }
  } finally {
    state.connecting = false;
    state.connectingPaneId = null;
    state.connectAbort = null;
    state.connectingClient = null;
    setPaneLoading(paneId, false);
    renderHeaderDevices();
    updateAllPaneChrome();
  }
}

async function startDemoMode(targetPaneId = null) {
  let demoDev = state.devices.get("demo");
  if (!demoDev) {
    const demoFs = createDemoFilesystem();
    demoDev = {
      id: "demo",
      type: "demo",
      name: "Pixel 9 Pro (Demo)",
      serial: "DEMO",
      client: null,
      demo: demoFs,
      storages: demoFs.storages,
      thumbCache: new Map(),
      busyTransfer: false,
    };
    state.devices.set("demo", demoDev);
    addLog("ok", "Started Demo Mode (showing sample photos and videos)");
  }
  const paneId = pickAutoTargetPaneForNewDevice(targetPaneId);
  renderHeaderDevices();
  updateAllPaneSourceSelects();
  await assignDeviceToPane(state.panes[paneId], "demo");
}

async function disconnectDevice(deviceId) {
  const dev = state.devices.get(deviceId);
  if (!dev) return;
  clearDeviceThumbCache(dev);
  state.devices.delete(deviceId);

  if (dev.type === "usb" && dev.client) {
    await dev.client.disconnect().catch(() => {});
  } else {
    addLog("info", `Exited ${dev.name}`);
  }

  const remaining = [...state.devices.keys()];
  for (const p of PANE_IDS) {
    const pane = state.panes[p];
    if (pane.sourceType === "android" && pane.deviceId === deviceId) {
      pane.thumbToken++;
      pane.deviceId = null;
      pane.storageId = null;
      pane.items = [];
      pane.selected.clear();
      pane.lastIndex = null;
      pane.androidPath = [{ handle: ROOT_HANDLE, name: "Root" }];
      // If another device is still connected and not already shown in the opposite pane, leave unassigned cleanly
      if (remaining.length === 0) {
        pane.sourceType = "android";
      }
    }
  }

  renderHeaderDevices();
  updateAllPaneChrome();
}

async function assignDeviceToPane(pane, deviceId) {
  const dev = state.devices.get(deviceId);
  if (!dev) return;
  pane.thumbToken++;
  pane.sourceType = "android";
  pane.deviceId = dev.id;
  pane.storageId = dev.storages[0]?.storageId ?? null;
  pane.androidPath = [
    {
      handle: ROOT_HANDLE,
      name: dev.storages[0]?.storageDescription || "Root",
    },
  ];
  pane.filter = "all";
  pane.search = "";
  paneEls[pane.id].search.value = "";
  updatePaneFilterChips(pane);
  updateAllPaneChrome();
  await loadPaneFolder(pane);
}

async function switchPaneToLocal(pane, { promptPicker = false } = {}) {
  pane.thumbToken++;
  pane.sourceType = "local";
  if (promptPicker || !pane.localRootHandle) {
    if (promptPicker) {
      const picked = await pickLocalFolderForPane(pane);
      if (!picked && !pane.localRootHandle) {
        updateAllPaneChrome();
      }
      return;
    }
  }
  updateAllPaneChrome();
  if (pane.localRootHandle) {
    await loadPaneFolder(pane);
  }
}

async function swapPanes() {
  const left = state.panes.left;
  const right = state.panes.right;
  const fields = [
    "sourceType",
    "deviceId",
    "storageId",
    "androidPath",
    "localRootHandle",
    "localPath",
    "items",
    "selected",
    "lastIndex",
    "filter",
    "search",
    "sort",
    "view",
    "localThumbCache",
  ];
  left.thumbToken++;
  right.thumbToken++;
  for (const f of fields) {
    const tmp = left[f];
    left[f] = right[f];
    right[f] = tmp;
  }
  for (const p of PANE_IDS) {
    const pane = state.panes[p];
    paneEls[p].search.value = pane.search;
    paneEls[p].sort.value = pane.sort;
    paneEls[p].btnViewGrid.classList.toggle("active", pane.view === "grid");
    paneEls[p].btnViewList.classList.toggle("active", pane.view === "list");
    updatePaneFilterChips(pane);
  }
  updateAllPaneChrome();
  for (const p of PANE_IDS) {
    const pane = state.panes[p];
    if (isPaneReady(pane)) {
      renderPaneBreadcrumbs(pane);
      renderPaneFiles(pane);
    }
  }
  showToast("Swapped Left and Right panes", "info", 1800);
}

/* --------------------------------------------------------------------------
   Pane Chrome, Source Dropdown & Storage Indicators
   -------------------------------------------------------------------------- */
function renderPaneSourceSelect(pane) {
  const select = paneEls[pane.id].sourceSelect;
  select.replaceChildren();

  const devGroup = document.createElement("optgroup");
  devGroup.label = "Android Devices";
  if (state.devices.size === 0) {
    const opt = document.createElement("option");
    opt.value = "unassigned_android";
    opt.textContent = "Android (Disconnected)";
    devGroup.appendChild(opt);
  } else {
    for (const dev of state.devices.values()) {
      const opt = document.createElement("option");
      opt.value = `dev:${dev.id}`;
      opt.textContent = dev.name;
      devGroup.appendChild(opt);
    }
    if (pane.sourceType === "android" && !pane.deviceId) {
      const opt = document.createElement("option");
      opt.value = "unassigned_android";
      opt.textContent = "Select Android Device...";
      devGroup.appendChild(opt);
    }
  }
  select.appendChild(devGroup);

  const localGroup = document.createElement("optgroup");
  localGroup.label = "This Computer";
  const localOpt = document.createElement("option");
  localOpt.value = "local";
  localOpt.textContent = pane.localRootHandle
    ? `Local: ${pane.localRootHandle.name}`
    : "Local Folder";
  localGroup.appendChild(localOpt);
  select.appendChild(localGroup);

  const actGroup = document.createElement("optgroup");
  actGroup.label = "Actions";
  const actConnect = document.createElement("option");
  actConnect.value = "__connect_android__";
  actConnect.textContent = "+ Connect Android Device...";
  actGroup.appendChild(actConnect);

  const actLocal = document.createElement("option");
  actLocal.value = "__open_local_folder__";
  actLocal.textContent = "Open Local Folder...";
  actGroup.appendChild(actLocal);

  if (!state.devices.has("demo")) {
    const actDemo = document.createElement("option");
    actDemo.value = "__start_demo__";
    actDemo.textContent = "Try Demo Mode";
    actGroup.appendChild(actDemo);
  }
  select.appendChild(actGroup);

  if (pane.sourceType === "local") {
    select.value = "local";
  } else if (pane.deviceId && state.devices.has(pane.deviceId)) {
    select.value = `dev:${pane.deviceId}`;
  } else {
    select.value = "unassigned_android";
  }
}

function updateAllPaneSourceSelects() {
  for (const p of PANE_IDS) {
    renderPaneSourceSelect(state.panes[p]);
  }
}

function renderPaneStorages(pane) {
  const pe = paneEls[pane.id];
  const dev = getPaneDevice(pane);
  if (!dev || dev.storages.length === 0) {
    pe.storageSelect.classList.add("hidden");
    pe.capacityWrap.classList.add("hidden");
    return;
  }

  pe.storageSelect.replaceChildren();
  for (const s of dev.storages) {
    const opt = document.createElement("option");
    opt.value = String(s.storageId);
    opt.textContent = s.storageDescription;
    if (s.storageId === pane.storageId) opt.selected = true;
    pe.storageSelect.appendChild(opt);
  }
  pe.storageSelect.classList.remove("hidden");

  const active = dev.storages.find((s) => s.storageId === pane.storageId);
  if (active && active.maxCapacity > 0) {
    const used = Math.max(0, active.maxCapacity - active.freeSpaceInBytes);
    const pct = Math.min(100, Math.round((used / active.maxCapacity) * 100));
    pe.capacityWrap.classList.remove("hidden");
    pe.capacityFill.style.width = `${pct}%`;
    pe.capacityText.textContent = `${formatBytes(active.freeSpaceInBytes)} free / ${formatBytes(active.maxCapacity)}`;
  } else {
    pe.capacityWrap.classList.add("hidden");
  }
}

function updatePaneChrome(pane) {
  const pe = paneEls[pane.id];
  const ready = isPaneReady(pane);
  const isAndroid = pane.sourceType === "android";

  renderPaneSourceSelect(pane);
  renderPaneStorages(pane);

  pe.sourceIcon.innerHTML = isAndroid ? ICONS.phoneHeader : ICONS.localHeader;
  pe.sourceIcon.classList.toggle("local", !isAndroid);

  pe.btnChooseFolder.classList.toggle("hidden", isAndroid);
  pe.btnNewFolder.disabled = !ready;
  pe.btnRefresh.disabled = !ready;

  pe.toolbar.classList.toggle("hidden", !ready);
  pe.btnUploadFiles.classList.toggle("hidden", !isAndroid || !ready);
  pe.filterBar.classList.toggle("hidden", !ready);

  pe.empty.classList.toggle("hidden", ready);
  if (!ready) {
    pe.emptyAndroid.classList.toggle("hidden", !isAndroid);
    pe.emptyLocal.classList.toggle("hidden", isAndroid);
  }
  pe.files.classList.toggle("hidden", !ready);

  const dropTarget = paneShortLabel(pane);
  pe.pane.dataset.dropLabel = ready
    ? `Drop to copy to ${dropTarget}`
    : isAndroid
    ? "Connect an Android device to drop files here"
    : "Drop to copy files";

  // Mobile tab labels
  els.tabLeft.textContent = `Left · ${paneShortLabel(state.panes.left)}`;
  els.tabRight.textContent = `Right · ${paneShortLabel(state.panes.right)}`;
}

function updateAllPaneChrome() {
  for (const p of PANE_IDS) {
    updatePaneChrome(state.panes[p]);
  }
  updateSelectionUI();
}

/* --------------------------------------------------------------------------
   Local Folder Picker (per Pane)
   -------------------------------------------------------------------------- */
async function pickLocalFolderForPane(pane) {
  if (!("showDirectoryPicker" in window)) {
    showToast(
      'This browser does not support picking a local folder directly. Use "Send Files" instead.',
      "warn",
      5000
    );
    return null;
  }
  try {
    const dir = await window.showDirectoryPicker({ mode: "readwrite" });
    pane.sourceType = "local";
    pane.localRootHandle = dir;
    pane.localPath = [{ name: dir.name, handle: dir }];
    pane.filter = "all";
    pane.search = "";
    paneEls[pane.id].search.value = "";
    updatePaneFilterChips(pane);
    updateAllPaneChrome();
    await loadPaneFolder(pane);
    addLog("ok", `Opened local folder in ${pane.id} pane: ${dir.name}`);
    return dir;
  } catch (err) {
    if (err?.name === "AbortError") return null;
    if (err?.name === "SecurityError") {
      showToast(
        "Chrome blocks selecting Desktop, Documents, or Downloads directly. Choose a subfolder inside one.",
        "warn",
        6000
      );
      return null;
    }
    showToast(`Could not open folder: ${err.message}`, "error");
    return null;
  }
}

/* --------------------------------------------------------------------------
   Unified Folder Loader & Lazy Thumbnails (Android USB, Demo, AND Local!)
   -------------------------------------------------------------------------- */
async function loadPaneFolder(pane) {
  pane.thumbToken++;
  pane.selected.clear();
  pane.lastIndex = null;
  renderPaneBreadcrumbs(pane);

  if (pane.sourceType === "local") {
    const dir = currentLocalDirHandle(pane);
    if (!dir) return;
    clearLocalThumbCache(pane);
    setPaneLoading(pane.id, true, "Loading local folder...");
    try {
      const entries = [];
      for await (const [name, handle] of dir.entries()) {
        if (name.startsWith(".")) continue; // hide dotfiles
        const isFolder = handle.kind === "directory";
        let size = 0;
        let modifiedAt = null;
        if (!isFolder) {
          try {
            const f = await handle.getFile();
            size = f.size;
            modifiedAt = f.lastModified;
          } catch {
            // ignore unreadable file metadata
          }
        }
        entries.push(normalizeLocalItem({ name, handle, isFolder, size, modifiedAt }));
      }
      pane.items = entries;
      renderPaneFiles(pane);
      schedulePaneThumbnails(pane, entries);
    } catch (err) {
      addLog("error", `Failed to load local folder: ${err.message}`);
      showToast(`Failed to load local folder: ${err.message}`, "error");
      pane.items = [];
      renderPaneFiles(pane);
    } finally {
      setPaneLoading(pane.id, false);
    }
    return;
  }

  // Android / Demo pane
  const dev = getPaneDevice(pane);
  if (!dev) return;
  const handle = currentAndroidHandle(pane);

  if (dev.type === "demo") {
    const rawList =
      pane.storageId === 0x00020001 && handle === ROOT_HANDLE
        ? dev.demo.sdRoot
        : dev.demo.nodes[handle] || [];
    pane.items = rawList.map(normalizeAndroidItem);
    renderPaneFiles(pane);
    return;
  }

  setPaneLoading(pane.id, true, "Loading folder...");
  try {
    const rawItems = await dev.client.listFolder(pane.storageId, handle, {
      onProgress: (done, total) => {
        paneEls[pane.id].loadingText.textContent = `Loading files... (${done}/${total})`;
      },
    });
    const items = rawItems.map(normalizeAndroidItem);
    pane.items = items;
    addLog("info", `[${dev.name}] Folder loaded: ${items.length} items`);
    renderPaneFiles(pane);
    schedulePaneThumbnails(pane, items);
  } catch (err) {
    addLog("error", `[${dev.name}] Failed to load folder: ${err.message}`);
    showToast(`Failed to load folder: ${err.message}`, "error");
    pane.items = [];
    renderPaneFiles(pane);
  } finally {
    setPaneLoading(pane.id, false);
  }
}

async function generateLocalImageThumbnail(file) {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".svg") || file.size <= 300 * 1024) {
    return URL.createObjectURL(file);
  }
  if (typeof createImageBitmap === "function") {
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(file);
      const maxDim = 320;
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, w, h);
        const blob = await new Promise((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", 0.78)
        );
        if (blob) return URL.createObjectURL(blob);
      }
    } catch {
      // Fall back to direct object URL for formats createImageBitmap cannot decode
    } finally {
      bitmap?.close?.();
    }
  }
  return URL.createObjectURL(file);
}

function generateLocalVideoThumbnail(file) {
  return new Promise((resolve) => {
    const srcUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.pause();
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(srcUrl);
      resolve(result);
    };

    const timer = setTimeout(() => finish(null), 1500);
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";

    video.onloadedmetadata = () => {
      try {
        const target =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.min(0.5, video.duration * 0.1)
            : 0;
        video.currentTime = target;
      } catch {
        finish(null);
      }
    };

    video.onseeked = () => {
      try {
        if (!video.videoWidth || !video.videoHeight) return finish(null);
        const maxDim = 320;
        const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) return finish(null);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          finish(blob ? URL.createObjectURL(blob) : null);
        }, "image/jpeg", 0.75);
      } catch {
        finish(null);
      }
    };

    video.onerror = () => finish(null);
    video.src = srcUrl;
  });
}

function getCachedThumbUrl(pane, item) {
  if (item.thumbUrl) return item.thumbUrl;
  if (pane.sourceType === "local") {
    return pane.localThumbCache.get(item.key) || null;
  }
  const dev = getPaneDevice(pane);
  if (!dev) return null;
  return dev.thumbCache.get(`${pane.storageId}:${item.handle}`) || null;
}

function injectThumbIntoDOM(pane, item, url) {
  const thumbKey = `${pane.id}:${item.key}`;
  const gridThumb = paneEls[pane.id].files.querySelector(
    `[data-pane-thumb="${CSS.escape(thumbKey)}"]`
  );
  if (gridThumb) {
    const img = document.createElement("img");
    img.src = url;
    img.alt = item.name;
    img.loading = "lazy";
    gridThumb.replaceChildren(img);
    if (item.kind === "video") {
      const badge = document.createElement("span");
      badge.className = "video-badge";
      badge.innerHTML = `${ICONS.playTiny} VIDEO`;
      gridThumb.appendChild(badge);
    }
    const check = document.createElement("span");
    check.className = "select-check";
    check.innerHTML = ICONS.check;
    check.onclick = (e) => {
      e.stopPropagation();
      const current = getFilteredPaneItems(pane);
      const curIdx = current.findIndex((x) => x.key === item.key);
      togglePaneSelect(pane, item.key, curIdx >= 0 ? curIdx : 0, current, { multi: true });
    };
    gridThumb.appendChild(check);
  }

  const rowThumb = paneEls[pane.id].files.querySelector(
    `[data-pane-row-thumb="${CSS.escape(thumbKey)}"]`
  );
  if (rowThumb) {
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    rowThumb.replaceChildren(img);
  }
}

/**
 * Serialized lazy thumbnail generator for BOTH Android USB devices and local folders.
 * For USB devices, automatically pauses only while that specific device is busy transferring.
 */
async function schedulePaneThumbnails(pane, items) {
  const token = ++pane.thumbToken;

  if (pane.sourceType === "local") {
    const candidates = items.filter(
      (it) =>
        !it.isFolder &&
        (it.kind === "image" || it.kind === "video") &&
        it.fsHandle &&
        !pane.localThumbCache.has(it.key)
    );
    for (const item of candidates) {
      if (token !== pane.thumbToken || pane.sourceType !== "local") return;
      try {
        const file = await item.fsHandle.getFile();
        if (token !== pane.thumbToken) return;
        let url = null;
        if (item.kind === "image") {
          url = await generateLocalImageThumbnail(file);
        } else if (item.kind === "video") {
          url = await generateLocalVideoThumbnail(file);
        }
        if (token !== pane.thumbToken) {
          if (url && url.startsWith("blob:")) URL.revokeObjectURL(url);
          return;
        }
        if (url) {
          pane.localThumbCache.set(item.key, url);
          injectThumbIntoDOM(pane, item, url);
        }
      } catch {
        // Ignore unreadable thumbnails cleanly
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    return;
  }

  const dev = getPaneDevice(pane);
  if (!dev || dev.type !== "usb") return;

  const candidates = items.filter(
    (it) =>
      !it.isFolder &&
      (it.kind === "image" || it.kind === "video") &&
      !dev.thumbCache.has(`${pane.storageId}:${it.handle}`)
  );
  if (candidates.length === 0) return;

  for (const item of candidates) {
    while (dev.busyTransfer && token === pane.thumbToken && state.devices.has(dev.id)) {
      await new Promise((r) => setTimeout(r, 350));
    }
    if (token !== pane.thumbToken || pane.deviceId !== dev.id || !state.devices.has(dev.id)) return;
    const key = `${pane.storageId}:${item.handle}`;
    const bytes = await dev.client.getThumb(item.handle);
    if (token !== pane.thumbToken || !state.devices.has(dev.id)) return;
    if (bytes && bytes.byteLength > 0) {
      const blob = new Blob([bytes], { type: "image/jpeg" });
      const url = URL.createObjectURL(blob);
      dev.thumbCache.set(key, url);
      injectThumbIntoDOM(pane, item, url);
    }
  }
}

/* --------------------------------------------------------------------------
   Unified Filtering, Sorting, Breadcrumbs & Rendering (Both Panes)
   -------------------------------------------------------------------------- */
function getFilteredPaneItems(pane) {
  const q = pane.search.trim().toLowerCase();
  const list = pane.items.filter((it) => {
    if (pane.filter === "image" && it.kind !== "image") return false;
    if (pane.filter === "video" && it.kind !== "video") return false;
    if (pane.filter === "folder" && !it.isFolder) return false;
    if (q && !it.name.toLowerCase().includes(q)) return false;
    return true;
  });

  const dirSort = (a, b) => (a.isFolder !== b.isFolder ? (a.isFolder ? -1 : 1) : 0);
  list.sort((a, b) => {
    const d = dirSort(a, b);
    if (d !== 0) return d;
    if (pane.sort === "date") return (b.modifiedAt || 0) - (a.modifiedAt || 0);
    if (pane.sort === "size") return (b.size || 0) - (a.size || 0);
    if (pane.sort === "type") {
      return (
        a.kind.localeCompare(b.kind) ||
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
      );
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
  return list;
}

function updatePaneFilterChips(pane) {
  paneEls[pane.id].filterBar
    .querySelectorAll(".chip[data-filter]")
    .forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.filter === pane.filter);
    });
}

function renderPaneBreadcrumbs(pane) {
  const pe = paneEls[pane.id];
  const pathArr = pane.sourceType === "local" ? pane.localPath : pane.androidPath;
  pe.btnUp.disabled = pathArr.length <= 1;
  pe.breadcrumbs.replaceChildren();

  pathArr.forEach((seg, idx) => {
    if (idx > 0) {
      const sep = document.createElement("span");
      sep.className = "crumb-sep";
      sep.textContent = "›";
      pe.breadcrumbs.appendChild(sep);
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `crumb ${idx === pathArr.length - 1 ? "current" : ""}`;
    btn.textContent = seg.name;
    btn.onclick = () => {
      if (idx === pathArr.length - 1) return;
      if (pane.sourceType === "local") {
        pane.localPath = pane.localPath.slice(0, idx + 1);
      } else {
        pane.androidPath = pane.androidPath.slice(0, idx + 1);
      }
      loadPaneFolder(pane);
    };
    pe.breadcrumbs.appendChild(btn);
  });
}

function attachCrossPaneDrag(el, pane, item, idx, items) {
  el.draggable = true;
  el.addEventListener("dragstart", (e) => {
    if (!pane.selected.has(item.key)) {
      togglePaneSelect(pane, item.key, idx, items, { multi: false, range: false });
    }
    el.classList.add("dragging");
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData(PANE_DRAG_MIME, pane.id);
    e.dataTransfer.setData("text/plain", item.name);
  });
  el.addEventListener("dragend", () => {
    el.classList.remove("dragging");
  });
}

function renderPaneFiles(pane) {
  const pe = paneEls[pane.id];
  const items = getFilteredPaneItems(pane);
  if (items.length === 0) {
    pe.files.innerHTML = `<div class="empty-state" style="min-height:180px;">
      <p class="empty-desc">No files or folders to display.</p>
    </div>`;
    updateSelectionUI();
    return;
  }

  if (pane.view === "grid") {
    const grid = document.createElement("div");
    grid.className = "file-grid";
    items.forEach((item, idx) => {
      const card = document.createElement("div");
      card.className = `file-card ${pane.selected.has(item.key) ? "selected" : ""}`;
      card.dataset.key = item.key;

      const thumb = document.createElement("div");
      thumb.className = `file-thumb ${item.isFolder ? "folder-thumb" : ""}`;
      thumb.dataset.paneThumb = `${pane.id}:${item.key}`;

      const cachedUrl = getCachedThumbUrl(pane, item);
      if (cachedUrl) {
        const img = document.createElement("img");
        img.src = cachedUrl;
        img.alt = item.name;
        img.loading = "lazy";
        thumb.appendChild(img);
      } else {
        thumb.innerHTML = item.isFolder
          ? ICONS.folder
          : item.kind === "image"
          ? ICONS.image
          : item.kind === "video"
          ? ICONS.video
          : ICONS.file;
      }

      if (item.kind === "video") {
        const badge = document.createElement("span");
        badge.className = "video-badge";
        badge.innerHTML = `${ICONS.playTiny} VIDEO`;
        thumb.appendChild(badge);
      }

      const check = document.createElement("span");
      check.className = "select-check";
      check.innerHTML = ICONS.check;
      check.onclick = (e) => {
        e.stopPropagation();
        togglePaneSelect(pane, item.key, idx, items, { multi: true });
      };
      thumb.appendChild(check);

      const meta = document.createElement("div");
      meta.className = "file-meta";
      const name = document.createElement("div");
      name.className = "file-name";
      name.title = item.name;
      name.textContent = item.name;
      const sub = document.createElement("div");
      sub.className = "file-sub";
      sub.textContent = item.isFolder
        ? "Folder"
        : `${formatBytes(item.size)}${item.size >= 0xffffffff ? " (4GB+)" : ""}`;
      meta.append(name, sub);

      card.append(thumb, meta);
      card.onclick = (e) => {
        state.activePaneId = pane.id;
        togglePaneSelect(pane, item.key, idx, items, {
          multi: e.metaKey || e.ctrlKey,
          range: e.shiftKey,
        });
      };
      card.ondblclick = () => openPaneItem(pane, item);
      attachCrossPaneDrag(card, pane, item, idx, items);
      grid.appendChild(card);
    });
    pe.files.replaceChildren(grid);
  } else {
    const table = document.createElement("table");
    table.className = "file-table";
    table.innerHTML = `<thead><tr>
      <th style="width:41%;">Name</th>
      <th style="width:13%;">Type</th>
      <th style="width:16%;">Size</th>
      <th style="width:30%;">Modified</th>
    </tr></thead>`;
    const tbody = document.createElement("tbody");
    const labelMap = {
      folder: "Folder",
      image: "Image",
      video: "Video",
      audio: "Audio",
      other: "File",
    };

    items.forEach((item, idx) => {
      const tr = document.createElement("tr");
      tr.className = `file-row ${pane.selected.has(item.key) ? "selected" : ""}`;
      const cachedUrl = getCachedThumbUrl(pane, item);

      const tdName = document.createElement("td");
      const nameCell = document.createElement("div");
      nameCell.className = "row-name-cell";
      const rt = document.createElement("div");
      rt.className = `row-thumb ${item.isFolder ? "folder" : ""}`;
      rt.dataset.paneRowThumb = `${pane.id}:${item.key}`;
      if (cachedUrl) {
        const img = document.createElement("img");
        img.src = cachedUrl;
        img.alt = "";
        rt.appendChild(img);
      } else {
        rt.innerHTML = item.isFolder
          ? ICONS.folderSm
          : item.kind === "image"
          ? ICONS.imageSm
          : item.kind === "video"
          ? ICONS.videoSm
          : ICONS.fileSm;
      }

      const nt = document.createElement("span");
      nt.className = "row-name-text";
      nt.title = item.name;
      nt.textContent = item.name;
      nameCell.append(rt, nt);
      tdName.appendChild(nameCell);

      const tdType = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `type-badge ${item.kind}`;
      badge.textContent = labelMap[item.kind] || "File";
      tdType.appendChild(badge);

      const tdSize = document.createElement("td");
      tdSize.className = "row-muted";
      tdSize.textContent = item.isFolder ? "—" : formatBytes(item.size);

      const tdDate = document.createElement("td");
      tdDate.className = "row-muted";
      tdDate.textContent = formatDate(item.modifiedAt);

      tr.append(tdName, tdType, tdSize, tdDate);
      tr.onclick = (e) => {
        state.activePaneId = pane.id;
        togglePaneSelect(pane, item.key, idx, items, {
          multi: e.metaKey || e.ctrlKey,
          range: e.shiftKey,
        });
      };
      tr.ondblclick = () => openPaneItem(pane, item);
      attachCrossPaneDrag(tr, pane, item, idx, items);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    pe.files.replaceChildren(table);
  }
  updateSelectionUI();
}

function togglePaneSelect(pane, key, idx, items, { multi = false, range = false } = {}) {
  // Exclusive selection between Left & Right panes so copy direction is unambiguous
  const other = state.panes[otherPaneId(pane.id)];
  if (other.selected.size > 0) {
    other.selected.clear();
    renderPaneFiles(other);
  }

  if (range && pane.lastIndex != null) {
    const [from, to] = [Math.min(pane.lastIndex, idx), Math.max(pane.lastIndex, idx)];
    if (!multi) pane.selected.clear();
    for (let i = from; i <= to; i++) pane.selected.add(items[i].key);
  } else if (multi) {
    if (pane.selected.has(key)) pane.selected.delete(key);
    else pane.selected.add(key);
    pane.lastIndex = idx;
  } else {
    pane.selected.clear();
    pane.selected.add(key);
    pane.lastIndex = idx;
  }
  renderPaneFiles(pane);
}

function openPaneItem(pane, item) {
  if (item.isFolder) {
    if (pane.sourceType === "local") {
      pane.localPath.push({ name: item.name, handle: item.fsHandle });
    } else {
      pane.androidPath.push({ handle: item.handle, name: item.name });
    }
    loadPaneFolder(pane);
  } else if (item.kind === "image" || item.kind === "video") {
    openPreview(pane, item);
  } else {
    copyBetweenPanes(pane.id, otherPaneId(pane.id), [item]);
  }
}

function canCopyDirection(srcPane, dstPane) {
  if (!isPaneReady(srcPane) || srcPane.selected.size === 0) return false;
  if (dstPane.sourceType === "local") {
    // Android -> Local allows Blob download fallback even if a local folder isn't open yet
    return srcPane.sourceType === "android" || Boolean(dstPane.localRootHandle);
  }
  return isPaneReady(dstPane);
}

function updateSelectionUI() {
  for (const p of PANE_IDS) {
    const pane = state.panes[p];
    const other = state.panes[otherPaneId(p)];
    const pe = paneEls[p];
    const count = pane.selected.size;

    pe.selectionBar.classList.toggle("hidden", count === 0);
    if (count > 0) {
      pe.selectionText.textContent = `${count} selected`;
      const targetName = paneShortLabel(other);
      pe.btnCopy.textContent =
        p === "left" ? `Copy to ${targetName} →` : `← Copy to ${targetName}`;
      pe.btnCopy.disabled = !canCopyDirection(pane, other);

      const single =
        count === 1 ? pane.items.find((i) => pane.selected.has(i.key)) : null;
      pe.btnPreview.disabled = !(
        single &&
        !single.isFolder &&
        (single.kind === "image" || single.kind === "video")
      );
      const canRename =
        count === 1 &&
        (pane.sourceType === "android" ||
          (pane.sourceType === "local" && single && typeof single.fsHandle?.move === "function"));
      pe.btnRename.disabled = !canRename;
    }
  }

  const canLR = canCopyDirection(state.panes.left, state.panes.right);
  const canRL = canCopyDirection(state.panes.right, state.panes.left);

  els.btnBridgeLR.disabled = !canLR;
  els.btnBridgeLR.classList.toggle("ready", canLR);
  els.btnBridgeLR.title = `Copy selected items from ${paneShortLabel(state.panes.left)} to ${paneShortLabel(state.panes.right)}`;

  els.btnBridgeRL.disabled = !canRL;
  els.btnBridgeRL.classList.toggle("ready", canRL);
  els.btnBridgeRL.title = `Copy selected items from ${paneShortLabel(state.panes.right)} to ${paneShortLabel(state.panes.left)}`;
}

/* --------------------------------------------------------------------------
   Transfer Queue & Dock UI
   -------------------------------------------------------------------------- */
function setDockOpen(open) {
  state.dockOpen = open;
  els.dockBody.classList.toggle("hidden", !open);
  els.dockChevron.style.transform = open ? "rotate(180deg)" : "";
  if (open) {
    if (state.dockTab === "logs") renderLogs();
    else renderTransferQueue();
  }
}

function setDockTab(tab) {
  state.dockTab = tab;
  els.dockTabQueue.classList.toggle("active", tab === "queue");
  els.dockTabLogs.classList.toggle("active", tab === "logs");
  els.panelQueue.classList.toggle("hidden", tab !== "queue");
  els.panelLogs.classList.toggle("hidden", tab !== "logs");
  if (!state.dockOpen) setDockOpen(true);
  if (tab === "logs") renderLogs();
  else renderTransferQueue();
}

function renderTransferQueue() {
  els.queueCount.textContent = String(state.transfers.length);
  const active = state.transfers.find((t) => t.status === "active");
  if (active) {
    const pct =
      active.total > 0 ? Math.min(100, Math.round((active.done / active.total) * 100)) : 0;
    els.dockStatusText.textContent = `${active.routeLabel}: ${active.name} (${pct}%)`;
    els.dockMiniWrap.classList.remove("hidden");
    els.dockMiniFill.style.width = `${pct}%`;
    els.dockSpeedText.textContent =
      active.speed > 0 ? `${formatBytes(active.speed)}/s` : "";
    els.btnStopQueue.classList.remove("hidden");
  } else {
    els.dockMiniWrap.classList.add("hidden");
    els.dockSpeedText.textContent = "";
    els.btnStopQueue.classList.add("hidden");
    const doneCnt = state.transfers.filter((t) => t.status === "done").length;
    const errCnt = state.transfers.filter((t) => t.status === "error").length;
    els.dockStatusText.textContent =
      state.transfers.length === 0
        ? "Idle"
        : `Done ${doneCnt}${errCnt > 0 ? ` / Errors ${errCnt}` : ""}`;
  }

  if (!state.dockOpen || state.dockTab !== "queue") return;
  if (state.transfers.length === 0) {
    els.panelQueue.innerHTML = `<div style="color:var(--text-tertiary);font-size:12px;padding:8px 0;text-align:center;">No transfers yet.</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  const statusLabels = {
    pending: "Pending",
    active: "Transferring",
    done: "Done",
    error: "Error",
    skipped: "Skipped",
  };

  for (const t of state.transfers.slice().reverse().slice(0, 60)) {
    const row = document.createElement("div");
    row.className = "transfer-item";

    const dir = document.createElement("span");
    dir.className = `dir-badge ${t.badgeVariant === "upload" ? "upload" : ""}`;
    dir.textContent = t.badgeText || "A → L";
    dir.title = t.routeLabel || "";

    const name = document.createElement("span");
    name.className = "transfer-name";
    name.title = `${t.routeLabel}: ${t.name}`;
    name.textContent = t.name;

    const barWrap = document.createElement("div");
    barWrap.className = "transfer-bar-wrap";
    const pct =
      t.total > 0
        ? Math.min(100, Math.round((t.done / t.total) * 100))
        : t.status === "done"
        ? 100
        : 0;
    const bar = document.createElement("div");
    bar.className = "transfer-bar";
    const fill = document.createElement("div");
    fill.style.width = `${pct}%`;
    bar.appendChild(fill);
    const stats = document.createElement("span");
    stats.className = "transfer-stats";
    stats.textContent =
      t.status === "active"
        ? `${formatBytes(t.done)} / ${formatBytes(t.total)}${t.speed > 0 ? ` · ${formatBytes(t.speed)}/s` : ""}`
        : t.errorMsg || formatBytes(t.total);
    barWrap.append(bar, stats);

    const status = document.createElement("span");
    status.className = `transfer-status ${t.status}`;
    status.textContent = statusLabels[t.status] || t.status;

    row.append(dir, name, barWrap, status);
    frag.appendChild(row);
  }
  els.panelQueue.replaceChildren(frag);
}

/* --------------------------------------------------------------------------
   Recursive File Collectors & Subfolder Builders
   -------------------------------------------------------------------------- */
async function collectAndroidFilesRecursively(dev, storageId, item, relPath = "") {
  if (!item.isFolder) return [{ item, relPath }];
  let children = [];
  if (dev.type === "demo") {
    children = (dev.demo.nodes[item.handle] || []).map(normalizeAndroidItem);
  } else {
    children = (await dev.client.listFolder(storageId, item.handle)).map(normalizeAndroidItem);
  }
  const results = [];
  const subPath = relPath ? `${relPath}/${item.name}` : item.name;
  for (const ch of children) {
    if (ch.isFolder) {
      results.push(...(await collectAndroidFilesRecursively(dev, storageId, ch, subPath)));
    } else {
      results.push({ item: ch, relPath: subPath });
    }
  }
  return results;
}

async function collectLocalFilesRecursively(item, relPath = "") {
  if (!item.isFolder) {
    const file = await item.fsHandle.getFile();
    return [{ file, item, relPath }];
  }
  const results = [];
  const subPath = relPath ? `${relPath}/${item.name}` : item.name;
  for await (const [name, handle] of item.fsHandle.entries()) {
    if (name.startsWith(".")) continue;
    if (handle.kind === "directory") {
      results.push(
        ...(await collectLocalFilesRecursively(
          normalizeLocalItem({ name, handle, isFolder: true }),
          subPath
        ))
      );
    } else {
      const file = await handle.getFile();
      results.push({
        file,
        item: normalizeLocalItem({
          name,
          handle,
          isFolder: false,
          size: file.size,
          modifiedAt: file.lastModified,
        }),
        relPath: subPath,
      });
    }
  }
  return results;
}

async function ensureLocalSubdir(baseDir, relPath) {
  let dir = baseDir;
  if (!relPath) return dir;
  for (const part of relPath.split("/").filter(Boolean)) {
    dir = await dir.getDirectoryHandle(sanitizeFilename(part), { create: true });
  }
  return dir;
}

async function ensureAndroidSubdir(dev, storageId, rootParentHandle, relPath, cache) {
  let parent = rootParentHandle;
  if (!relPath) return parent;
  const parts = relPath.split("/").filter(Boolean);
  let built = "";
  for (const rawName of parts) {
    const name = sanitizeFilename(rawName);
    built = built ? `${built}/${name}` : name;
    if (cache.has(built)) {
      parent = cache.get(built);
      continue;
    }
    const existing =
      dev.type === "demo"
        ? (dev.demo.nodes[parent] || []).find((i) => i.isFolder && i.name === name)
        : (await dev.client.listFolder(storageId, parent)).find(
            (i) => i.isFolder && i.name === name
          );
    if (existing) {
      parent = existing.handle;
    } else if (dev.type === "demo") {
      const nh = dev.demo.nextHandle++;
      const node = {
        handle: nh,
        name,
        isFolder: true,
        kind: "folder",
        size: 0,
        modifiedAt: Date.now(),
        storageId,
      };
      dev.demo.nodes[parent] = dev.demo.nodes[parent] || [];
      dev.demo.nodes[parent].push(node);
      dev.demo.nodes[nh] = [];
      parent = nh;
    } else {
      const nh = await dev.client.createFolder(storageId, parent, name);
      if (!nh) throw new MtpError(`Could not create folder "${name}"`);
      parent = nh;
    }
    cache.set(built, parent);
  }
  return parent;
}

async function makeUniqueName(name, existsFn) {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 1; i < 1000; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!(await existsFn(candidate))) return candidate;
  }
  return `${base}_${Date.now()}${ext}`;
}

async function simulateTransfer(task, onTick) {
  const steps = 10;
  const total = Math.max(task.total, 1024);
  for (let i = 1; i <= steps; i++) {
    if (state.stopRequested) break;
    await new Promise((r) => setTimeout(r, 75));
    task.done = Math.round((total * i) / steps);
    task.speed = 42 * 1024 * 1024;
    onTick();
  }
}

async function resolveConflict(fileName, targetLabel, conflictAllRef) {
  if (conflictAllRef.action) return conflictAllRef.action;
  const r = await showDialog({
    title: "File Already Exists",
    message: `"${fileName}" already exists in ${targetLabel}. What would you like to do?`,
    showApplyAll: true,
    buttons: [
      { label: "Skip", value: "skip" },
      { label: "Keep Both", value: "keep" },
      { label: "Replace", value: "replace", variant: "primary" },
    ],
  });
  const action = r.action || "skip";
  if (r.applyAll) conflictAllRef.action = action;
  return action;
}

async function isSameLocation(srcPane, dstPane) {
  if (srcPane.sourceType !== dstPane.sourceType) return false;
  if (srcPane.sourceType === "android") {
    return (
      srcPane.deviceId &&
      srcPane.deviceId === dstPane.deviceId &&
      srcPane.storageId === dstPane.storageId &&
      currentAndroidHandle(srcPane) === currentAndroidHandle(dstPane)
    );
  }
  const srcDir = currentLocalDirHandle(srcPane);
  const dstDir = currentLocalDirHandle(dstPane);
  if (!srcDir || !dstDir) return false;
  if (srcDir === dstDir) return true;
  if (typeof srcDir.isSameEntry === "function") {
    return Boolean(await srcDir.isSameEntry(dstDir).catch(() => false));
  }
  return false;
}

/* --------------------------------------------------------------------------
   Unified Copy Engine: All 4 Directions
   (Android -> Local, Local -> Android, Android -> Android, Local -> Local)
   -------------------------------------------------------------------------- */
async function copyBetweenPanes(srcPaneId, dstPaneId, explicitItems = null) {
  const srcPane = state.panes[srcPaneId];
  const dstPane = state.panes[dstPaneId];
  if (!isPaneReady(srcPane)) {
    showToast("Open a source device or folder first", "warn");
    return;
  }

  const selected =
    explicitItems || srcPane.items.filter((it) => srcPane.selected.has(it.key));
  if (selected.length === 0) return;

  if (await isSameLocation(srcPane, dstPane)) {
    showToast("Source and destination are the same folder. Open a different folder or device in the other pane.", "warn", 4500);
    return;
  }

  // Prepare Local destination (allowing Blob fallback for Android -> Local)
  let targetLocalDir = null;
  if (dstPane.sourceType === "local") {
    targetLocalDir = currentLocalDirHandle(dstPane);
    if (!targetLocalDir) {
      if (srcPane.sourceType === "local") {
        targetLocalDir = await pickLocalFolderForPane(dstPane);
        if (!targetLocalDir) return;
      } else if ("showDirectoryPicker" in window && (selected.length > 1 || selected.some((i) => i.isFolder))) {
        const choice = await showDialog({
          title: "Local Destination",
          message: "To save multiple files or folders cleanly, picking a local destination folder is recommended.",
          buttons: [
            { label: "Cancel", value: "cancel" },
            { label: "Download Individually", value: "blob" },
            { label: "Choose Folder", value: "pick", variant: "primary" },
          ],
        });
        if (!choice.action || choice.action === "cancel") return;
        if (choice.action === "pick") {
          targetLocalDir = await pickLocalFolderForPane(dstPane);
          if (!targetLocalDir) return;
        }
      }
    }
  } else if (!isPaneReady(dstPane)) {
    showToast("Connect an Android device in the destination pane first", "warn");
    return;
  }

  const srcDev = srcPane.sourceType === "android" ? getPaneDevice(srcPane) : null;
  const dstDev = dstPane.sourceType === "android" ? getPaneDevice(dstPane) : null;

  const srcName = paneShortLabel(srcPane);
  const dstName = paneShortLabel(dstPane);
  const routeLabel = `${srcName} → ${dstName}`;
  const badgeText =
    srcPane.sourceType === "android" && dstPane.sourceType === "android"
      ? "A → A"
      : srcPane.sourceType === "local" && dstPane.sourceType === "local"
      ? "L → L"
      : srcPane.sourceType === "android"
      ? "A → L"
      : "L → A";
  const badgeVariant = dstPane.sourceType === "android" ? "upload" : "download";

  state.stopRequested = false;
  state.transferRunning = true;
  if (srcDev) srcDev.busyTransfer = true;
  if (dstDev) dstDev.busyTransfer = true;
  setDockTab("queue");

  const conflictAllRef = { action: null };

  try {
    // 1. Collect flat file list
    const flat = [];
    if (srcPane.sourceType === "android") {
      for (const it of selected) {
        flat.push(...(await collectAndroidFilesRecursively(srcDev, srcPane.storageId, it, "")));
      }
    } else {
      for (const it of selected) {
        flat.push(...(await collectLocalFilesRecursively(it, "")));
      }
    }

    if (flat.length === 0) {
      showToast("Selected folder(s) contain no files to copy", "info");
      return;
    }

    const tasks = flat.map((entry) => {
      const fileName = entry.file ? entry.file.name : entry.item.name;
      const total = entry.file ? entry.file.size : entry.item.size || 0;
      const t = {
        routeLabel,
        badgeText,
        badgeVariant,
        name: entry.relPath ? `${entry.relPath}/${fileName}` : fileName,
        total,
        done: 0,
        speed: 0,
        status: "pending",
        errorMsg: "",
        entry,
      };
      state.transfers.push(t);
      return t;
    });
    renderTransferQueue();

    const androidFolderCache = new Map();
    const dstAndroidRoot = dstPane.sourceType === "android" ? currentAndroidHandle(dstPane) : null;
    const dstCurrentMap = new Map();
    if (dstPane.sourceType === "android") {
      for (const it of dstPane.items) dstCurrentMap.set(it.name, it);
    }

    for (const task of tasks) {
      if (state.stopRequested) {
        task.status = "skipped";
        task.errorMsg = "Stopped by user";
        continue;
      }
      task.status = "active";
      renderTransferQueue();
      const startTime = performance.now();
      const onProgress = (done, total) => {
        task.done = done;
        task.total = total;
        const elapsed = (performance.now() - startTime) / 1000;
        task.speed = elapsed > 0.05 ? done / elapsed : 0;
        renderTransferQueue();
      };

      try {
        // ---- DESTINATION: LOCAL ----
        if (dstPane.sourceType === "local") {
          const srcItem = task.entry.item;
          const srcFile = task.entry.file || null;

          if (srcDev?.type === "demo") {
            await simulateTransfer(task, () => renderTransferQueue());
            task.status = "done";
            task.done = task.total;
            addLog("ok", `[Demo] Copied ${routeLabel}: ${task.name}`);
          } else if (targetLocalDir) {
            const destDir = await ensureLocalSubdir(targetLocalDir, task.entry.relPath);
            let fileName = sanitizeFilename(srcFile ? srcFile.name : srcItem.name);

            let exists = false;
            try {
              await destDir.getFileHandle(fileName);
              exists = true;
            } catch {
              exists = false;
            }
            if (exists) {
              const action = await resolveConflict(fileName, dstName, conflictAllRef);
              if (action === "skip") {
                task.status = "skipped";
                task.errorMsg = "Skipped (duplicate)";
                renderTransferQueue();
                continue;
              }
              if (action === "keep") {
                fileName = await makeUniqueName(fileName, async (cand) => {
                  try {
                    await destDir.getFileHandle(cand);
                    return true;
                  } catch {
                    return false;
                  }
                });
              }
            }

            const fileHandle = await destDir.getFileHandle(fileName, { create: true });
            const writable = await fileHandle.createWritable();
            try {
              if (srcFile) {
                // Local -> Local streaming copy
                const reader = srcFile.stream().getReader();
                let written = 0;
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  await writable.write(value);
                  written += value.byteLength;
                  onProgress(written, srcFile.size || written);
                }
              } else {
                // Android USB -> Local streaming download
                await srcDev.client.downloadObjectStream(
                  srcItem,
                  async (chunk) => {
                    await writable.write(chunk);
                  },
                  {
                    shouldAbort: () => state.stopRequested,
                    onProgress,
                  }
                );
              }
              await writable.close();
            } catch (e) {
              await writable.abort().catch(() => {});
              throw e;
            }
            task.status = "done";
            task.done = task.total;
            addLog("ok", `Copied (${routeLabel}): ${task.name}`);
          } else {
            // Blob fallback download (Android -> Browser Downloads)
            const chunks = [];
            await srcDev.client.downloadObjectStream(
              srcItem,
              async (chunk) => {
                chunks.push(chunk.slice());
              },
              {
                shouldAbort: () => state.stopRequested,
                onProgress,
              }
            );
            const blob = new Blob(chunks, { type: guessMimeType(srcItem.name) });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = srcItem.name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
            task.status = "done";
            task.done = task.total;
            addLog("ok", `Downloaded (${srcName}): ${task.name}`);
          }
        }
        // ---- DESTINATION: ANDROID USB OR DEMO ----
        else {
          const rawName = task.entry.file ? task.entry.file.name : task.entry.item.name;
          const fileSize = task.entry.file ? task.entry.file.size : task.entry.item.size || 0;
          const modifiedAt = task.entry.file
            ? task.entry.file.lastModified || Date.now()
            : task.entry.item.modifiedAt || Date.now();

          if (hasInvalidMtpChars(rawName)) {
            addLog("warn", `Replaced unsupported filename characters with "_": ${rawName}`);
          }
          let targetName = sanitizeFilename(rawName);
          const parentHandle = await ensureAndroidSubdir(
            dstDev,
            dstPane.storageId,
            dstAndroidRoot,
            task.entry.relPath,
            androidFolderCache
          );

          if (dstDev.type === "demo") {
            await simulateTransfer(task, () => renderTransferQueue());
            const nh = dstDev.demo.nextHandle++;
            const entry = {
              handle: nh,
              storageId: dstPane.storageId,
              name: targetName,
              isFolder: false,
              kind: classifyMedia(targetName, 0),
              size: fileSize,
              modifiedAt,
            };
            if (entry.kind === "image" || entry.kind === "video") {
              entry.thumbUrl =
                task.entry.item?.thumbUrl ||
                makeDemoImage(targetName.slice(0, 18), "#0f766e", "#334155", "wave");
            }
            dstDev.demo.nodes[parentHandle] = dstDev.demo.nodes[parentHandle] || [];
            dstDev.demo.nodes[parentHandle].push(entry);
            task.status = "done";
            task.done = task.total;
            addLog("ok", `[Demo] Copied (${routeLabel}): ${task.name}`);
          } else {
            // Check duplicate on destination Android device
            let existingItem =
              parentHandle === dstAndroidRoot ? dstCurrentMap.get(targetName) : null;
            if (!existingItem && parentHandle !== dstAndroidRoot) {
              const list = await dstDev.client.listFolder(dstPane.storageId, parentHandle);
              existingItem = list.find((i) => !i.isFolder && i.name === targetName) || null;
            }

            let doSafeReplace = false;
            if (existingItem) {
              const action = await resolveConflict(targetName, dstName, conflictAllRef);
              if (action === "skip") {
                task.status = "skipped";
                task.errorMsg = "Skipped (duplicate)";
                renderTransferQueue();
                continue;
              }
              if (action === "keep") {
                const sibs = new Set(
                  (parentHandle === dstAndroidRoot
                    ? dstPane.items
                    : await dstDev.client.listFolder(dstPane.storageId, parentHandle)
                  ).map((i) => i.name)
                );
                targetName = await makeUniqueName(targetName, async (c) => sibs.has(c));
              } else if (action === "replace") {
                doSafeReplace = true;
              }
            }

            const uploadName = doSafeReplace ? `.mtptmp-${targetName}` : targetName;
            let uploaded;

            // Source is Local file (or Demo synthetic blob) -> Android USB
            if (task.entry.file || srcDev?.type === "demo") {
              const fileObj =
                task.entry.file ||
                new File(
                  [new TextEncoder().encode(`Demo placeholder for ${rawName}`)],
                  targetName,
                  { type: guessMimeType(targetName), lastModified: modifiedAt }
                );
              uploaded = await dstDev.client.uploadFile(
                dstPane.storageId,
                parentHandle,
                fileObj,
                uploadName,
                { onProgress }
              );
            }
            // Source is Android USB -> Destination is a DIFFERENT Android USB (direct stream!)
            else if (srcDev.id !== dstDev.id) {
              uploaded = await dstDev.client.uploadFromStream(
                dstPane.storageId,
                parentHandle,
                {
                  name: uploadName,
                  size: fileSize,
                  modifiedAt,
                  onProgress,
                },
                async (writeChunk) => {
                  await srcDev.client.downloadObjectStream(task.entry.item, async (chunk) => {
                    await writeChunk(chunk);
                  });
                }
              );
            }
            // Source and Destination are the SAME Android USB device (different folders)
            else {
              if (fileSize > 500 * 1024 * 1024) {
                throw new MtpError(
                  `Files over 500 MB cannot be buffered inside the same device (${formatBytes(fileSize)}). Copy via a local folder instead.`
                );
              }
              const chunks = [];
              await srcDev.client.downloadObjectStream(
                task.entry.item,
                async (chunk) => {
                  chunks.push(chunk.slice());
                },
                {
                  onProgress: (done, total) => onProgress(Math.round(done * 0.5), total),
                }
              );
              const blob = new Blob(chunks, { type: guessMimeType(targetName) });
              uploaded = await dstDev.client.uploadFile(
                dstPane.storageId,
                parentHandle,
                blob,
                uploadName,
                {
                  onProgress: (done, total) =>
                    onProgress(Math.round(total * 0.5 + done * 0.5), total),
                }
              );
            }

            if (doSafeReplace && dstDev.client.supportsSetPropValue && uploaded?.handle) {
              const bakName = `.mtpbak-${targetName}`;
              try {
                await dstDev.client.renameObject(existingItem.handle, bakName);
                await dstDev.client.renameObject(uploaded.handle, targetName);
                await dstDev.client.deleteObject(existingItem.handle);
              } catch (e) {
                addLog("warn", `Safe replace rename failed; kept temp file: ${e.message}`);
              }
            }

            task.status = "done";
            task.done = task.total;
            addLog("ok", `Copied (${routeLabel}): ${targetName}`);
          }
        }
      } catch (err) {
        task.status = "error";
        task.errorMsg = err.message;
        addLog("error", `Copy failed (${task.name}): ${err.message}`);
      }
      renderTransferQueue();
    }

    // Refresh destination pane
    if (isPaneReady(dstPane)) {
      await loadPaneFolder(dstPane);
    }
    const okCount = tasks.filter((t) => t.status === "done").length;
    showToast(
      `Copied ${okCount} / ${tasks.length} items (${routeLabel})`,
      okCount === tasks.length ? "ok" : "warn"
    );
  } finally {
    state.transferRunning = false;
    state.stopRequested = false;
    if (srcDev) srcDev.busyTransfer = false;
    if (dstDev) dstDev.busyTransfer = false;
    renderTransferQueue();
  }
}

/* --------------------------------------------------------------------------
   Direct Upload / Drop from Local Computer into a Target Pane
   -------------------------------------------------------------------------- */
async function uploadEntriesToPane(pane, entries) {
  if (entries.length === 0) return;

  // If dropped on an empty Local pane, forward to the opposite Android pane if ready
  let targetPane = pane;
  if (!isPaneReady(targetPane)) {
    const opp = state.panes[otherPaneId(pane.id)];
    if (opp.sourceType === "android" && isPaneReady(opp)) {
      targetPane = opp;
    } else {
      showToast("Connect an Android device or open a local folder first", "warn");
      return;
    }
  }

  const targetName = paneShortLabel(targetPane);
  const routeLabel = `Local → ${targetName}`;
  const isAndroidTarget = targetPane.sourceType === "android";
  const dstDev = isAndroidTarget ? getPaneDevice(targetPane) : null;

  state.stopRequested = false;
  state.transferRunning = true;
  if (dstDev) dstDev.busyTransfer = true;
  setDockTab("queue");

  const tasks = entries.map(({ file, relPath }) => {
    const t = {
      routeLabel,
      badgeText: isAndroidTarget ? "L → A" : "L → L",
      badgeVariant: isAndroidTarget ? "upload" : "download",
      name: relPath ? `${relPath}/${file.name}` : file.name,
      total: file.size || 0,
      done: 0,
      speed: 0,
      status: "pending",
      errorMsg: "",
      file,
      relPath,
    };
    state.transfers.push(t);
    return t;
  });
  renderTransferQueue();

  const conflictAllRef = { action: null };
  const folderCache = new Map();

  try {
    if (isAndroidTarget) {
      const targetRoot = currentAndroidHandle(targetPane);
      const currentListing = new Map();
      for (const it of targetPane.items) currentListing.set(it.name, it);

      for (const task of tasks) {
        if (state.stopRequested) {
          task.status = "skipped";
          task.errorMsg = "Stopped by user";
          continue;
        }
        task.status = "active";
        renderTransferQueue();
        const startTime = performance.now();

        try {
          if (hasInvalidMtpChars(task.file.name)) {
            addLog("warn", `Replaced unsupported filename characters with "_": ${task.file.name}`);
          }
          let fileName = sanitizeFilename(task.file.name);
          const parentHandle = await ensureAndroidSubdir(
            dstDev,
            targetPane.storageId,
            targetRoot,
            task.relPath,
            folderCache
          );

          if (dstDev.type === "demo") {
            await simulateTransfer(task, () => renderTransferQueue());
            const nh = dstDev.demo.nextHandle++;
            const entry = {
              handle: nh,
              storageId: targetPane.storageId,
              name: fileName,
              isFolder: false,
              kind: classifyMedia(fileName, 0),
              size: task.file.size,
              modifiedAt: task.file.lastModified || Date.now(),
            };
            if (entry.kind === "image" || entry.kind === "video") {
              entry.thumbUrl = makeDemoImage(fileName.slice(0, 18), "#0f766e", "#334155", "wave");
            }
            dstDev.demo.nodes[parentHandle] = dstDev.demo.nodes[parentHandle] || [];
            dstDev.demo.nodes[parentHandle].push(entry);
            task.status = "done";
            task.done = task.total;
            addLog("ok", `[Demo] Uploaded to ${targetName}: ${task.name}`);
          } else {
            let existingItem =
              parentHandle === targetRoot ? currentListing.get(fileName) : null;
            if (!existingItem && parentHandle !== targetRoot) {
              const list = await dstDev.client.listFolder(targetPane.storageId, parentHandle);
              existingItem = list.find((i) => !i.isFolder && i.name === fileName) || null;
            }
            let doReplace = false;
            if (existingItem) {
              const action = await resolveConflict(fileName, targetName, conflictAllRef);
              if (action === "skip") {
                task.status = "skipped";
                task.errorMsg = "Skipped (duplicate)";
                renderTransferQueue();
                continue;
              }
              if (action === "keep") {
                const sibs = new Set(
                  (parentHandle === targetRoot
                    ? targetPane.items
                    : await dstDev.client.listFolder(targetPane.storageId, parentHandle)
                  ).map((i) => i.name)
                );
                fileName = await makeUniqueName(fileName, async (c) => sibs.has(c));
              } else if (action === "replace") {
                doReplace = true;
              }
            }

            const uploadName = doReplace ? `.mtptmp-${fileName}` : fileName;
            const up = await dstDev.client.uploadFile(
              targetPane.storageId,
              parentHandle,
              task.file,
              uploadName,
              {
                onProgress: (done, total) => {
                  task.done = done;
                  task.total = total;
                  const elapsed = (performance.now() - startTime) / 1000;
                  task.speed = elapsed > 0.05 ? done / elapsed : 0;
                  renderTransferQueue();
                },
              }
            );
            if (doReplace && dstDev.client.supportsSetPropValue && up?.handle) {
              try {
                await dstDev.client.renameObject(existingItem.handle, `.mtpbak-${fileName}`);
                await dstDev.client.renameObject(up.handle, fileName);
                await dstDev.client.deleteObject(existingItem.handle);
              } catch (e) {
                addLog("warn", `Safe replace rename failed; kept temp file: ${e.message}`);
              }
            }
            task.status = "done";
            task.done = task.total;
            addLog("ok", `Uploaded to ${targetName}: ${fileName}`);
          }
        } catch (err) {
          task.status = "error";
          task.errorMsg = err.message;
          addLog("error", `Upload failed (${task.name}): ${err.message}`);
        }
        renderTransferQueue();
      }
    } else {
      // Dropped onto an open local folder
      const targetLocalDir = currentLocalDirHandle(targetPane);
      for (const task of tasks) {
        if (state.stopRequested) {
          task.status = "skipped";
          task.errorMsg = "Stopped by user";
          continue;
        }
        task.status = "active";
        renderTransferQueue();
        const startTime = performance.now();
        try {
          const destDir = await ensureLocalSubdir(targetLocalDir, task.relPath);
          let fileName = sanitizeFilename(task.file.name);
          let exists = false;
          try {
            await destDir.getFileHandle(fileName);
            exists = true;
          } catch {
            exists = false;
          }
          if (exists) {
            const action = await resolveConflict(fileName, targetName, conflictAllRef);
            if (action === "skip") {
              task.status = "skipped";
              task.errorMsg = "Skipped (duplicate)";
              renderTransferQueue();
              continue;
            }
            if (action === "keep") {
              fileName = await makeUniqueName(fileName, async (cand) => {
                try {
                  await destDir.getFileHandle(cand);
                  return true;
                } catch {
                  return false;
                }
              });
            }
          }
          const fh = await destDir.getFileHandle(fileName, { create: true });
          const writable = await fh.createWritable();
          try {
            const reader = task.file.stream().getReader();
            let written = 0;
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              await writable.write(value);
              written += value.byteLength;
              task.done = written;
              const elapsed = (performance.now() - startTime) / 1000;
              task.speed = elapsed > 0.05 ? written / elapsed : 0;
              renderTransferQueue();
            }
            await writable.close();
          } catch (e) {
            await writable.abort().catch(() => {});
            throw e;
          }
          task.status = "done";
          task.done = task.total;
          addLog("ok", `Copied to ${targetName}: ${fileName}`);
        } catch (err) {
          task.status = "error";
          task.errorMsg = err.message;
          addLog("error", `Copy failed (${task.name}): ${err.message}`);
        }
        renderTransferQueue();
      }
    }

    await loadPaneFolder(targetPane);
    const okCount = tasks.filter((t) => t.status === "done").length;
    showToast(
      `Copied ${okCount} / ${tasks.length} items to ${targetName}`,
      okCount === tasks.length ? "ok" : "warn"
    );
  } finally {
    state.transferRunning = false;
    state.stopRequested = false;
    if (dstDev) dstDev.busyTransfer = false;
    renderTransferQueue();
  }
}

async function readDroppedItems(dataTransfer) {
  const entries = [];
  async function readEntry(entry, relPath) {
    if (!entry || entry.name.startsWith(".")) return;
    if (entry.isFile) {
      await new Promise((resolve) => {
        entry.file(
          (file) => {
            entries.push({ file, relPath });
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const subPath = relPath ? `${relPath}/${entry.name}` : entry.name;
      const readBatch = () =>
        new Promise((resolve) => {
          reader.readEntries(
            async (batch) => {
              if (!batch.length) return resolve();
              for (const ch of batch) await readEntry(ch, subPath);
              await readBatch();
              resolve();
            },
            () => resolve()
          );
        });
      await readBatch();
    }
  }

  const dtItems = dataTransfer.items;
  if (dtItems && dtItems.length > 0 && typeof dtItems[0].webkitGetAsEntry === "function") {
    const roots = [];
    for (const item of dtItems) {
      const en = item.webkitGetAsEntry();
      if (en) roots.push(en);
    }
    for (const en of roots) await readEntry(en, "");
  } else {
    for (const f of dataTransfer.files) entries.push({ file: f, relPath: "" });
  }
  return entries;
}

/* --------------------------------------------------------------------------
   Symmetric File Management: New Folder, Rename, Delete (Android AND Local)
   -------------------------------------------------------------------------- */
async function createPaneFolder(pane) {
  if (!isPaneReady(pane)) return;
  const label = paneShortLabel(pane);
  const res = await showDialog({
    title: `New Folder in ${label}`,
    message: "Enter a name for the new folder.",
    input: { label: "Folder name", placeholder: "e.g. 2026_Trip_Photos" },
    buttons: [
      { label: "Cancel", value: null },
      { label: "Create", value: "ok", variant: "primary" },
    ],
  });
  if (res.action !== "ok" || !res.value) return;
  const safe = sanitizeFilename(res.value);

  try {
    if (pane.sourceType === "local") {
      const dir = currentLocalDirHandle(pane);
      await dir.getDirectoryHandle(safe, { create: true });
    } else {
      const dev = getPaneDevice(pane);
      const parent = currentAndroidHandle(pane);
      if (dev.type === "demo") {
        const nh = dev.demo.nextHandle++;
        dev.demo.nodes[parent] = dev.demo.nodes[parent] || [];
        dev.demo.nodes[parent].push({
          handle: nh,
          storageId: pane.storageId,
          name: safe,
          isFolder: true,
          kind: "folder",
          size: 0,
          modifiedAt: Date.now(),
        });
        dev.demo.nodes[nh] = [];
      } else {
        await dev.client.createFolder(pane.storageId, parent, safe);
      }
    }
    showToast(`Created folder "${safe}"`, "ok");
    await loadPaneFolder(pane);
  } catch (err) {
    showToast(`Create failed: ${err.message}`, "error");
  }
}

async function renameSelectedInPane(pane) {
  if (pane.selected.size !== 1) return;
  const [key] = pane.selected;
  const item = pane.items.find((i) => i.key === key);
  if (!item) return;

  const res = await showDialog({
    title: "Rename",
    message: `Enter a new name for "${item.name}".`,
    input: { label: "New name", value: item.name },
    buttons: [
      { label: "Cancel", value: null },
      { label: "Rename", value: "ok", variant: "primary" },
    ],
  });
  if (res.action !== "ok" || !res.value || res.value === item.name) return;

  try {
    if (pane.sourceType === "local") {
      if (typeof item.fsHandle?.move !== "function") {
        throw new Error("In-place rename is not supported for this local entry in your browser.");
      }
      const safe = sanitizeFilename(res.value);
      await item.fsHandle.move(safe);
      addLog("ok", `[Local] Renamed: ${item.name} → ${safe}`);
      await loadPaneFolder(pane);
    } else {
      const dev = getPaneDevice(pane);
      if (dev.type === "demo") {
        const parent = currentAndroidHandle(pane);
        const arr =
          pane.storageId === 0x00020001 && parent === ROOT_HANDLE
            ? dev.demo.sdRoot
            : dev.demo.nodes[parent] || [];
        const raw = arr.find((i) => i.handle === item.handle);
        if (raw) {
          raw.name = sanitizeFilename(res.value);
          raw.kind = classifyMedia(raw.name, raw.isFolder ? 0x3001 : 0);
        }
        await loadPaneFolder(pane);
      } else {
        const renamed = await dev.client.renameObject(item.handle, res.value);
        addLog("ok", `[${dev.name}] Renamed: ${item.name} → ${renamed}`);
        await loadPaneFolder(pane);
      }
    }
    showToast("Renamed successfully", "ok");
  } catch (err) {
    showToast(`Rename failed: ${err.message}`, "error");
  }
}

async function deleteSelectedInPane(pane) {
  const targets = pane.items.filter((it) => pane.selected.has(it.key));
  if (targets.length === 0) return;

  const msg =
    targets.length === 1
      ? `Permanently delete "${targets[0].name}"? This skips the Trash and cannot be undone.`
      : `Permanently delete ${targets.length} selected items? This skips the Trash and cannot be undone.`;
  const res = await showDialog({
    title: "Confirm Delete",
    message: msg,
    buttons: [
      { label: "Cancel", value: null },
      { label: "Delete Permanently", value: "delete", variant: "danger" },
    ],
  });
  if (res.action !== "delete") return;

  let ok = 0;
  for (const t of targets) {
    try {
      if (pane.sourceType === "local") {
        const dir = currentLocalDirHandle(pane);
        await dir.removeEntry(t.name, { recursive: t.isFolder });
      } else {
        const dev = getPaneDevice(pane);
        if (dev.type === "demo") {
          const parent = currentAndroidHandle(pane);
          const arr =
            pane.storageId === 0x00020001 && parent === ROOT_HANDLE
              ? dev.demo.sdRoot
              : dev.demo.nodes[parent];
          const idx = arr.findIndex((i) => i.handle === t.handle);
          if (idx >= 0) arr.splice(idx, 1);
        } else {
          await dev.client.deleteObject(t.handle);
        }
      }
      ok++;
    } catch (err) {
      addLog("error", `Delete failed (${t.name}): ${err.message}`);
    }
  }
  showToast(`Deleted ${ok} / ${targets.length} items`, ok === targets.length ? "ok" : "warn");
  await loadPaneFolder(pane);
}

/* --------------------------------------------------------------------------
   Unified Media Preview Lightbox (Works on BOTH Android AND Local Panes!)
   -------------------------------------------------------------------------- */
async function openPreview(pane, item) {
  const mediaList = getFilteredPaneItems(pane).filter(
    (it) => !it.isFolder && (it.kind === "image" || it.kind === "video")
  );
  state.previewPaneId = pane.id;
  state.previewItems = mediaList;
  state.previewIndex = mediaList.findIndex((it) => it.key === item.key);
  openModal("modal-preview");
  await renderCurrentPreview();
}

async function renderCurrentPreview() {
  if (state.previewObjectUrl) {
    URL.revokeObjectURL(state.previewObjectUrl);
    state.previewObjectUrl = null;
  }
  const pane = state.panes[state.previewPaneId];
  const other = state.panes[otherPaneId(state.previewPaneId)];
  const item = state.previewItems[state.previewIndex];
  if (!item) return;

  els.previewTitle.textContent = item.name;
  els.btnPreviewPrev.disabled = state.previewIndex <= 0;
  els.btnPreviewNext.disabled = state.previewIndex >= state.previewItems.length - 1;
  els.btnPreviewSave.textContent = `Copy to ${paneShortLabel(other)}`;
  els.btnPreviewSave.disabled =
    other.sourceType === "android"
      ? !isPaneReady(other)
      : pane.sourceType === "local" && !other.localRootHandle;
  els.previewMeta.textContent = `Source: ${paneShortLabel(pane)} · Size: ${formatBytes(item.size)} · Modified: ${formatDate(item.modifiedAt)} · ${state.previewIndex + 1} / ${state.previewItems.length}`;
  els.previewStage.innerHTML = `<div class="spinner" style="width:26px;height:26px;"></div>`;

  // Local Folder preview — instant direct file URL!
  if (pane.sourceType === "local") {
    try {
      const file = await item.fsHandle.getFile();
      const url = URL.createObjectURL(file);
      state.previewObjectUrl = url;
      if (item.kind === "video") {
        const vid = document.createElement("video");
        vid.src = url;
        vid.controls = true;
        vid.autoplay = true;
        els.previewStage.replaceChildren(vid);
      } else {
        const img = document.createElement("img");
        img.src = url;
        img.alt = item.name;
        els.previewStage.replaceChildren(img);
      }
    } catch (err) {
      els.previewStage.innerHTML = `<div style="color:#f87171;padding:20px;">Preview failed to load: ${err.message}</div>`;
    }
    return;
  }

  const dev = getPaneDevice(pane);
  if (!dev) return;

  if (dev.type === "demo") {
    const img = document.createElement("img");
    img.src = item.thumbUrl;
    img.alt = item.name;
    els.previewStage.replaceChildren(img);
    if (item.kind === "video") {
      const note = document.createElement("div");
      note.style.cssText =
        "position:absolute;bottom:12px;padding:4px 10px;border-radius:6px;background:rgba(0,0,0,0.72);color:#fff;font-size:12px;";
      note.textContent = "Showing a static thumbnail because Demo Mode is active";
      els.previewStage.appendChild(note);
    }
    return;
  }

  // Real USB preview (guard very large videos > 500MB from exhausting RAM)
  if (item.size > 500 * 1024 * 1024) {
    els.previewStage.innerHTML = `<div style="color:#e5e7eb;text-align:center;padding:24px;">
      <p>In-browser preview is skipped because this file is ${formatBytes(item.size)}.</p>
      <p style="font-size:12px;color:#9ca3af;">Click "${els.btnPreviewSave.textContent}" below to stream it directly.</p>
    </div>`;
    return;
  }

  try {
    const chunks = [];
    await dev.client.downloadObjectStream(item, async (c) => chunks.push(c.slice()));
    const blob = new Blob(chunks, { type: guessMimeType(item.name) });
    const url = URL.createObjectURL(blob);
    state.previewObjectUrl = url;
    if (item.kind === "video") {
      const vid = document.createElement("video");
      vid.src = url;
      vid.controls = true;
      vid.autoplay = true;
      els.previewStage.replaceChildren(vid);
    } else {
      const img = document.createElement("img");
      img.src = url;
      img.alt = item.name;
      els.previewStage.replaceChildren(img);
    }
  } catch (err) {
    els.previewStage.innerHTML = `<div style="color:#f87171;padding:20px;">Preview failed to load: ${err.message}</div>`;
  }
}

/* --------------------------------------------------------------------------
   Event Listeners (Symmetric Pane Binding + Global Controls)
   -------------------------------------------------------------------------- */
function bindPaneEvents(paneId) {
  const pane = state.panes[paneId];
  const pe = paneEls[paneId];

  pe.sourceSelect.onchange = async () => {
    const val = pe.sourceSelect.value;
    if (val === "__connect_android__") {
      renderPaneSourceSelect(pane);
      await connectUsb({ targetPaneId: paneId });
      return;
    }
    if (val === "__open_local_folder__") {
      renderPaneSourceSelect(pane);
      await pickLocalFolderForPane(pane);
      return;
    }
    if (val === "__start_demo__") {
      renderPaneSourceSelect(pane);
      await startDemoMode(paneId);
      return;
    }
    if (val === "local") {
      await switchPaneToLocal(pane);
      return;
    }
    if (val.startsWith("dev:")) {
      const devId = val.slice(4);
      await assignDeviceToPane(pane, devId);
      return;
    }
    if (val === "unassigned_android") {
      pane.sourceType = "android";
      pane.deviceId = null;
      pane.items = [];
      pane.selected.clear();
      updateAllPaneChrome();
    }
  };

  pe.storageSelect.onchange = () => {
    const dev = getPaneDevice(pane);
    if (!dev) return;
    pane.storageId = Number(pe.storageSelect.value);
    const active = dev.storages.find((s) => s.storageId === pane.storageId);
    pane.androidPath = [{ handle: ROOT_HANDLE, name: active?.storageDescription || "Root" }];
    renderPaneStorages(pane);
    loadPaneFolder(pane);
  };

  pe.btnChooseFolder.onclick = () => pickLocalFolderForPane(pane);
  pe.btnNewFolder.onclick = () => createPaneFolder(pane);
  pe.btnRefresh.onclick = () => loadPaneFolder(pane);

  pe.btnUp.onclick = () => {
    const arr = pane.sourceType === "local" ? pane.localPath : pane.androidPath;
    if (arr.length > 1) {
      arr.pop();
      loadPaneFolder(pane);
    }
  };

  pe.btnUploadFiles.onclick = () => {
    state.uploadTargetPaneId = paneId;
    els.inputUploadFiles.click();
  };

  pe.btnCancelConnect.onclick = () => cancelPendingConnect();

  // Empty state buttons
  pe.btnConnectEmpty.onclick = () => connectUsb({ targetPaneId: paneId });
  pe.btnDemoStart.onclick = () => startDemoMode(paneId);
  pe.btnOpenLocalAlt.onclick = () => pickLocalFolderForPane(pane);
  pe.btnPickLocal.onclick = () => pickLocalFolderForPane(pane);
  pe.btnConnectLocalAlt.onclick = () => connectUsb({ targetPaneId: paneId });
  pe.btnSendFiles.onclick = () => {
    state.uploadTargetPaneId = isPaneReady(pane) ? paneId : otherPaneId(paneId);
    els.inputUploadFiles.click();
  };
  pe.btnSendFolder.onclick = () => {
    state.uploadTargetPaneId = isPaneReady(pane) ? paneId : otherPaneId(paneId);
    els.inputUploadFolder.click();
  };

  // Filter chips, Search, Sort, View Toggle
  pe.filterBar.querySelectorAll(".chip[data-filter]").forEach((btn) => {
    btn.onclick = () => {
      pane.filter = btn.dataset.filter;
      updatePaneFilterChips(pane);
      renderPaneFiles(pane);
    };
  });
  pe.search.oninput = () => {
    pane.search = pe.search.value;
    renderPaneFiles(pane);
  };
  pe.sort.onchange = () => {
    pane.sort = pe.sort.value;
    renderPaneFiles(pane);
  };
  pe.btnViewGrid.onclick = () => {
    pane.view = "grid";
    pe.btnViewGrid.classList.add("active");
    pe.btnViewList.classList.remove("active");
    renderPaneFiles(pane);
  };
  pe.btnViewList.onclick = () => {
    pane.view = "list";
    pe.btnViewList.classList.add("active");
    pe.btnViewGrid.classList.remove("active");
    renderPaneFiles(pane);
  };

  // Selection bar actions
  pe.btnCopy.onclick = () => copyBetweenPanes(paneId, otherPaneId(paneId));
  pe.btnPreview.onclick = () => {
    const [k] = pane.selected;
    const item = pane.items.find((i) => i.key === k);
    if (item) openPreview(pane, item);
  };
  pe.btnRename.onclick = () => renameSelectedInPane(pane);
  pe.btnDelete.onclick = () => deleteSelectedInPane(pane);
  pe.btnClear.onclick = () => {
    pane.selected.clear();
    renderPaneFiles(pane);
  };

  // Click empty area to clear selection & focus pane
  pe.body.addEventListener("click", (e) => {
    state.activePaneId = paneId;
    if (
      e.target === pe.body ||
      e.target === pe.files ||
      e.target.classList.contains("file-grid")
    ) {
      if (pane.selected.size > 0) {
        pane.selected.clear();
        renderPaneFiles(pane);
      }
    }
  });

  // Drag & Drop (supports BOTH Finder external files AND cross-pane item drops!)
  pe.pane.addEventListener("dragover", (e) => {
    const types = Array.from(e.dataTransfer?.types || []);
    if (types.includes(PANE_DRAG_MIME) || types.includes("Files")) {
      e.preventDefault();
      pe.pane.classList.add("drag-over");
    }
  });
  pe.pane.addEventListener("dragleave", (e) => {
    if (!pe.pane.contains(e.relatedTarget)) pe.pane.classList.remove("drag-over");
  });
  pe.pane.addEventListener("drop", async (e) => {
    e.preventDefault();
    pe.pane.classList.remove("drag-over");
    const dragSrcPaneId = e.dataTransfer?.getData(PANE_DRAG_MIME);
    if (dragSrcPaneId && PANE_IDS.includes(dragSrcPaneId)) {
      if (dragSrcPaneId !== paneId) {
        await copyBetweenPanes(dragSrcPaneId, paneId);
      }
      return;
    }
    const entries = await readDroppedItems(e.dataTransfer);
    if (entries.length > 0) await uploadEntriesToPane(pane, entries);
  });
}

function bindEvents() {
  // Register modal close delegation first so modals can always be dismissed
  document.addEventListener("click", (e) => {
    const closeBtn = e.target?.closest?.("[data-close-modal]");
    if (closeBtn) {
      closeModal(closeBtn.dataset.closeModal);
      return;
    }
    if (e.target?.classList?.contains("modal-backdrop") && e.target.id !== "modal-dialog") {
      closeModal(e.target.id);
    }
  });

  for (const p of PANE_IDS) bindPaneEvents(p);

  els.btnConnect.onclick = () => {
    if (state.connecting) cancelPendingConnect();
    else connectUsb();
  };
  els.btnConnectAll.onclick = () => {
    closeModal("modal-guide");
    connectUsb({ showAll: true });
  };
  els.btnEnvDemo.onclick = () => startDemoMode();

  els.btnTheme.onclick = () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    setTheme(isDark ? "light" : "dark");
  };
  els.btnGuide.onclick = () => openModal("modal-guide");

  els.btnCopyIoreg.onclick = async () => {
    await navigator.clipboard?.writeText(els.btnCopyIoreg.previousElementSibling.textContent);
    showToast("Command copied to clipboard", "ok");
  };

  // Center bridge buttons
  els.btnBridgeLR.onclick = () => copyBetweenPanes("left", "right");
  els.btnBridgeRL.onclick = () => copyBetweenPanes("right", "left");
  els.btnBridgeSwap.onclick = () => swapPanes();

  // Hidden file inputs
  els.inputUploadFiles.onchange = async () => {
    const files = Array.from(els.inputUploadFiles.files || []);
    els.inputUploadFiles.value = "";
    if (files.length === 0) return;
    const target = state.panes[state.uploadTargetPaneId] || state.panes.left;
    await uploadEntriesToPane(
      target,
      files.map((file) => ({ file, relPath: "" }))
    );
  };
  els.inputUploadFolder.onchange = async () => {
    const files = Array.from(els.inputUploadFolder.files || []);
    els.inputUploadFolder.value = "";
    if (files.length === 0) return;
    const target = state.panes[state.uploadTargetPaneId] || state.panes.left;
    const entries = files.map((file) => {
      const rp = file.webkitRelativePath || "";
      const dir = rp.includes("/") ? rp.slice(0, rp.lastIndexOf("/")) : "";
      return { file, relPath: dir };
    });
    await uploadEntriesToPane(target, entries);
  };

  // Bottom dock
  els.dockHeader.onclick = (e) => {
    if (e.target.closest("button")) return;
    setDockOpen(!state.dockOpen);
  };
  els.btnToggleDock.onclick = () => setDockOpen(!state.dockOpen);
  els.dockTabQueue.onclick = () => setDockTab("queue");
  els.dockTabLogs.onclick = () => setDockTab("logs");
  els.btnStopQueue.onclick = () => {
    state.stopRequested = true;
    showToast("Stopping remaining queue after the current file finishes", "warn");
  };
  els.chkZlp.onchange = () => {
    state.sendZlp = els.chkZlp.checked;
    for (const dev of state.devices.values()) {
      if (dev.client) dev.client.sendZlp = state.sendZlp;
    }
    addLog("info", `ZLP setting: ${state.sendZlp ? "ON" : "OFF"}`);
  };
  els.btnCopyLogs.onclick = async () => {
    const text = state.logs.map((l) => `[${l.ts}] [${l.level}] ${l.msg}`).join("\n");
    await navigator.clipboard?.writeText(text);
    showToast("Diagnostic logs copied", "ok");
  };
  els.btnClearLogs.onclick = () => {
    state.logs = [];
    els.logCount.textContent = "0";
    renderLogs();
  };

  // Preview buttons
  els.btnPreviewPrev.onclick = () => {
    if (state.previewIndex > 0) {
      state.previewIndex--;
      renderCurrentPreview();
    }
  };
  els.btnPreviewNext.onclick = () => {
    if (state.previewIndex < state.previewItems.length - 1) {
      state.previewIndex++;
      renderCurrentPreview();
    }
  };
  els.btnPreviewSave.onclick = () => {
    const item = state.previewItems[state.previewIndex];
    if (item) {
      copyBetweenPanes(state.previewPaneId, otherPaneId(state.previewPaneId), [item]);
    }
  };

  // Mobile pane tabs
  els.tabLeft.onclick = () => {
    els.tabLeft.classList.add("active");
    els.tabRight.classList.remove("active");
    paneEls.left.pane.classList.remove("mobile-hidden");
    paneEls.right.pane.classList.add("mobile-hidden");
    state.activePaneId = "left";
  };
  els.tabRight.onclick = () => {
    els.tabRight.classList.add("active");
    els.tabLeft.classList.remove("active");
    paneEls.right.pane.classList.remove("mobile-hidden");
    paneEls.left.pane.classList.add("mobile-hidden");
    state.activePaneId = "right";
  };
  if (window.innerWidth <= 900) paneEls.right.pane.classList.add("mobile-hidden");

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!els.modalPreview.classList.contains("hidden")) closeModal("modal-preview");
      else if (!els.modalGuide.classList.contains("hidden")) closeModal("modal-guide");
      else if (els.modalDialog.classList.contains("hidden")) {
        for (const p of PANE_IDS) {
          state.panes[p].selected.clear();
          if (isPaneReady(state.panes[p])) renderPaneFiles(state.panes[p]);
        }
      }
      return;
    }
    if (!els.modalPreview.classList.contains("hidden")) {
      if (e.key === "ArrowLeft" && state.previewIndex > 0) {
        state.previewIndex--;
        renderCurrentPreview();
      } else if (e.key === "ArrowRight" && state.previewIndex < state.previewItems.length - 1) {
        state.previewIndex++;
        renderCurrentPreview();
      }
      return;
    }
    if (
      document.activeElement?.tagName === "INPUT" ||
      document.activeElement?.tagName === "SELECT"
    ) {
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      const activePane = state.panes[state.activePaneId];
      if (activePane && isPaneReady(activePane)) {
        e.preventDefault();
        const other = state.panes[otherPaneId(activePane.id)];
        other.selected.clear();
        getFilteredPaneItems(activePane).forEach((it) => activePane.selected.add(it.key));
        renderPaneFiles(activePane);
        if (isPaneReady(other)) renderPaneFiles(other);
      }
    }
  });

  // WebUSB hot-unplug listener (handles each connected Android device independently)
  if ("usb" in navigator) {
    navigator.usb.addEventListener("disconnect", (e) => {
      if (state.connectingClient?.device === e.device) {
        cancelPendingConnect();
        addLog("warn", "USB cable disconnected during connection");
        showToast("Android device disconnected", "warn", 4000);
        return;
      }
      const match = [...state.devices.values()].find(
        (d) => d.type === "usb" && d.client?.device === e.device
      );
      if (match) {
        addLog("warn", `USB cable disconnected: ${match.name}`);
        showToast(`${match.name} disconnected`, "warn", 5000);
        disconnectDevice(match.id);
      }
    });
  }
}

/* --------------------------------------------------------------------------
   Init
   -------------------------------------------------------------------------- */
initTheme();
checkEnvironment();
bindEvents();
renderHeaderDevices();
updateAllPaneChrome();
