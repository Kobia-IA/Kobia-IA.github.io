'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  ipcMain,
  nativeImage,
  session,
  shell,
} = require('electron');

const APP_ID = 'com.squadping.desktop';
const APP_URL = 'https://kobia-ia.github.io';
const APP_ORIGIN = new URL(APP_URL).origin;
const APP_ROOT = path.resolve(__dirname, '..');
const START_HIDDEN_ARG = '--hidden';

// Cho phép Web Audio API tự phát chuông và giữ timer/audio sống khi thu nhỏ app hoặc chơi game fullscreen
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let hasShownTrayBalloon = false;
const activeNotifications = new Set();

// Chặn mở nhiều cửa sổ trùng nhau (Single Instance Lock)
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  showMainWindow();
});

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getAppIconPath() {
  const unpackedIco = path.join(process.resourcesPath || '', 'app.asar.unpacked', 'icons', 'icon.ico');
  if (app.isPackaged && fs.existsSync(unpackedIco)) {
    return unpackedIco;
  }
  const localIco = path.join(APP_ROOT, 'icons', 'icon.ico');
  if (fs.existsSync(localIco)) {
    return localIco;
  }
  return path.join(APP_ROOT, 'icons', 'icon-192.png');
}

function getAppIconImage(size = null) {
  const iconPath = getAppIconPath();
  let img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) {
    img = nativeImage.createFromPath(path.join(APP_ROOT, 'icons', 'icon-192.png'));
  }
  if (!img.isEmpty() && size) {
    return img.resize({ width: size, height: size });
  }
  return img;
}

function readSettingsPath() {
  return path.join(app.getPath('userData'), 'desktop-settings.json');
}

function loadDesktopSettings() {
  try {
    const raw = fs.readFileSync(readSettingsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      openAtLogin: Boolean(parsed.openAtLogin),
    };
  } catch {
    return { openAtLogin: false };
  }
}

function saveDesktopSettings(settings) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(readSettingsPath(), JSON.stringify(settings, null, 2), 'utf8');
  } catch (err) {
    console.error('[Squad Ping Desktop] Không lưu được desktop-settings.json:', err);
  }
}

function getOpenAtLogin() {
  if (app.isPackaged) {
    try {
      return Boolean(app.getLoginItemSettings({ args: [START_HIDDEN_ARG] }).openAtLogin);
    } catch {
      return loadDesktopSettings().openAtLogin;
    }
  }
  return loadDesktopSettings().openAtLogin;
}

function setOpenAtLogin(enabled) {
  const next = Boolean(enabled);
  saveDesktopSettings({ openAtLogin: next });

  // Chỉ đăng ký vào Windows Startup khi đang chạy bản đóng gói (.exe) để không ghi nhầm electron.exe
  if (app.isPackaged) {
    try {
      app.setLoginItemSettings({
        openAtLogin: next,
        path: process.execPath,
        args: [START_HIDDEN_ARG],
      });
    } catch (err) {
      console.error('[Squad Ping Desktop] Không cập nhật được openAtLogin:', err);
    }
  }

  updateTrayMenu();
  return getOpenAtLogin();
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
}

function showNativeNotification({ title, body }) {
  if (!Notification.isSupported()) return;

  const safeTitle = String(title || 'Squad Ping').trim() || 'Squad Ping';
  const safeBody = String(body || '').trim();
  const note = new Notification({
    title: safeTitle,
    body: safeBody,
    icon: getAppIconImage(),
    silent: true, // Chuông đã do Web Audio API phát trực tiếp với backgroundThrottling: false
  });

  activeNotifications.add(note);
  note.on('click', () => {
    showMainWindow();
  });
  note.on('close', () => {
    activeNotifications.delete(note);
  });
  note.show();
}

function configurePermissions() {
  const allowedPermissions = new Set([
    'notifications',
    'clipboard-read',
    'clipboard-sanitized-write',
    'media',
  ]);

  const ses = session.defaultSession;
  ses.setPermissionCheckHandler((_webContents, permission) => {
    return allowedPermissions.has(permission);
  });

  ses.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    if (permission === 'media') {
      const wantsAudio =
        !details ||
        !Array.isArray(details.mediaTypes) ||
        details.mediaTypes.length === 0 ||
        details.mediaTypes.includes('audio');
      callback(wantsAudio);
      return;
    }
    callback(allowedPermissions.has(permission));
  });
}

