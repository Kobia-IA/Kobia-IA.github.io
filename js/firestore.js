import { firebaseConfig, isFirebaseConfigured } from '../firebaseConfig.js';
import {
  EXPO_PUSH_API_URL,
  FIREBASE_SDK_VERSION,
  FIRESTORE_COLLECTIONS,
  NOTIFICATION_CATEGORY_ID,
  NOTIFICATION_CHANNEL_ID,
  NOTIFICATION_SOUND_FILE,
  PING_HISTORY_LIMIT,
  PUSH_TTL_SECONDS,
  WEB_PUSH_API_URL,
} from './constants.js';
import { hashRoomPassword } from './hash.js';
import {
  generateRoomCode,
  isValidExpoPushToken,
  isValidRoomCode,
  normalizeRoomCode,
} from './utils.js';

let sdkPromise = null;

async function ensureFirestoreAsync() {
  if (!isFirebaseConfigured) {
    throw new Error('Firebase Firestore chưa được cấu hình trong firebaseConfig.js.');
  }

  if (!sdkPromise) {
    sdkPromise = (async () => {
      const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
      const [appMod, fsMod] = await Promise.all([
        import(`${base}/firebase-app.js`),
        import(`${base}/firebase-firestore.js`),
      ]);
      const app =
        appMod.getApps().length > 0
          ? appMod.getApp()
          : appMod.initializeApp(firebaseConfig);
      const db = fsMod.getFirestore(app);
      return { db, fs: fsMod };
    })().catch((err) => {
      sdkPromise = null;
      throw new Error(
        err instanceof Error
          ? `Không tải được Firebase SDK: ${err.message}`
          : 'Không tải được Firebase SDK từ CDN.'
      );
    });
  }

  return sdkPromise;
}

function extractCreatedAtMs(rawCreatedAt, fallbackMs) {
  if (rawCreatedAt && typeof rawCreatedAt.toMillis === 'function') {
    return rawCreatedAt.toMillis();
  }
  if (typeof fallbackMs === 'number' && Number.isFinite(fallbackMs)) {
    return fallbackMs;
  }
  return Date.now();
}

function mapRoomSnapshot(code, data) {
  const passwordHash = typeof data.passwordHash === 'string' ? data.passwordHash : '';
  return {
    code: typeof data.code === 'string' ? data.code.toUpperCase() : code.toUpperCase(),
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : `Phòng ${code}`,
    hasPassword: passwordHash.length > 0,
    createdBy: typeof data.createdBy === 'string' ? data.createdBy : '',
    createdAtMs: extractCreatedAtMs(data.createdAt, data.createdAtMs),
  };
}

/**
 * Tạo phòng mới trên collection `rooms` — doc ID là mã phòng 6 ký tự in hoa.
 */
export async function createRoomAsync({ name, password, createdBy }) {
  const { db, fs } = await ensureFirestoreAsync();
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2) {
    throw new Error('Tên phòng cần ít nhất 2 ký tự.');
  }

  let chosenCode = '';
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const candidate = generateRoomCode();
    const roomRef = fs.doc(db, FIRESTORE_COLLECTIONS.ROOMS, candidate);
    const existing = await fs.getDoc(roomRef);
    if (!existing.exists()) {
      chosenCode = candidate;
      break;
    }
  }

  if (!chosenCode) {
    throw new Error('Không tạo được mã phòng mới, vui lòng thử lại.');
  }

  const passwordHash = hashRoomPassword(chosenCode, password);
  const cleanCreator = String(createdBy || '').trim();
  const nowMs = Date.now();

  await fs.setDoc(fs.doc(db, FIRESTORE_COLLECTIONS.ROOMS, chosenCode), {
    name: cleanName,
    code: chosenCode,
    passwordHash,
    createdAt: fs.serverTimestamp(),
    createdAtMs: nowMs,
    createdBy: cleanCreator,
  });

  return {
    code: chosenCode,
    name: cleanName,
    hasPassword: passwordHash.length > 0,
    createdBy: cleanCreator,
    createdAtMs: nowMs,
  };
}

