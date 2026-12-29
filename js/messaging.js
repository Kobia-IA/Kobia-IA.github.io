import {
  VAPID_KEY,
  firebaseConfig,
  isFirebaseConfigured,
  isVapidConfigured,
} from '../firebaseConfig.js';
import { FIREBASE_SDK_VERSION } from './constants.js';
import { isIosDevice, isStandaloneMode } from './utils.js';

let messagingPromise = null;
let swRegistrationPromise = null;

/**
 * Kiểm tra môi trường trình duyệt có hỗ trợ Web Push (Notification + ServiceWorker + PushManager) không.
 */
export function isWebPushSupported() {
  if (typeof window === 'undefined') return false;
  return (
    Boolean(window.isSecureContext) &&
    'serviceWorker' in navigator &&
    'Notification' in window &&
    'PushManager' in window
  );
}

/**
 * true nếu người dùng đang mở trên iPhone/iPad Safari thường (chưa Thêm vào Màn hình chính).
 */
export function needsIosHomeScreenInstall() {
  return isIosDevice() && !isStandaloneMode();
}

export function getNotificationPermission() {
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

/**
 * Đăng ký Service Worker hợp nhất `firebase-messaging-sw.js` (scope `./`)
 * tương thích đường dẫn con trên GitHub Pages.
 */
export async function registerMessagingServiceWorkerAsync() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    throw new Error('Trình duyệt không hỗ trợ Service Worker.');
  }

  if (!swRegistrationPromise) {
    swRegistrationPromise = navigator.serviceWorker
      .register('./firebase-messaging-sw.js', { scope: './' })
      .then(async (registration) => {
        if (registration.active) return registration;
        try {
          return await navigator.serviceWorker.ready;
        } catch {
          return registration;
        }
      })
      .catch((err) => {
        swRegistrationPromise = null;
        throw err;
      });
  }

  return swRegistrationPromise;
}

async function ensureMessagingAsync() {
  if (!isFirebaseConfigured) {
    throw new Error('Chưa cấu hình Firebase trong firebaseConfig.js.');
  }

  if (!messagingPromise) {
    messagingPromise = (async () => {
      const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
      const [appMod, msgMod] = await Promise.all([
        import(`${base}/firebase-app.js`),
        import(`${base}/firebase-messaging.js`),
      ]);

      const supported =
        typeof msgMod.isSupported === 'function' ? await msgMod.isSupported() : isWebPushSupported();
      if (!supported) {
        return null;
      }

      const app =
        appMod.getApps().length > 0
          ? appMod.getApp()
          : appMod.initializeApp(firebaseConfig);
      const messaging = msgMod.getMessaging(app);
      return { messaging, msgMod };
    })().catch((err) => {
      messagingPromise = null;
      throw err;
    });
  }

  return messagingPromise;
}

async function fetchFcmTokenInternalAsync() {
  if (!isVapidConfigured) {
    throw new Error(
      'Chưa dán VAPID_KEY vào firebaseConfig.js (lấy tại Firebase Console → Project settings → Cloud Messaging).'
    );
  }

  const registration = await registerMessagingServiceWorkerAsync();
  const ctx = await ensureMessagingAsync();
  if (!ctx) {
    throw new Error('Trình duyệt hiện tại không hỗ trợ Firebase Cloud Messaging.');
  }

  const token = await ctx.msgMod.getToken(ctx.messaging, {
    vapidKey: VAPID_KEY.trim(),
    serviceWorkerRegistration: registration,
  });

  if (!token) {
    throw new Error('Không lấy được FCM token từ trình duyệt. Hãy thử tải lại trang.');
  }

  return token;
}

/**
 * Xin quyền Notification (ngay trong sự kiện click của người dùng để iOS Safari chấp nhận),
 * đăng ký `firebase-messaging-sw.js` và lấy FCM token.
 */
export async function enableWebPushAsync() {
  if (needsIosHomeScreenInstall()) {
    return {
      status: 'needs-ios-install',
      token: null,
      message:
        'Trên iPhone, hãy bấm Chia sẻ → Thêm vào Màn hình chính rồi mở lại từ icon ngoài màn hình để bật thông báo nền.',
    };
  }

  if (!isWebPushSupported()) {
    return {
      status: 'unsupported',
      token: null,
      message:
        'Trình duyệt này chưa hỗ trợ Web Push nền (cần HTTPS hoặc bản iOS 16.4+ / Chrome / Edge mới).',
    };
  }

  // Xin quyền ngay trong user gesture (quan trọng trên Safari iOS 16.4+)
  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }

  if (permission === 'denied') {
    return {
      status: 'denied',
      token: null,
      message:
        'Thông báo đang bị chặn. Hãy mở cài đặt trình duyệt / iPhone để cho phép thông báo cho trang này.',
    };
  }

  if (permission !== 'granted') {
    return {
      status: 'default',
      token: null,
      message: 'Bạn chưa cấp quyền thông báo nền.',
    };
  }

  const token = await fetchFcmTokenInternalAsync();
  return {
    status: 'granted',
    token,
    message: 'Đã bật thông báo nền thành công!',
  };
}

/**
 * Làm mới FCM token im lặng khi người dùng đã cấp quyền từ trước và đã điền VAPID_KEY.
 */
export async function refreshExistingWebPushTokenAsync() {
  if (
    !isWebPushSupported() ||
    !isVapidConfigured ||
    !isFirebaseConfigured ||
    Notification.permission !== 'granted'
  ) {
    return null;
  }

  try {
    return await fetchFcmTokenInternalAsync();
  } catch (err) {
    console.error('[Squad Ping Web] Không làm mới được FCM token:', err);
    return null;
  }
}

/**
 * Đăng ký callback nhận message FCM khi tab đang mở (tránh im lặng nếu Worker gửi Web Push).
 */
export async function subscribeForegroundMessagesAsync(onPayload) {
  if (!isWebPushSupported() || !isFirebaseConfigured) return () => {};
  try {
    const ctx = await ensureMessagingAsync();
    if (!ctx || typeof ctx.msgMod.onMessage !== 'function') return () => {};
    return ctx.msgMod.onMessage(ctx.messaging, (payload) => {
      onPayload?.(payload);
    });
  } catch {
    return () => {};
  }
}
