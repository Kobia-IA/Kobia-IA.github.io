import { LIVEKIT_TOKEN_API_URL } from './constants.js';
import { normalizeRoomCode } from './utils.js';

const LIVEKIT_CDN_URL = 'https://cdn.jsdelivr.net/npm/livekit-client@2/+esm';

let livekitModPromise = null;
let activeRoom = null;
let activeRoomCode = '';
let activeStatus = 'idle'; // 'idle' | 'connecting' | 'connected' | 'reconnecting'
let activeError = null;
let isLocalMuted = false;
let activeSpeakerIds = new Set();
const listeners = new Set();
const attachedAudioMap = new Map(); // trackSid -> HTMLMediaElement[]

function getAudioContainer() {
  let container = document.getElementById('voiceAudioContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'voiceAudioContainer';
    container.hidden = true;
    document.body.appendChild(container);
  }
  return container;
}

async function ensureLiveKitSdkAsync() {
  if (!livekitModPromise) {
    livekitModPromise = import(LIVEKIT_CDN_URL).catch((err) => {
      livekitModPromise = null;
      throw new Error(
        err instanceof Error
          ? `Không tải được thư viện LiveKit: ${err.message}`
          : 'Không tải được thư viện LiveKit từ CDN.'
      );
    });
  }
  return livekitModPromise;
}

function isParticipantMuted(participant) {
  if (!participant) return true;
  if (participant.isLocal) {
    return isLocalMuted || !participant.isMicrophoneEnabled;
  }
  // Kiểm tra publication micro của người khác
  const audioPubs = participant.audioTrackPublications;
  if (audioPubs && typeof audioPubs.values === 'function') {
    let hasAudio = false;
    for (const pub of audioPubs.values()) {
      if (pub.source === 'microphone' || pub.kind === 'audio') {
        hasAudio = true;
        if (!pub.isMuted) return false;
      }
    }
    if (hasAudio) return true;
  }
  return !participant.isMicrophoneEnabled;
}

function buildParticipantsList() {
  if (!activeRoom) return [];

  const list = [];
  const local = activeRoom.localParticipant;
  if (local) {
    list.push({
      identity: local.identity || 'me',
      name: local.name || local.identity || 'Bạn',
      isLocal: true,
      isMuted: isLocalMuted,
      isSpeaking: activeSpeakerIds.has(local.identity) && !isLocalMuted,
    });
  }

  if (activeRoom.remoteParticipants && typeof activeRoom.remoteParticipants.forEach === 'function') {
    activeRoom.remoteParticipants.forEach((participant) => {
      const muted = isParticipantMuted(participant);
      list.push({
        identity: participant.identity,
        name: participant.name || participant.identity || 'Đồng đội',
        isLocal: false,
        isMuted: muted,
        isSpeaking: activeSpeakerIds.has(participant.identity) && !muted,
      });
    });
  }

  return list;
}

export function getVoiceSnapshot() {
  return {
    status: activeStatus,
    roomCode: activeRoomCode,
    isMuted: isLocalMuted,
    error: activeError,
    participants: buildParticipantsList(),
  };
}

function emitState() {
  const snapshot = getVoiceSnapshot();
  listeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {
      // Bỏ qua lỗi callback UI
    }
  });
}

export function onVoiceStateChange(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  listener(getVoiceSnapshot());
  return () => listeners.delete(listener);
}

function attachAudioTrack(track, trackKey) {
  detachAudioTrack(trackKey);
  if (!track || typeof track.attach !== 'function') return;

  const container = getAudioContainer();
  const el = track.attach();
  el.autoplay = true;
  el.playsInline = true;
  el.setAttribute('data-voice-track', trackKey);
  container.appendChild(el);

  attachedAudioMap.set(trackKey, [el]);
  if (typeof el.play === 'function') {
    el.play().catch(() => {
      // Trình duyệt có thể đợi room.startAudio() nếu chưa unlock
    });
  }
}