/**
 * Kiểm tra mã phòng và mật khẩu trên Firestore để tham gia phòng.
 */
export async function joinRoomAsync({ roomCode, password }) {
  const { db, fs } = await ensureFirestoreAsync();
  const normalized = normalizeRoomCode(roomCode);
  if (!isValidRoomCode(normalized)) {
    throw new Error('Mã phòng phải gồm đúng 6 ký tự chữ hoặc số.');
  }

  const roomSnap = await fs.getDoc(fs.doc(db, FIRESTORE_COLLECTIONS.ROOMS, normalized));
  if (!roomSnap.exists()) {
    throw new Error(`Không tìm thấy phòng "${normalized}". Kiểm tra lại mã phòng nhé!`);
  }

  const data = roomSnap.data();
  const storedHash = typeof data.passwordHash === 'string' ? data.passwordHash : '';
  if (storedHash.length > 0) {
    const inputHash = hashRoomPassword(normalized, password);
    if (inputHash !== storedHash) {
      throw new Error('Mật khẩu phòng không chính xác.');
    }
  }

  return mapRoomSnapshot(normalized, data);
}

/**
 * Tải thông tin phòng để kiểm tra lại phòng đã lưu khi mở lại trang.
 */
export async function getRoomByCodeAsync(roomCode) {
  if (!isFirebaseConfigured) return null;
  const normalized = normalizeRoomCode(roomCode);
  if (!isValidRoomCode(normalized)) return null;

  const { db, fs } = await ensureFirestoreAsync();
  const roomSnap = await fs.getDoc(fs.doc(db, FIRESTORE_COLLECTIONS.ROOMS, normalized));
  if (!roomSnap.exists()) return null;
  return mapRoomSnapshot(normalized, roomSnap.data());
}

export function isWebPushApiConfigured() {
  return (
    typeof WEB_PUSH_API_URL === 'string' &&
    /^https?:\/\//i.test(WEB_PUSH_API_URL.trim()) &&
    !WEB_PUSH_API_URL.includes('DAN_URL_') &&
    !WEB_PUSH_API_URL.includes('YOUR_')
  );
}

/**
 * Lưu thiết bị web vào collection `devices` với `platform: "web"`.
 * Trường `token` để chuỗi rỗng để app Android vẫn đếm đúng số thiết bị
 * nhưng không gửi nhầm Expo Push sang document web.
 */
export async function upsertWebDeviceAsync(deviceId, nickname, roomCode, webPushToken = '') {
  if (!isFirebaseConfigured || !deviceId) return;
  const { db, fs } = await ensureFirestoreAsync();
  const cleanName = String(nickname || '').trim();
  const cleanWebToken = String(webPushToken || '').trim();
  const ref = fs.doc(db, FIRESTORE_COLLECTIONS.DEVICES, deviceId);

  const payload = {
    deviceId,
    token: '',
    platform: 'web',
    nickname: cleanName,
    roomCode: roomCode ? normalizeRoomCode(roomCode) : fs.deleteField(),
    updatedAt: fs.serverTimestamp(),
    updatedAtMs: Date.now(),
  };

  if (cleanWebToken) {
    payload.webPushToken = cleanWebToken;
    payload.webPushUpdatedAt = fs.serverTimestamp();
  }

  await fs.setDoc(ref, payload, { merge: true });
}

/**
 * Lưu/cập nhật riêng trường `webPushToken` trên document thiết bị hiện tại
 * (giữ nguyên `platform: 'web'`, `roomCode`, `nickname`).
 */
