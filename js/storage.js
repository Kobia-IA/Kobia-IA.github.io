import { STORAGE_KEYS } from './constants.js';
import { isValidRoomCode, normalizeRoomCode } from './utils.js';

function safeGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Bỏ qua nếu Safari chế độ ẩn danh đầy bộ nhớ
  }
}

function safeRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Bỏ qua lỗi storage
  }
}

export function getOrCreateDeviceId() {
  const existing = safeGet(STORAGE_KEYS.DEVICE_ID);
  if (existing && existing.startsWith('web_') && existing.length >= 12) {
    return existing;
  }

  let randomPart = '';
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    randomPart = crypto.randomUUID().replace(/-/g, '').slice(0, 18);
  } else {
    randomPart = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  }

  const deviceId = `web_${randomPart}`;
  safeSet(STORAGE_KEYS.DEVICE_ID, deviceId);
  return deviceId;
}

export function getStoredNickname() {
  const raw = safeGet(STORAGE_KEYS.NICKNAME);
  return raw ? raw.trim() : '';
}

export function saveStoredNickname(nickname) {
  safeSet(STORAGE_KEYS.NICKNAME, String(nickname || '').trim());
}

export function getStoredRoom() {
  const raw = safeGet(STORAGE_KEYS.ROOM);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && isValidRoomCode(parsed.code)) {
        return {
          code: normalizeRoomCode(parsed.code),
          name:
            typeof parsed.name === 'string' && parsed.name.trim()
              ? parsed.name.trim()
              : `Phòng ${normalizeRoomCode(parsed.code)}`,
          hasPassword: Boolean(parsed.hasPassword),
          createdBy: typeof parsed.createdBy === 'string' ? parsed.createdBy : '',
          createdAtMs: Number.isFinite(parsed.createdAtMs) ? parsed.createdAtMs : Date.now(),
        };
      }
    } catch {
      // Thử fallback sang key roomCode riêng
    }
  }

  const legacyCode = normalizeRoomCode(safeGet(STORAGE_KEYS.ROOM_CODE));
  if (isValidRoomCode(legacyCode)) {
    return {
      code: legacyCode,
      name: `Phòng ${legacyCode}`,
      hasPassword: false,
      createdBy: '',
      createdAtMs: Date.now(),
    };
  }
  return null;
}

export function saveStoredRoom(room) {
  if (!room || !isValidRoomCode(room.code)) return;
  const code = normalizeRoomCode(room.code);
  safeSet(STORAGE_KEYS.ROOM_CODE, code);
  safeSet(
    STORAGE_KEYS.ROOM,
    JSON.stringify({
      code,
      name: room.name || `Phòng ${code}`,
      hasPassword: Boolean(room.hasPassword),
      createdBy: room.createdBy || '',
      createdAtMs: Number.isFinite(room.createdAtMs) ? room.createdAtMs : Date.now(),
    })
  );
}

export function clearStoredRoom() {
  safeRemove(STORAGE_KEYS.ROOM);
  safeRemove(STORAGE_KEYS.ROOM_CODE);
}

export function getLastPingAt() {
  const raw = safeGet(STORAGE_KEYS.LAST_PING_AT);
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function saveLastPingAt(timestampMs) {
  safeSet(STORAGE_KEYS.LAST_PING_AT, String(timestampMs));
}

export function getSoundEnabled() {
  const raw = safeGet(STORAGE_KEYS.SOUND_ENABLED);
  return raw === null ? true : raw !== 'false';
}

export function saveSoundEnabled(enabled) {
  safeSet(STORAGE_KEYS.SOUND_ENABLED, enabled ? 'true' : 'false');
}

export function getIosGuideDismissed() {
  return safeGet(STORAGE_KEYS.IOS_GUIDE_DISMISSED) === 'true';
}

export function saveIosGuideDismissed() {
  safeSet(STORAGE_KEYS.IOS_GUIDE_DISMISSED, 'true');
}

export function getStoredWebPushToken() {
  const raw = safeGet(STORAGE_KEYS.WEB_PUSH_TOKEN);
  return raw ? raw.trim() : '';
}

export function saveStoredWebPushToken(token) {
  const clean = String(token || '').trim();
  if (clean) {
    safeSet(STORAGE_KEYS.WEB_PUSH_TOKEN, clean);
  } else {
    safeRemove(STORAGE_KEYS.WEB_PUSH_TOKEN);
  }
}

export function getVoicePttEnabled() {
  return safeGet(STORAGE_KEYS.VOICE_PTT_ENABLED) === 'true';
}

export function saveVoicePttEnabled(enabled) {
  safeSet(STORAGE_KEYS.VOICE_PTT_ENABLED, enabled ? 'true' : 'false');
}

export function getVoicePttKey() {
  const raw = safeGet(STORAGE_KEYS.VOICE_PTT_KEY);
  return raw && raw.trim() ? raw.trim() : 'Space';
}

export function saveVoicePttKey(keyCode) {
  const clean = String(keyCode || '').trim() || 'Space';
  safeSet(STORAGE_KEYS.VOICE_PTT_KEY, clean);
}

export function getVoiceNoiseGateDb() {
  const raw = safeGet(STORAGE_KEYS.VOICE_NOISE_GATE_DB);
  if (raw === null || raw === '') return -42;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return -42;
  return Math.max(-65, Math.min(-20, Math.round(parsed)));
}

export function saveVoiceNoiseGateDb(db) {
  const parsed = Number(db);
  const clamped = Number.isFinite(parsed)
    ? Math.max(-65, Math.min(-20, Math.round(parsed)))
    : -42;
  safeSet(STORAGE_KEYS.VOICE_NOISE_GATE_DB, String(clamped));
}
