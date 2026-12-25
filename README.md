# MTP Bridge

A zero-dependency web app built with plain **HTML, CSS, and JavaScript** that transfers photos and videos directly between Android™ devices and your computer (macOS, Linux, or ChromeOS) — or directly between Android™ devices using Chrome on Android over a USB-C / OTG cable — via the **WebUSB API** and the **MTP (Media Transfer Protocol)**.

**Live App:** https://horo-t.github.io/mtp-bridge/

## Files

- `index.html` — Layout, symmetric dual-pane browser, transfer dock, and modals
- `styles.css` — Light / dark theme styling
- `mtp.js` — Zero-dependency MTP / PTP (ISO 15740) protocol engine over WebUSB
- `app.js` — Dual-pane UI, transfer queue, File System Access API integration, and Demo Mode
- `.nojekyll` — Disables Jekyll processing on GitHub Pages so static files are served directly
- `LICENSE` — MIT License
- `tests/mtp.test.mjs` — Automated protocol, streaming, and static-integrity test suite (Node.js built-in test runner)

## Supported Platforms

- **macOS, Linux, and ChromeOS** (**Google Chrome**, **Microsoft Edge**, or **Opera**): Full support for WebUSB MTP transfers and Local Folder browsing (File System Access API).
- **Android™** (**Google Chrome**): Connect directly to another Android™ device using a data-capable USB-C / OTG cable (set the target phone's USB mode to **File Transfer (MTP)**). Because Chrome for Android does not support the File System Access API (`showDirectoryPicker`), use standard browser downloads and the **Upload / Send Files** picker instead of Local Folder browsing.
- **Windows**: Windows' built-in MTP driver claims the USB interface, so WebUSB is blocked unless the driver is replaced with WinUSB.
- **Safari / Firefox**: Not supported (no WebUSB API).

## Running Locally

WebUSB requires a secure context (`https://` or `http://localhost`).

```bash
python3 -m http.server 8080
```

Open `http://localhost:8080` in **Google Chrome** (desktop or Android), **Edge**, or **Opera**.

## Hosting on GitHub Pages

All asset paths are relative and require no build step:

1. Push the repository to GitHub (public repository for free GitHub Pages).
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**, select the `main` branch and `/ (root)` folder, and click **Save**.
4. Open `https://horo-t.github.io/mtp-bridge/` in Chrome.

## Connection Tips

### General & Android-to-Android (USB-C / OTG)

1. Connect the target Android™ phone with a data-capable USB cable (or USB-C / OTG cable from another Android™ phone running Chrome) and unlock its screen.
2. On the target phone, tap the USB notification and select **File Transfer (MTP)**.
3. On Android-to-Android connections, make sure the phone running Chrome is acting as the USB host (controlling the connection) and the target phone is in **File Transfer (MTP)** mode.

### macOS

If claiming the USB interface fails on macOS:

1. Quit **Preview**, **Photos**, **Image Capture**, **OpenMTP**, **Android File Transfer**, and **Android Studio** (and run `adb kill-server` if needed).
2. Check which process holds the USB interface in Terminal:

```bash
ioreg -l -w0 -r -c IOUSBHostInterface | grep -E '^\+-o |UsbExclusiveOwner'
```

## Features

- **Multiple Android™ devices & symmetric dual panes**: Connect two or more MTP devices at the same time and assign any connected device or Local Folder to either the Left or Right pane (with one-click Swap `⇄`).
- **Device ↔ Device direct copy**: Streams files directly between two connected Android™ devices in 512 KB chunks without buffering large videos in RAM — or copy directly from an Android™ phone running Chrome to/from another Android™ phone over USB-C / OTG.
- **Device ↔ Local Folder transfers**: Streaming downloads via `GetPartialObject64` / `GetPartialObject` / `GetObject` (>4 GB safe) directly to disk via the File System Access API (with automatic browser download fallback on Android Chrome), and streaming uploads via `SendObjectInfo` + `SendObject` with ZLP handling.
- **Unified device & local browser UI**: Identical Grid & List views, lazy image/video thumbnails, type filter (`All / Images / Videos / Folders`), search, sort, breadcrumbs, preview lightbox, rename, delete, new folder, and file manager or cross-pane drag & drop.
- **Conflict handling**: Safe overwrite on MTP devices (temp upload → rename backup → rename into place → delete backup), keep both, or skip.
- **Diagnostic logs & timeout guard**: Step-by-step USB/MTP handshake logs, 10-second handshake timeout with Cancel button, and configurable ZLP toggle.
- **100% local privacy**: All transfers happen directly over USB in your browser. No files, metadata, or device information are sent to any server.

## Running Tests

Requires Node.js 22+ (no external packages needed):

```bash
node --experimental-vm-modules --test tests/mtp.test.mjs
```

## Disclaimer

This software is provided **"as is"**, without warranty of any kind, express or implied, including but not limited to the warranties of merchantability, fitness for a particular purpose, and non-infringement.

You use this software entirely at your own risk. In no event shall the authors or copyright holders be liable or provide any compensation for any data loss, file corruption, device malfunction, or any other direct, indirect, incidental, special, or consequential damages arising from or in connection with the use of, or inability to use, this software. Always keep independent backups of important files.

## Trademarks

Android is a trademark of Google LLC. This project is independent and is not affiliated with, endorsed by, or sponsored by Google LLC.

## License

Released under the [MIT License](./LICENSE).