export async function saveWebPushTokenAsync(deviceId, webPushToken, nickname = '', roomCode = null) {
  if (!isFirebaseConfigured || !deviceId) return;
  const cleanToken = String(webPushToken || '').trim();
  if (!cleanToken) return;

  const { db, fs } = await ensureFirestoreAsync();
  const ref = fs.doc(db, FIRESTORE_COLLECTIONS.DEVICES, deviceId);

  const payload = {
    deviceId,
    token: '',
    platform: 'web',
    webPushToken: cleanToken,
    webPushUpdatedAt: fs.serverTimestamp(),
    updatedAt: fs.serverTimestamp(),
    updatedAtMs: Date.now(),
  };

  const cleanName = String(nickname || '').trim();
  if (cleanName) {
    payload.nickname = cleanName;
  }
  if (roomCode) {
    payload.roomCode = normalizeRoomCode(roomCode);
  }

  await fs.setDoc(ref, payload, { merge: true });
}

/**
 * Xóa trường `roomCode` trên thiết bị web khi rời phòng.
 */
export async function leaveWebDeviceRoomAsync(deviceId) {
  if (!isFirebaseConfigured || !deviceId) return;
  const { db, fs } = await ensureFirestoreAsync();
  const ref = fs.doc(db, FIRESTORE_COLLECTIONS.DEVICES, deviceId);

  await fs.setDoc(
    ref,
    {
      platform: 'web',
      roomCode: fs.deleteField(),
      updatedAt: fs.serverTimestamp(),
      updatedAtMs: Date.now(),
    },
    { merge: true }
  );
}

function extractDeviceExpoToken(data) {
  if (!data || typeof data !== 'object') return '';
  const candidates = [data.expoPushToken, data.token];
  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (isValidExpoPushToken(trimmed)) {
        return trimmed;
      }
    }
  }
  return '';
}

function extractDeviceWebPushToken(data) {
  if (!data || typeof data !== 'object') return '';
  if (typeof data.webPushToken === 'string') {
    const trimmed = data.webPushToken.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return '';
}

/**
 * Truy vấn trực tiếp collection `devices` để lấy đồng thời:
 * - `expoTokens`: các thiết bị Android có `expoPushToken` hoặc `token` bắt đầu bằng `ExponentPushToken[`
 * - `webPushTokens`: các thiết bị Web khác trong phòng có `webPushToken` (FCM)
 */
export async function fetchRoomPushTargetsAsync(roomCode, excludeDeviceId = '') {
  if (!isFirebaseConfigured || !roomCode) {
    return { expoTokens: [], webPushTokens: [] };
  }
  const { db, fs } = await ensureFirestoreAsync();
  const normalized = normalizeRoomCode(roomCode);
  const q = fs.query(
    fs.collection(db, FIRESTORE_COLLECTIONS.DEVICES),
    fs.where('roomCode', '==', normalized)
  );

  const snapshot = await fs.getDocs(q);
  const expoTokens = new Set();
  const webPushTokens = new Set();

  snapshot.forEach((docSnap) => {
    if (excludeDeviceId && docSnap.id === excludeDeviceId) return;
    const data = docSnap.data();
    const expoToken = extractDeviceExpoToken(data);
    if (expoToken) {
      expoTokens.add(expoToken);
    }
    const webToken = extractDeviceWebPushToken(data);
    if (webToken) {
      webPushTokens.add(webToken);
    }
  });

  return {
    expoTokens: Array.from(expoTokens),
    webPushTokens: Array.from(webPushTokens),
  };
}

/**
 * Truy vấn trực tiếp collection `devices` để lấy tất cả Expo Push Token
 * (`expoPushToken` hoặc `token`) của các máy Android đang cùng `roomCode`.
 */
export async function fetchRoomAndroidPushTokensAsync(roomCode, excludeDeviceId = '') {
  const { expoTokens } = await fetchRoomPushTargetsAsync(roomCode, excludeDeviceId);
  return expoTokens;
}

/**
 * Lắng nghe realtime số thiết bị trong phòng (tách rõ máy app Android và máy web).
 */
export async function subscribeRoomDevicesAsync(roomCode, onUpdate, onError) {
  const { db, fs } = await ensureFirestoreAsync();
  const normalized = normalizeRoomCode(roomCode);
  const q = fs.query(
    fs.collection(db, FIRESTORE_COLLECTIONS.DEVICES),
    fs.where('roomCode', '==', normalized)
  );

  return fs.onSnapshot(
    q,
    (snapshot) => {
      let webCount = 0;
      let androidCount = 0;
      const expoTokens = new Set();
      const webPushTokens = new Set();

      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const isWeb = data.platform === 'web';
        if (isWeb) {
          webCount += 1;
        } else {
          androidCount += 1;
        }
        const token = extractDeviceExpoToken(data);
        if (token) {
          expoTokens.add(token);
        }
        const webToken = extractDeviceWebPushToken(data);
        if (webToken) {
          webPushTokens.add(webToken);
        }
      });

      onUpdate({
        totalCount: snapshot.size,
        webCount,
        androidCount,
        expoTokens: Array.from(expoTokens),
        webPushTokens: Array.from(webPushTokens),
      });
    },
    (error) => {
      onError?.(error);
    }
  );
}