function detachAudioTrack(trackKey) {
  const elements = attachedAudioMap.get(trackKey);
  if (elements) {
    elements.forEach((el) => {
      try {
        el.pause?.();
        el.srcObject = null;
        el.remove();
      } catch {
        // Bỏ qua
      }
    });
    attachedAudioMap.delete(trackKey);
  }
}

function cleanupAllAudioElements() {
  Array.from(attachedAudioMap.keys()).forEach((key) => detachAudioTrack(key));
  const container = document.getElementById('voiceAudioContainer');
  if (container) {
    container.textContent = '';
  }
}

function formatMicError(err) {
  const name = (err && err.name) || '';
  const msg = (err && err.message) || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /denied|permission/i.test(msg)) {
    return 'Trình duyệt đã từ chối quyền Micro. Hãy cấp quyền Micro cho trang này rồi bấm vào lại.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Không tìm thấy Micro trên thiết bị này.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Micro đang bị ứng dụng khác sử dụng hoặc không thể mở.';
  }
  return msg || 'Không thể kết nối vào kênh thoại.';
}

async function fetchLiveKitTokenAsync({ roomCode, nickname, deviceId }) {
  if (!LIVEKIT_TOKEN_API_URL || !/^https?:\/\//i.test(LIVEKIT_TOKEN_API_URL)) {
    throw new Error('Chưa cấu hình LIVEKIT_TOKEN_API_URL trong js/constants.js.');
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 10000) : null;

  try {
    const response = await fetch(LIVEKIT_TOKEN_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        roomCode: normalizeRoomCode(roomCode),
        nickname: String(nickname || '').trim() || 'Thành viên',
        deviceId: String(deviceId || '').trim(),
      }),
      signal: controller ? controller.signal : undefined,
    });

    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      const serverErr = json.error || json.message || `HTTP ${response.status}`;
      throw new Error(`Chưa lấy được token thoại từ Worker (${serverErr}).`);
    }

    if (!json.token || !json.url) {
      throw new Error('Worker chưa trả về đủ { token, url } của LiveKit.');
    }

    return { token: String(json.token), url: String(json.url) };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Quá thời gian chờ lấy token thoại từ Cloudflare Worker.');
    }
    if (err instanceof TypeError) {
      throw new Error(
        'Không kết nối được tới endpoint /livekit-token trên Cloudflare Worker (kiểm tra Worker đã triển khai chưa hoặc CORS).'
      );
    }
    throw err;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * Tham gia kênh thoại LiveKit của đúng phòng `roomCode`.
 */
