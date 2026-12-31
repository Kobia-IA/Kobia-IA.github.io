/* Squad Ping Web — Firebase Cloud Messaging + PWA Service Worker (chạy nền) */
const FIREBASE_SDK_VERSION = '13.5.1';
const CACHE_NAME = 'squad-ping-web-v10';

const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './firebaseConfig.js',
  './js/constants.js',
  './js/hash.js',
  './js/utils.js',
  './js/storage.js',
  './js/audio.js',
  './js/firestore.js',
  './js/messaging.js',
  './js/voice.js',
  './js/discord.js',
  './js/app.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

// Cấu hình khớp với firebaseConfig.js (classic Service Worker dùng importScripts nên không ES-import trực tiếp được)
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDuwRnrsV_nDLBVH4G5v53lWzwRHhMO8ME',
  authDomain: 'squad-ping.firebaseapp.com',
  projectId: 'squad-ping',
  storageBucket: 'squad-ping.firebasestorage.app',
  messagingSenderId: '529607680709',
  appId: '1:529607680709:web:4513cf2cce9e668776c6ac',
  measurementId: 'G-1QQDBS0BQH',
};

let messagingInstance = null;

try {
  importScripts(
    `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-app-compat.js`
  );
  importScripts(
    `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}/firebase-messaging-compat.js`
  );

  if (typeof firebase !== 'undefined') {
    if (!firebase.apps || firebase.apps.length === 0) {
      firebase.initializeApp(FIREBASE_CONFIG);
    }
    messagingInstance = firebase.messaging();
  }
} catch (err) {
  console.error('[firebase-messaging-sw.js] Không nạp được Firebase Messaging SDK:', err);
}

if (messagingInstance) {
  messagingInstance.onBackgroundMessage((payload) => {
    const data = (payload && payload.data) || {};

    // Nếu payload đã có sẵn field `notification`, trình duyệt/FCM sẽ tự hiển thị
    // (tránh hiện trùng 2 thông báo cùng lúc trên Android/PC).
    if (payload && payload.notification && data.forceShowNotification !== 'true') {
      return;
    }

    const roomName = data.roomName || data.roomCode || 'Squad Ping';
    const nickname = data.nickname || data.senderName || 'Đồng đội';
    const gameName = data.gameName || 'Vào game ngay!';
    const message = data.message || 'Vào quẩy ngay anh em!';

    const title = data.title || `📞 [${roomName}] ${nickname} đang gọi!`;
    const body = data.body || `${gameName} - ${message}`;

    const options = {
      body,
      icon: './icons/icon-192.png',
      badge: './icons/favicon-32.png',
      vibrate: [280, 120, 280, 120, 420],
      tag: `squad-ping-${data.pingId || data.roomCode || 'call'}`,
      renotify: true,
      requireInteraction: true,
      data: {
        url: './',
        roomCode: data.roomCode || '',
        callId: data.callId || '',
        sentAt: data.sentAt || Date.now(),
      },
    };

    return self.registration.showNotification(title, options);
  });
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const noteData = (event.notification && event.notification.data) || {};
  const callId = noteData.callId ? String(noteData.callId) : '';
  const roomCode = noteData.roomCode ? String(noteData.roomCode) : '';
  const params = new URLSearchParams({ acceptCall: '1' });
  if (callId) params.set('callId', callId);
  if (roomCode) params.set('roomCode', roomCode);
  const targetUrl = `./?${params.toString()}`;
  const absoluteTarget = new URL(targetUrl, self.registration.scope).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (client.url.startsWith(self.registration.scope) && 'focus' in client) {
            client.postMessage({
              type: 'ACCEPT_INCOMING_CALL',
              callId,
              roomCode,
            });
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(absoluteTarget);
        }
        return undefined;
      })
  );
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .catch(() => {
        // Không chặn cài đặt SW nếu một tài nguyên phụ chưa tải được
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Bỏ qua request ngoài origin (Firebase Firestore, FCM, gstatic SDK, Cloudflare Worker...)
  if (url.origin !== self.location.origin) return;

  const isIcon = url.pathname.includes('/icons/');

  if (isIcon) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response && response.ok) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return response;
          })
      )
    );
    return;
  }

  // Network-first cho HTML/CSS/JS/firebaseConfig.js để khi push bản mới luôn cập nhật ngay
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(request).then((cached) => {
          if (cached) return cached;
          if (request.mode === 'navigate') {
            return caches.match('./index.html');
          }
          return Response.error();
        })
      )
  );
});