function mapActiveCall(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const callId = typeof raw.callId === 'string' ? raw.callId.trim() : String(raw.callId || '').trim();
  if (!callId) return null;
  const fallbackMs = /^\d{10,}$/.test(callId) ? Number(callId) : 0;
  return {
    callId,
    callerId: typeof raw.callerId === 'string' ? raw.callerId.trim() : '',
    callerName: typeof raw.callerName === 'string' ? raw.callerName.trim() : 'Đồng đội',
    status:
      raw.status === 'ringing' || raw.status === 'accepted' || raw.status === 'ended'
        ? raw.status
        : 'ended',
    createdAtMs: extractCreatedAtMs(raw.createdAt, fallbackMs),
    acceptedBy: typeof raw.acceptedBy === 'string' ? raw.acceptedBy.trim() : null,
    acceptedByName: typeof raw.acceptedByName === 'string' ? raw.acceptedByName.trim() : '',
  };
}

/**
 * Ghi trạng thái cuộc gọi mới `activeCall` lên document `rooms/{roomCode}` (merge, không mất field phòng).
 */
export async function startActiveCallAsync(roomCode, { callId, callerId, callerName }) {
  if (!isFirebaseConfigured || !roomCode) return null;
  const { db, fs } = await ensureFirestoreAsync();
  const normalized = normalizeRoomCode(roomCode);
  const cleanCallId = String(callId || Date.now().toString());
  const nowMs = Date.now();
  const activeCall = {
    callId: cleanCallId,
    callerId: String(callerId || '').trim(),
    callerName: String(callerName || '').trim() || 'Đồng đội',
    status: 'ringing',
    createdAt: nowMs,
    acceptedBy: null,
    acceptedByName: '',
  };

  await fs.setDoc(
    fs.doc(db, FIRESTORE_COLLECTIONS.ROOMS, normalized),
    { activeCall },
    { merge: true }
  );

  return {
    ...activeCall,
    createdAtMs: nowMs,
  };
}

/**
 * Cập nhật `activeCall.status = 'accepted'` và `acceptedBy = deviceId` khi người nhận đồng ý.
 */
export async function acceptActiveCallAsync(
  roomCode,
  { acceptedBy, acceptedByName = '', expectedCallId = '' }
) {
  if (!isFirebaseConfigured || !roomCode) return null;
  const { db, fs } = await ensureFirestoreAsync();
  const normalized = normalizeRoomCode(roomCode);
  const roomRef = fs.doc(db, FIRESTORE_COLLECTIONS.ROOMS, normalized);

  const snap = await fs.getDoc(roomRef);
  const existing = snap.exists() ? mapActiveCall(snap.data().activeCall) : null;
  const cleanAccepter = String(acceptedBy || '').trim();
  const cleanAccepterName = String(acceptedByName || '').trim() || 'Đồng đội';

  if (existing && (!expectedCallId || existing.callId === expectedCallId)) {
    await fs.updateDoc(roomRef, {
      'activeCall.status': 'accepted',
      'activeCall.acceptedBy': cleanAccepter,
      'activeCall.acceptedByName': cleanAccepterName,
    });
    return {
      ...existing,
      status: 'accepted',
      acceptedBy: cleanAccepter,
      acceptedByName: cleanAccepterName,
    };
  }

  // Fallback nếu người gọi dùng bản app cũ chưa ghi field `activeCall`
  const fallbackCallId = String(expectedCallId || Date.now().toString());
  const nowMs = Date.now();
  const activeCall = {
    callId: fallbackCallId,
    callerId: existing?.callerId || '',
    callerName: existing?.callerName || '',
    status: 'accepted',
    createdAt: nowMs,
    acceptedBy: cleanAccepter,
    acceptedByName: cleanAccepterName,
  };
  await fs.setDoc(roomRef, { activeCall }, { merge: true });
  return { ...activeCall, createdAtMs: nowMs };
}