async function clearWebCacheLightly() {
  const ses = session.defaultSession;
  try {
    await ses.clearCache();
  } catch (err) {
    console.error('[Squad Ping Desktop] Không xóa được HTTP cache:', err);
  }
  // Xóa thêm CacheStorage của PWA Service Worker để luôn nhận bản mới sau khi git push
  // (không xóa localStorage / IndexedDB nên vẫn giữ nguyên biệt danh & phòng hiện tại).
  try {
    await ses.clearStorageData({ storages: ['cachestorage'] });
  } catch (err) {
    console.error('[Squad Ping Desktop] Không xóa được CacheStorage:', err);
  }
}

async function reloadApp({ clearCache = true, focus = false } = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (focus) {
    showMainWindow();
  }
  if (clearCache) {
    await clearWebCacheLightly();
  }
  try {
    await mainWindow.loadURL(APP_URL);
  } catch (err) {
    console.error('[Squad Ping Desktop] Lỗi khi tải lại trang:', err);
  }
}

function buildOfflineFallbackDataUrl(errorCode, errorDescription) {
  const detail = errorDescription
    ? `${errorDescription} (${errorCode})`
    : `Mã lỗi ${errorCode}`;

  const html = `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Squad Ping — Mất kết nối</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
        background: radial-gradient(500px 320px at 50% 0%, rgba(255,46,81,0.16), transparent 70%), #080b12;
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .card {
        width: 100%;
        max-width: 340px;
        text-align: center;
        background: #121826;
        border: 1px solid rgba(148,163,184,0.22);
        border-radius: 22px;
        padding: 28px 22px;
        box-shadow: 0 20px 50px rgba(0,0,0,0.45);
      }
      .badge {
        width: 58px;
        height: 58px;
        margin: 0 auto 14px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(255,46,81,0.14);
        border: 1px solid rgba(255,46,81,0.38);
        color: #fb7185;
      }
      h1 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 800;
      }
      p {
        margin: 0 0 6px;
        font-size: 13.5px;
        line-height: 1.48;
        color: #94a3b8;
      }
      .code {
        margin: 8px 0 20px;
        font-size: 11.5px;
        color: #64748b;
        word-break: break-word;
      }
      button {
        width: 100%;
        min-height: 46px;
        border: none;
        border-radius: 14px;
        background: linear-gradient(135deg, #00d4ff, #0284c7);
        color: #ffffff;
        font-size: 14.5px;
        font-weight: 800;
        cursor: pointer;
        box-shadow: 0 8px 22px rgba(0,229,255,0.25);
      }
      button:active { transform: scale(0.98); }
    </style>
  </head>
  <body>
    <main class="card">
      <div class="badge" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
          <line x1="1" y1="1" x2="23" y2="23" />
          <path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55" />
          <path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39" />
          <path d="M10.71 5.05A16 16 0 0 1 22.58 9" />
          <path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88" />
          <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
          <line x1="12" y1="20" x2="12.01" y2="20" />
        </svg>
      </div>
      <h1>Không có kết nối mạng</h1>
      <p>Không tải được Squad Ping từ <b>kobia-ia.github.io</b>. Hãy kiểm tra Internet rồi bấm thử lại.</p>
      <div class="code">${escapeHtml(detail)}</div>
      <button type="button" id="retryBtn">Thử lại</button>
    </main>
    <script>
      document.getElementById('retryBtn').addEventListener('click', function () {
        if (window.squadPingDesktop && typeof window.squadPingDesktop.reloadApp === 'function') {
          window.squadPingDesktop.reloadApp();
        } else {
          window.location.href = ${JSON.stringify(APP_URL)};
        }
      });
    </script>
  </body>
</html>`;

  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function updateTrayMenu() {
  if (!tray) return;

  const autoLaunchChecked = getOpenAtLogin();
  const autoLaunchLabel = app.isPackaged
    ? 'Khởi động cùng Windows'
    : 'Khởi động cùng Windows (áp dụng khi build .exe)';

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Mở Squad Ping',
      click: () => showMainWindow(),
    },
    {
      label: 'Tải lại trang',
      click: () => {
        void reloadApp({ clearCache: true, focus: true });
      },
    },
    {
      label: autoLaunchLabel,
      type: 'checkbox',
      checked: autoLaunchChecked,
      click: (menuItem) => {
        setOpenAtLogin(menuItem.checked);
      },
    },
    { type: 'separator' },
    {
      label: 'Thoát hẳn',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

function createTray() {
  const trayIcon = getAppIconImage(16);
  tray = new Tray(trayIcon);
  tray.setToolTip('Squad Ping — Đang chạy nền nhận cuộc gọi');
  tray.on('double-click', () => {
    showMainWindow();
  });
  updateTrayMenu();
}

function applyDesktopEnhancements(win) {
  // Ẩn các thẻ chỉ dành cho trình duyệt web/iPhone mà không cần sửa file web gốc
  win.webContents.on('did-finish-load', () => {
    const currentUrl = win.webContents.getURL() || '';
    if (!currentUrl.startsWith(APP_ORIGIN)) return;

    win.webContents
      .insertCSS('#webPushCard, #installPwaBtn, #iosBanner, #iosGuideBtn { display: none !important; }')
      .catch(() => {});

    // Cầu nối navigator.serviceWorker.ready sang Notification gốc của Electron để khi ẩn
    // xuống khay hệ thống vẫn bật thông báo Windows Native Toast ổn định & bấm mở lại app.
    win.webContents
      .executeJavaScript(`
        (() => {
          if (!window.squadPingDesktop || !window.squadPingDesktop.isDesktop) return;
          if (window.__squadPingSwBridgeApplied) return;
          window.__squadPingSwBridgeApplied = true;
          if (navigator.serviceWorker) {
            const fakeRegistration = {
              showNotification(title, options) {
                window.squadPingDesktop.showNotification({
                  title: String(title || 'Squad Ping'),
                  body: String((options && options.body) || ''),
                });
                return Promise.resolve();
              },
            };
            try {
              Object.defineProperty(navigator.serviceWorker, 'ready', {
                configurable: true,
                get: () => Promise.resolve(fakeRegistration),
              });
            } catch {}
          }
        })();
      `)
      .catch(() => {});
  });

  // Hiển thị trang thông báo gọn + nút "Thử lại" nếu mất mạng khi mở app
  win.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame) return;
      if (errorCode === -3) return; // ERR_ABORTED khi người dùng tự reload/chuyển trang
      if (validatedURL && validatedURL.startsWith('data:')) return;

      const fallbackUrl = buildOfflineFallbackDataUrl(errorCode, errorDescription);
      void win.loadURL(fallbackUrl);
    }
  );

  // Hỗ trợ nhấn F5 hoặc Ctrl+R để xóa cache & tải bản mới nhanh
  win.webContents.on('before-input-event', (event, input) => {
    const isReloadKey =
      input.type === 'keyDown' &&
      (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r'));
    if (isReloadKey) {
      event.preventDefault();
      void reloadApp({ clearCache: true });
    }
  });
}