export async function joinVoiceRoom({ roomCode, nickname, deviceId }) {
  const cleanCode = normalizeRoomCode(roomCode);
  if (!cleanCode) {
    activeError = 'Chưa có mã phòng để vào kênh thoại.';
    emitState();
    return false;
  }

  if (activeRoom && activeRoomCode === cleanCode && activeStatus === 'connected') {
    return true;
  }

  // Ngắt kết nối phòng thoại cũ nếu đang ở phòng khác
  if (activeRoom) {
    await leaveVoiceRoom();
  }

  activeStatus = 'connecting';
  activeRoomCode = cleanCode;
  activeError = null;
  isLocalMuted = false;
  activeSpeakerIds = new Set();
  emitState();

  let room = null;
  try {
    const [{ Room, RoomEvent, Track }, creds] = await Promise.all([
      ensureLiveKitSdkAsync(),
      fetchLiveKitTokenAsync({ roomCode: cleanCode, nickname, deviceId }),
    ]);

    room = new Room({
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    activeRoom = room;

    room.on(RoomEvent.ParticipantConnected, () => {
      emitState();
    });

    room.on(RoomEvent.ParticipantDisconnected, (participant) => {
      if (participant && participant.identity) {
        activeSpeakerIds.delete(participant.identity);
        // Dọn dẹp mọi thẻ audio còn gắn của người vừa rời
        for (const key of Array.from(attachedAudioMap.keys())) {
          if (key.startsWith(`${participant.identity}:`)) {
            detachAudioTrack(key);
          }
        }
      }
      emitState();
    });

    room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
      const isAudio =
        track.kind === (Track && Track.Kind ? Track.Kind.Audio : 'audio');
      if (isAudio) {
        const trackKey = `${participant.identity}:${publication.trackSid || track.sid || 'audio'}`;
        attachAudioTrack(track, trackKey);
      }
      emitState();
    });

    room.on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
      const trackKey = `${participant.identity}:${publication.trackSid || track.sid || 'audio'}`;
      detachAudioTrack(trackKey);
      if (track && typeof track.detach === 'function') {
        try {
          track.detach().forEach((el) => el.remove());
        } catch {
          // Bỏ qua
        }
      }
      emitState();
    });

    room.on(RoomEvent.TrackMuted, () => emitState());
    room.on(RoomEvent.TrackUnmuted, () => emitState());
    room.on(RoomEvent.LocalTrackPublished, () => emitState());
    room.on(RoomEvent.LocalTrackUnpublished, () => emitState());

    room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      activeSpeakerIds = new Set(
        Array.isArray(speakers) ? speakers.map((s) => s.identity).filter(Boolean) : []
      );
      emitState();
    });

    room.on(RoomEvent.Reconnecting, () => {
      if (activeRoom !== room) return;
      activeStatus = 'reconnecting';
      emitState();
    });

    room.on(RoomEvent.Reconnected, () => {
      if (activeRoom !== room) return;
      activeStatus = 'connected';
      emitState();
    });

    room.on(RoomEvent.Disconnected, () => {
      if (activeRoom !== room) return;
      cleanupAllAudioElements();
      activeRoom = null;
      activeRoomCode = '';
      activeStatus = 'idle';
      isLocalMuted = false;
      activeSpeakerIds = new Set();
      emitState();
    });

    await room.connect(creds.url, creds.token);

    // Mở khóa phát audio từ trình duyệt (quan trọng trên Safari/iPhone)
    if (typeof room.startAudio === 'function') {
      await room.startAudio().catch(() => {});
    }

    // Bật micro kèm lọc ồn/khử vọng mặc định
    await room.localParticipant.setMicrophoneEnabled(true, {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });

    activeStatus = 'connected';
    isLocalMuted = false;
    activeError = null;
    emitState();
    return true;
  } catch (err) {
    console.error('[Squad Ping Voice] Lỗi tham gia kênh thoại:', err);
    if (room) {
      try {
        await room.disconnect();
      } catch {
        // Bỏ qua
      }
    }
    cleanupAllAudioElements();
    activeRoom = null;
    activeRoomCode = '';
    activeStatus = 'idle';
    isLocalMuted = false;
    activeSpeakerIds = new Set();
    activeError = formatMicError(err);
    emitState();
    return false;
  }
}

/**
 * Rời kênh thoại và giải phóng toàn bộ track micro / audio.
 */
export async function leaveVoiceRoom() {
  const room = activeRoom;
  activeRoom = null;
  activeRoomCode = '';
  activeStatus = 'idle';
  isLocalMuted = false;
  activeSpeakerIds = new Set();
  activeError = null;
  cleanupAllAudioElements();

  if (room) {
    try {
      await room.disconnect();
    } catch {
      // Bỏ qua
    }
  }
  emitState();
}

/**
 * Bật / tắt Micro của bản thân khi đang trong kênh thoại.
 */
export async function toggleMute() {
  if (!activeRoom || !activeRoom.localParticipant) {
    return isLocalMuted;
  }

  const nextMuted = !isLocalMuted;
  try {
    await activeRoom.localParticipant.setMicrophoneEnabled(!nextMuted, {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
    isLocalMuted = nextMuted;
    activeError = null;
  } catch (err) {
    console.error('[Squad Ping Voice] Lỗi bật/tắt micro:', err);
    activeError = formatMicError(err);
  }
  emitState();
  return isLocalMuted;
}