/**
 * Đánh dấu `activeCall.status = 'ended'` (chỉ cập nhật nếu khớp `expectedCallId` khi truyền vào).
 */
export async function endActiveCallAsync(roomCode, expectedCallId = '') {
  if (!isFirebaseConfigured || !roomCode) return;
  const { db, fs } = await ensureFirestoreAsync();
  const normalized = normalizeRoomCode(roomCode);
  const roomRef = fs.doc(db, FIRESTORE_COLLECTIONS.ROOMS, normalized);

  try {
    if (expectedCallId) {
      const snap = await fs.getDoc(roomRef);
      if (!snap.exists()) return;
      const existing = mapActiveCall(snap.data().activeCall);
      if (!existing || existing.callId !== expectedCallId || existing.status === 'ended') {
        return;
      }
    }
    await fs.updateDoc(roomRef, { 'activeCall.status': 'ended' });
  } catch {
    // Phòng chưa có activeCall hoặc đã xóa — bỏ qua an toàn
  }
}

/**
 * Lắng nghe realtime field `activeCall` trên document `rooms/{roomCode}`.
 */
export async function subscribeRoomActiveCallAsync(roomCode, onActiveCall, onError) {
  const { db, fs } = await ensureFirestoreAsync();
  const normalized = normalizeRoomCode(roomCode);
  const roomRef = fs.doc(db, FIRESTORE_COLLECTIONS.ROOMS, normalized);

  return fs.onSnapshot(
    roomRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        onActiveCall(null);
        return;
      }
      const data = snapshot.data() || {};
      onActiveCall(mapActiveCall(data.activeCall));
    },
    (error) => {
      onError?.(error);
    }
  );
}

/**
 * Ghi bản ghi ping mới lên Firestore collection `pings`.
 * Ghi đồng thời cả `senderName` (app Android đang đọc) và `nickname`.
 */
export async function recordPingAsync({
  roomCode,
  nickname,
  gameName,
  message,
  sentToCount = 0,
  senderDeviceId = '',
  callId = '',
}) {
  const { db, fs } = await ensureFirestoreAsync();
  const cleanName = String(nickname || '').trim();
  const nowMs = Date.now();

  const payload = {
    roomCode: normalizeRoomCode(roomCode),
    senderName: cleanName,
    nickname: cleanName,
    gameName: String(gameName || '').trim(),
    message: String(message || '').trim(),
    sentToCount: Number(sentToCount) || 0,
    platform: 'web',
    senderDeviceId: String(senderDeviceId || ''),
    createdAtMs: nowMs,
    createdAt: fs.serverTimestamp(),
  };
  if (callId) {
    payload.callId = String(callId);
  }

  const docRef = await fs.addDoc(fs.collection(db, FIRESTORE_COLLECTIONS.PINGS), payload);

  return { id: docRef.id, createdAtMs: nowMs };
}

/**
 * Gửi Expo Push trực tiếp tới các thiết bị Android cùng phòng qua Expo Push API v2.
 * Nếu trình duyệt chặn CORS hoặc gặp lỗi mạng/HTTP, hàm chỉ log `console.error`
 * và trả về kết quả lỗi rõ ràng mà không làm hỏng luồng lưu lịch sử gọi.
 */