function createMainWindow() {
  const startHidden = process.argv.includes(START_HIDDEN_ARG);

  mainWindow = new BrowserWindow({
    width: 440,
    height: 780,
    minWidth: 380,
    minHeight: 620,
    show: !startHidden,
    title: 'Squad Ping',
    backgroundColor: '#09090B',
    autoHideMenuBar: true,
    icon: getAppIconImage(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  // Mở liên kết ngoài (https:// hoặc discord:// deep link) bằng ứng dụng mặc định của Windows
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:|discord:)/i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith(APP_ORIGIN) && !targetUrl.startsWith('data:text/html')) {
      event.preventDefault();
      if (/^(https?:|discord:)/i.test(targetUrl)) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  applyDesktopEnhancements(mainWindow);

  // Khi bấm X: thu nhỏ xuống khay hệ thống để vẫn kết nối Firestore & đổ chuông nền
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      if (!hasShownTrayBalloon && tray && typeof tray.displayBalloon === 'function') {
        hasShownTrayBalloon = true;
        try {
          tray.displayBalloon({
            title: 'Squad Ping đang chạy nền',
            content: 'Bấm đúp vào icon dưới khay hệ thống để mở lại, hoặc chuột phải → Thoát hẳn.',
            iconType: 'info',
          });
        } catch {
          // Một số bản Windows tắt balloon cũ — bỏ qua
        }
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void reloadApp({ clearCache: true });
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:get-auto-launch', () => getOpenAtLogin());
  ipcMain.handle('desktop:set-auto-launch', (_event, enabled) => setOpenAtLogin(enabled));
  ipcMain.on('desktop:notify', (_event, payload) => {
    showNativeNotification(payload || {});
  });
  ipcMain.on('desktop:focus-window', () => {
    showMainWindow();
  });
  ipcMain.on('desktop:reload-app', () => {
    void reloadApp({ clearCache: true, focus: true });
  });
}

app.whenReady().then(() => {
  app.setAppUserModelId(APP_ID);
  configurePermissions();
  registerIpcHandlers();
  createMainWindow();
  createTray();

  app.on('activate', () => {
    showMainWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => {
  // Giữ app chạy nền trong System Tray trên Windows cho tới khi chọn "Thoát hẳn"
  if (process.platform === 'darwin' && isQuitting) {
    app.quit();
  }
});