export async function trySendExpoPushToAndroidAsync({
  tokens,
  roomCode,
  roomName,
  senderName,
  nickname,
  gameName,
  message,
  callId = '',
}) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return { sentCount: 0, failedCount: 0, blockedByCors: false };
  }

  const callerName = String(nickname || senderName || '').trim();
  const sentAt = Date.now();
  const title = `📞 [${roomName}] ${callerName} đang gọi!`;
  const body = `${gameName} - ${message}`;
  const MAX_MESSAGES_PER_REQUEST = 100;

  let sentCount = 0;
  let failedCount = 0;
  let blockedByCors = false;
  let lastErrorMessage = '';

  for (let i = 0; i < tokens.length; i += MAX_MESSAGES_PER_REQUEST) {
    const chunk = tokens.slice(i, i + MAX_MESSAGES_PER_REQUEST);
    const messages = chunk.map((token) => ({
      to: token,
      title,
      body,
      channelId: NOTIFICATION_CHANNEL_ID,
      priority: 'high',
      sound: NOTIFICATION_SOUND_FILE,
      ttl: PUSH_TTL_SECONDS,
      categoryId: NOTIFICATION_CATEGORY_ID,
      data: {
        type: 'INCOMING_CALL',
        roomCode,
        roomName,
        senderName: callerName,
        gameName,
        message,
        callId: String(callId || ''),
        sentAt,
      },
    }));

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 5000) : null;

    try {
      const response = await fetch(EXPO_PUSH_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(messages),
        signal: controller ? controller.signal : undefined,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        failedCount += chunk.length;
        lastErrorMessage = `HTTP ${response.status}`;
        console.error(
          `[Squad Ping Web] Expo Push API trả về lỗi HTTP ${response.status}:`,
          errBody
        );
        continue;
      }

      const json = await response.json();
      if (Array.isArray(json.data)) {
        json.data.forEach((ticket, idx) => {
          if (ticket && ticket.status === 'ok') {
            sentCount += 1;
          } else {
            failedCount += 1;
            lastErrorMessage = ticket?.message || ticket?.details?.error || 'ticket-error';
            console.error(
              `[Squad Ping Web] Expo Push thất bại cho token #${i + idx}:`,
              ticket
            );
          }
        });
      } else {
        failedCount += chunk.length;
        lastErrorMessage = json?.errors?.[0]?.message || 'invalid-response';
        console.error('[Squad Ping Web] Phản hồi Expo Push API không hợp lệ:', json);
      }
    } catch (err) {
      const isAbort = Boolean(err && err.name === 'AbortError');
      failedCount += chunk.length;
      blockedByCors = !isAbort;
      lastErrorMessage = isAbort ? 'timeout' : err?.message || 'cors-or-network';
      console.error(
        isAbort
          ? '[Squad Ping Web] Gửi Expo Push bị quá thời gian chờ (timeout 5s).'
          : '[Squad Ping Web] Lỗi khi gọi thẳng Expo Push API (có thể do trình duyệt chặn CORS hoặc mất mạng):',
        err
      );
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  return {
    sentCount,
    failedCount,
    blockedByCors,
    errorMessage: lastErrorMessage || undefined,
  };
}

/**
 * Gửi danh sách `webPushTokens` (FCM) tới endpoint Cloudflare Worker (`/web-push`).
 * Tự bỏ qua an toàn nếu chưa cấu hình `WEB_PUSH_API_URL` hoặc không có token.
 * Bọc `try/catch` để không bao giờ làm lỗi luồng lưu lịch sử hay gọi Expo Push sang Android.
 */
export async function trySendWebPushToBrowsersAsync({
  tokens,
  roomCode,
  roomName,
  senderName,
  nickname,
  gameName,
  message,
  pingId = '',
  callId = '',
}) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return { sentCount: 0, failedCount: 0, skipped: true, reason: 'no-tokens' };
  }

  if (!isWebPushApiConfigured()) {
    console.info(
      '[Squad Ping Web] Đã tìm thấy webPushTokens nhưng chưa cấu hình WEB_PUSH_API_URL trong js/constants.js — bỏ qua gửi FCM.'
    );
    return { sentCount: 0, failedCount: 0, skipped: true, reason: 'unconfigured' };
  }

  const callerName = String(nickname || senderName || '').trim();
  const sentAt = Date.now();
  const title = `📞 [${roomName}] ${callerName} đang gọi!`;
  const body = `${gameName} - ${message}`;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 6000) : null;

  try {
    const response = await fetch(WEB_PUSH_API_URL.trim(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        tokens,
        roomCode,
        roomName,
        nickname: callerName,
        senderName: callerName,
        gameName,
        message,
        title,
        body,
        pingId,
        callId: String(callId || ''),
        sentAt,
      }),
      signal: controller ? controller.signal : undefined,
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      console.error(
        `[Squad Ping Web] Web Push Worker trả về lỗi HTTP ${response.status}:`,
        errBody
      );
      return {
        sentCount: 0,
        failedCount: tokens.length,
        skipped: false,
        errorMessage: `HTTP ${response.status}`,
      };
    }

    const json = await response.json().catch(() => ({}));
    const sentCount =
      typeof json.sentCount === 'number' ? json.sentCount : tokens.length;
    const failedCount = typeof json.failedCount === 'number' ? json.failedCount : 0;
    if (Array.isArray(json.invalidTokens) && json.invalidTokens.length > 0) {
      console.info(
        '[Squad Ping Web] Các webPushToken không còn hợp lệ:',
        json.invalidTokens
      );
    }
    return {
      sentCount,
      failedCount,
      skipped: false,
      invalidTokens: Array.isArray(json.invalidTokens) ? json.invalidTokens : [],
    };
  } catch (err) {
    const isAbort = Boolean(err && err.name === 'AbortError');
    console.error(
      isAbort
        ? '[Squad Ping Web] Gửi Web Push qua Worker bị quá thời gian chờ (timeout 6s).'
        : '[Squad Ping Web] Lỗi khi gửi Web Push qua Cloudflare Worker:',
      err
    );
    return {
      sentCount: 0,
      failedCount: tokens.length,
      skipped: false,
      errorMessage: isAbort ? 'timeout' : err?.message || 'network-error',
    };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * Lắng nghe realtime 5 lần gọi gần nhất của đúng `roomCode`.
 * Sắp xếp client-side để không bắt buộc tạo Composite Index trên Firestore.
 */
export async function subscribeRecentRoomPingsAsync(roomCode, onPings, onError) {
  const { db, fs } = await ensureFirestoreAsync();
  const normalized = normalizeRoomCode(roomCode);
  const pingsQuery = fs.query(
    fs.collection(db, FIRESTORE_COLLECTIONS.PINGS),
    fs.where('roomCode', '==', normalized)
  );

  return fs.onSnapshot(
    pingsQuery,
    (snapshot) => {
      const items = snapshot.docs
        .map((docSnap) => {
          const data = docSnap.data();
          const callerName =
            typeof data.senderName === 'string' && data.senderName.trim()
              ? data.senderName.trim()
              : typeof data.nickname === 'string' && data.nickname.trim()
                ? data.nickname.trim()
                : 'Ẩn danh';
          return {
            id: docSnap.id,
            roomCode: typeof data.roomCode === 'string' ? data.roomCode : normalized,
            nickname: callerName,
            senderName: callerName,
            gameName: typeof data.gameName === 'string' ? data.gameName : 'Vào game ngay!',
            message: typeof data.message === 'string' ? data.message : 'Vào game ngay!',
            platform: typeof data.platform === 'string' ? data.platform : 'android',
            senderDeviceId:
              typeof data.senderDeviceId === 'string' ? data.senderDeviceId : '',
            sentToCount: typeof data.sentToCount === 'number' ? data.sentToCount : 0,
            callId: typeof data.callId === 'string' ? data.callId : '',
            createdAtMs: extractCreatedAtMs(data.createdAt, data.createdAtMs),
          };
        })
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .slice(0, PING_HISTORY_LIMIT);

      onPings(items);
    },
    (error) => {
      onError?.(error);
    }
  );
}
