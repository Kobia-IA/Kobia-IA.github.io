import { LIVEKIT_TOKEN_API_URL } from './constants.js';
import {
  getVoiceNoiseGateDb,
  getVoicePttEnabled,
  getVoicePttKey,
  saveVoiceNoiseGateDb,
  saveVoicePttEnabled,
  saveVoicePttKey,
} from './storage.js';
import { normalizeRoomCode } from './utils.js';

const LIVEKIT_CDN_URL = 'https://cdn.jsdelivr.net/npm/livekit-client@2/+esm';

// Thông số chuỗi xử lý DSP Web Audio API:
// Source -> High-pass (100Hz) -> Low-pass (7500Hz) -> Limiter -> Noise Gate -> LiveKit
export const DSP_CONFIG = {
  HIGH_PASS_HZ: 100,
  HIGH_PASS_Q: 0.707,
  LOW_PASS_HZ: 7500,
  LOW_PASS_Q: 0.707,
  LIMITER_THRESHOLD_DB: -12,
  LIMITER_KNEE_DB: 6,
  LIMITER_RATIO: 12,
  LIMITER_ATTACK_SEC: 0.002,
  LIMITER_RELEASE_SEC: 0.1,
  GATE_MIN_DB: -65,
  GATE_MAX_DB: -20,
  GATE_DEFAULT_DB: -42,
  GATE_HYSTERESIS_DB: 3,
  GATE_HOLD_MS: 180,
  GATE_ATTACK_TC_SEC: 0.006,
  GATE_RELEASE_TC_SEC: 0.045,
  GATE_INTERVAL_MS: 20,
  ANALYSER_FFT_SIZE: 512,
};

// Cấu hình lọc ồn micro ưu tiên tách giọng nói (đầy đủ cho Chromium/Chrome/Brave/Edge)
export const AUDIO_CAPTURE_DEFAULTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  voiceIsolation: true,
};

const AUDIO_CAPTURE_FALLBACK = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

let livekitModPromise = null;
let activeRoom = null;
let activeRoomCode = '';
let activeStatus = 'idle'; // 'idle' | 'connecting' | 'connected' | 'reconnecting'
let activeError = null;
let isLocalMuted = false;
let activeSpeakerIds = new Set();

// Trạng thái chuỗi lọc Web Audio API
let micPipeline = null;
let isDspActive = false;
let isVoiceIsolationApplied = false;
let noiseGateThresholdDb = getVoiceNoiseGateDb();

// Trạng thái Push-to-Talk (giữ phím để nói)
let pttEnabled = getVoicePttEnabled();
let pttKeyCode = getVoicePttKey();
let isPttHolding = false;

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

function clampGateDb(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DSP_CONFIG.GATE_DEFAULT_DB;
  return Math.max(DSP_CONFIG.GATE_MIN_DB, Math.min(DSP_CONFIG.GATE_MAX_DB, Math.round(num)));
}

/**
 * Hiển thị tên phím dễ đọc cho nút Push-to-Talk (vd: Space -> "Space", KeyV -> "V").
 */
export function formatPttKeyLabel(code = pttKeyCode) {
  const c = String(code || 'Space');
  if (c === 'Space') return 'Space';
  if (c.startsWith('Key') && c.length === 4) return c.slice(3);
  if (c.startsWith('Digit') && c.length === 6) return c.slice(5);
  if (c === 'ShiftLeft') return 'Shift Trái';
  if (c === 'ShiftRight') return 'Shift Phải';
  if (c === 'ControlLeft') return 'Ctrl Trái';
  if (c === 'ControlRight') return 'Ctrl Phải';
  if (c === 'AltLeft') return 'Alt Trái';
  if (c === 'AltRight') return 'Alt Phải';
  if (c === 'Backquote') return '`';
  if (c === 'CapsLock') return 'CapsLock';
  return c;
}

function isParticipantMuted(participant) {
  if (!participant) return true;
  if (participant.isLocal) {
    return isLocalMuted;
  }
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
    dspActive: isDspActive,
    highPassActive: isDspActive,
    voiceIsolationApplied: isVoiceIsolationApplied,
    noiseGateThresholdDb,
    pttEnabled,
    pttKeyCode,
    pttKeyLabel: formatPttKeyLabel(pttKeyCode),
    isPttHolding,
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

function cleanupMicPipeline() {
  const pipe = micPipeline;
  micPipeline = null;
  isDspActive = false;
  isVoiceIsolationApplied = false;
  if (!pipe) return;

  if (pipe.gateTimer) {
    clearInterval(pipe.gateTimer);
    pipe.gateTimer = null;
  }

  for (const node of [
    pipe.sourceNode,
    pipe.highPassFilter,
    pipe.lowPassFilter,
    pipe.limiterNode,
    pipe.analyserNode,
    pipe.gateNode,
  ]) {
    try {
      node?.disconnect();
    } catch {
      // Bỏ qua
    }
  }

  try {
    pipe.rawTrack?.stop();
  } catch {
    // Bỏ qua
  }
  try {
    pipe.processedTrack?.stop();
  } catch {
    // Bỏ qua
  }
  try {
    if (pipe.audioContext && pipe.audioContext.state !== 'closed') {
      void pipe.audioContext.close().catch(() => {});
    }
  } catch {
    // Bỏ qua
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

async function acquireRawMicStreamAsync() {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    throw new Error('Trình duyệt không hỗ trợ thu âm Micro (getUserMedia).');
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { ...AUDIO_CAPTURE_DEFAULTS },
      video: false,
    });
    const track = stream.getAudioTracks()[0];
    const appliedSettings = track && typeof track.getSettings === 'function' ? track.getSettings() : {};
    isVoiceIsolationApplied = Boolean(appliedSettings.voiceIsolation);
    return stream;
  } catch (err) {
    // Một số trình duyệt cũ không chấp nhận constraint `voiceIsolation` -> tự thử lại bản tiêu chuẩn
    const isConstraintError =
      err && (err.name === 'OverconstrainedError' || err.name === 'TypeError');
    if (!isConstraintError) {
      throw err;
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { ...AUDIO_CAPTURE_FALLBACK },
      video: false,
    });
    isVoiceIsolationApplied = false;
    return stream;
  }
}

/**
 * Chuỗi xử lý âm thanh Web Audio API đầy đủ:
 * Source
 *   -> High-pass Filter (100Hz, Q=0.707)  : cắt tiếng ù quạt/gió/rung bàn
 *   -> Low-pass Filter (7500Hz, Q=0.707)  : cắt tiếng xì/rẹt tần số cao do lỏng cổng mic
 *   -> DynamicsCompressorNode (Limiter)   : chặn đỉnh xung điện đột ngột (threshold=-12, knee=6, ratio=12, attack=0.002, release=0.1)
 *   -> Noise Gate (AnalyserNode + Gain)   : đóng gain mượt về 0 khi dưới ngưỡng dB (mặc định -42dB), giữ hold ~180ms chống cụt đuôi chữ
 *   -> MediaStreamDestination             : publish lên LiveKit
 */
async function setupFilteredMicAndPublishAsync(room, Track, startMuted) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    try {
      await room.localParticipant.setMicrophoneEnabled(!startMuted, AUDIO_CAPTURE_DEFAULTS);
    } catch (err) {
      if (err && (err.name === 'OverconstrainedError' || err.name === 'TypeError')) {
        await room.localParticipant.setMicrophoneEnabled(!startMuted, AUDIO_CAPTURE_FALLBACK);
      } else {
        throw err;
      }
    }
    isDspActive = false;
    return;
  }

  let rawStream = null;
  let audioContext = null;
  let rawTrack = null;
  let processedTrack = null;
  let gateTimer = null;

  try {
    rawStream = await acquireRawMicStreamAsync();
    rawTrack = rawStream.getAudioTracks()[0];
    if (!rawTrack) {
      throw new Error('Không lấy được luồng âm thanh từ Micro.');
    }

    audioContext = new AudioContextClass();
    if (audioContext.state === 'suspended') {
      await audioContext.resume().catch(() => {});
    }

    // 1. Source
    const sourceNode = audioContext.createMediaStreamSource(rawStream);

    // 2. High-pass Filter (100Hz, Q=0.707)
    const highPassFilter = audioContext.createBiquadFilter();
    highPassFilter.type = 'highpass';
    highPassFilter.frequency.value = DSP_CONFIG.HIGH_PASS_HZ;
    highPassFilter.Q.value = DSP_CONFIG.HIGH_PASS_Q;

    // 3. Low-pass Filter (7500Hz, Q=0.707)
    const lowPassFilter = audioContext.createBiquadFilter();
    lowPassFilter.type = 'lowpass';
    lowPassFilter.frequency.value = DSP_CONFIG.LOW_PASS_HZ;
    lowPassFilter.Q.value = DSP_CONFIG.LOW_PASS_Q;

    // 4. DynamicsCompressorNode (Limiter chặn đỉnh xung điện đột ngột)
    const limiterNode = audioContext.createDynamicsCompressor();
    limiterNode.threshold.value = DSP_CONFIG.LIMITER_THRESHOLD_DB;
    limiterNode.knee.value = DSP_CONFIG.LIMITER_KNEE_DB;
    limiterNode.ratio.value = DSP_CONFIG.LIMITER_RATIO;
    limiterNode.attack.value = DSP_CONFIG.LIMITER_ATTACK_SEC;
    limiterNode.release.value = DSP_CONFIG.LIMITER_RELEASE_SEC;

    // 5. Noise Gate (sidechain AnalyserNode trước gateNode để luôn nghe lại khi người dùng bắt đầu nói)
    const analyserNode = audioContext.createAnalyser();
    analyserNode.fftSize = DSP_CONFIG.ANALYSER_FFT_SIZE;
    analyserNode.smoothingTimeConstant = 0.0;

    const gateNode = audioContext.createGain();
    gateNode.gain.value = 0.0;

    // 6. Destination -> LiveKit
    const destinationNode = audioContext.createMediaStreamDestination();

    // Nối đúng thứ tự: Source -> High-pass -> Low-pass -> Limiter -> Noise Gate -> Destination
    sourceNode.connect(highPassFilter);
    highPassFilter.connect(lowPassFilter);
    lowPassFilter.connect(limiterNode);
    limiterNode.connect(analyserNode);
    limiterNode.connect(gateNode);
    gateNode.connect(destinationNode);

    const timeData = new Float32Array(analyserNode.fftSize);
    let gateIsOpen = false;
    let lastSpeechAtMs = 0;

    // Chạy bằng setInterval (~20ms) để không bị dừng khi thu nhỏ xuống khay hệ thống hoặc chơi game fullscreen
    gateTimer = setInterval(() => {
      if (!audioContext || audioContext.state !== 'running') return;

      const nowCtx = audioContext.currentTime;
      if (!rawTrack.enabled) {
        if (gateIsOpen) {
          gateIsOpen = false;
          gateNode.gain.cancelScheduledValues(nowCtx);
          gateNode.gain.setTargetAtTime(0.0, nowCtx, 0.015);
        }
        return;
      }

      analyserNode.getFloatTimeDomainData(timeData);
      let sumSq = 0;
      for (let i = 0; i < timeData.length; i += 1) {
        const sample = timeData[i];
        sumSq += sample * sample;
      }
      const rms = Math.sqrt(sumSq / timeData.length);
      const db = rms > 1e-6 ? 20 * Math.log10(rms) : -100;

      const openThresholdDb = noiseGateThresholdDb;
      const closeThresholdDb = noiseGateThresholdDb - DSP_CONFIG.GATE_HYSTERESIS_DB;
      const nowMs = Date.now();

      if (db >= openThresholdDb) {
        lastSpeechAtMs = nowMs;
        if (!gateIsOpen) {
          gateIsOpen = true;
          gateNode.gain.cancelScheduledValues(nowCtx);
          gateNode.gain.setTargetAtTime(1.0, nowCtx, DSP_CONFIG.GATE_ATTACK_TC_SEC);
        }
      } else if (gateIsOpen) {
        if (db >= closeThresholdDb) {
          lastSpeechAtMs = nowMs;
        } else if (nowMs - lastSpeechAtMs >= DSP_CONFIG.GATE_HOLD_MS) {
          gateIsOpen = false;
          gateNode.gain.cancelScheduledValues(nowCtx);
          gateNode.gain.setTargetAtTime(0.0, nowCtx, DSP_CONFIG.GATE_RELEASE_TC_SEC);
        }
      }
    }, DSP_CONFIG.GATE_INTERVAL_MS);

    processedTrack = destinationNode.stream.getAudioTracks()[0];
    if (!processedTrack) {
      throw new Error('Không tạo được audio track sau bộ lọc.');
    }

    const publication = await room.localParticipant.publishTrack(processedTrack, {
      name: 'squad-mic-filtered',
      source: Track && Track.Source ? Track.Source.Microphone : 'microphone',
      dtx: true,
      red: true,
    });

    micPipeline = {
      audioContext,
      sourceNode,
      highPassFilter,
      lowPassFilter,
      limiterNode,
      analyserNode,
      gateNode,
      destinationNode,
      rawTrack,
      processedTrack,
      publication,
      gateTimer,
    };
    isDspActive = true;

    if (startMuted) {
      rawTrack.enabled = false;
      gateNode.gain.setValueAtTime(0.0, audioContext.currentTime);
      if (publication && typeof publication.mute === 'function') {
        await publication.mute();
      }
    } else {
      rawTrack.enabled = true;
    }
  } catch (filterErr) {
    if (gateTimer) clearInterval(gateTimer);
    try {
      rawTrack?.stop();
      processedTrack?.stop();
      if (audioContext && audioContext.state !== 'closed') {
        void audioContext.close().catch(() => {});
      }
    } catch {
      // Bỏ qua
    }

    const name = (filterErr && filterErr.name) || '';
    if (
      name === 'NotAllowedError' ||
      name === 'PermissionDeniedError' ||
      name === 'NotFoundError' ||
      name === 'DevicesNotFoundError' ||
      name === 'NotReadableError' ||
      name === 'TrackStartError'
    ) {
      throw filterErr;
    }

    console.warn(
      '[Squad Ping Voice] Không khởi tạo được chuỗi lọc DSP Web Audio, chuyển sang micro chuẩn của LiveKit:',
      filterErr
    );
    try {
      await room.localParticipant.setMicrophoneEnabled(!startMuted, AUDIO_CAPTURE_DEFAULTS);
    } catch (err) {
      if (err && (err.name === 'OverconstrainedError' || err.name === 'TypeError')) {
        await room.localParticipant.setMicrophoneEnabled(!startMuted, AUDIO_CAPTURE_FALLBACK);
      } else {
        throw err;
      }
    }
    isDspActive = false;
  }
}

/**
 * Cập nhật ngưỡng Noise Gate (dB) trực tiếp ngay cả khi đang nói chuyện.
 */
export function setNoiseGateThresholdDb(db) {
  noiseGateThresholdDb = clampGateDb(db);
  saveVoiceNoiseGateDb(noiseGateThresholdDb);
  emitState();
  return noiseGateThresholdDb;
}

/**
 * Bật hoặc tắt truyền micro tức thì (dùng cho cả nút Mute lẫn Push-to-Talk).
 */
export async function setMicrophoneMuted(muted) {
  const nextMuted = Boolean(muted);
  if (!activeRoom || !activeRoom.localParticipant) {
    isLocalMuted = nextMuted;
    emitState();
    return isLocalMuted;
  }

  try {
    if (micPipeline) {
      const { audioContext, rawTrack, gateNode, publication } = micPipeline;
      if (!nextMuted && audioContext && audioContext.state === 'suspended') {
        await audioContext.resume().catch(() => {});
      }
      if (rawTrack) {
        rawTrack.enabled = !nextMuted;
      }
      if (nextMuted && gateNode && audioContext && audioContext.state === 'running') {
        const nowCtx = audioContext.currentTime;
        gateNode.gain.cancelScheduledValues(nowCtx);
        gateNode.gain.setTargetAtTime(0.0, nowCtx, 0.015);
      }
      if (publication) {
        if (nextMuted && typeof publication.mute === 'function') {
          await publication.mute();
        } else if (!nextMuted && typeof publication.unmute === 'function') {
          await publication.unmute();
        }
      }
    } else {
      try {
        await activeRoom.localParticipant.setMicrophoneEnabled(
          !nextMuted,
          AUDIO_CAPTURE_DEFAULTS
        );
      } catch (err) {
        if (err && (err.name === 'OverconstrainedError' || err.name === 'TypeError')) {
          await activeRoom.localParticipant.setMicrophoneEnabled(
            !nextMuted,
            AUDIO_CAPTURE_FALLBACK
          );
        } else {
          throw err;
        }
      }
    }

    isLocalMuted = nextMuted;
    activeError = null;
  } catch (err) {
    console.error('[Squad Ping Voice] Lỗi bật/tắt micro:', err);
    activeError = formatMicError(err);
  }

  emitState();
  return isLocalMuted;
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

  if (activeRoom) {
    await leaveVoiceRoom();
  }

  activeStatus = 'connecting';
  activeRoomCode = cleanCode;
  activeError = null;
  isLocalMuted = pttEnabled;
  isPttHolding = false;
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
      audioCaptureDefaults: { ...AUDIO_CAPTURE_DEFAULTS },
    });

    activeRoom = room;

    room.on(RoomEvent.ParticipantConnected, () => {
      emitState();
    });

    room.on(RoomEvent.ParticipantDisconnected, (participant) => {
      if (participant && participant.identity) {
        activeSpeakerIds.delete(participant.identity);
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
      cleanupMicPipeline();
      cleanupAllAudioElements();
      activeRoom = null;
      activeRoomCode = '';
      activeStatus = 'idle';
      isLocalMuted = false;
      isPttHolding = false;
      activeSpeakerIds = new Set();
      emitState();
    });

    await room.connect(creds.url, creds.token);

    // Mở khóa phát audio từ trình duyệt (quan trọng trên Safari/iPhone)
    if (typeof room.startAudio === 'function') {
      await room.startAudio().catch(() => {});
    }

    // Khởi tạo chuỗi DSP đầy đủ: High-pass 100Hz -> Low-pass 7500Hz -> Limiter -> Noise Gate
    await setupFilteredMicAndPublishAsync(room, Track, pttEnabled);

    activeStatus = 'connected';
    isLocalMuted = pttEnabled;
    isPttHolding = false;
    activeError = null;
    emitState();
    return true;
  } catch (err) {
    console.error('[Squad Ping Voice] Lỗi tham gia kênh thoại:', err);
    cleanupMicPipeline();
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
    isPttHolding = false;
    activeSpeakerIds = new Set();
    activeError = formatMicError(err);
    emitState();
    return false;
  }
}

/**
 * Rời kênh thoại và giải phóng toàn bộ track micro / audio / AudioContext / timer.
 */
export async function leaveVoiceRoom() {
  const room = activeRoom;
  activeRoom = null;
  activeRoomCode = '';
  activeStatus = 'idle';
  isLocalMuted = false;
  isPttHolding = false;
  activeSpeakerIds = new Set();
  activeError = null;
  cleanupMicPipeline();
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
 * Bật / tắt Micro thủ công (trong chế độ PTT sẽ tự động tạm mở/tắt).
 */
export async function toggleMute() {
  if (!activeRoom || !activeRoom.localParticipant) {
    return isLocalMuted;
  }
  if (pttEnabled) {
    isPttHolding = isLocalMuted;
  }
  return setMicrophoneMuted(!isLocalMuted);
}

/**
 * Bật/tắt chế độ Push-to-Talk (giữ phím tắt để nói).
 */
export async function setPushToTalkEnabled(enabled) {
  const next = Boolean(enabled);
  pttEnabled = next;
  isPttHolding = false;
  saveVoicePttEnabled(next);

  if (activeRoom && activeRoom.localParticipant) {
    await setMicrophoneMuted(next);
  } else {
    emitState();
  }
  return pttEnabled;
}

/**
 * Đổi phím tắt Push-to-Talk (lưu `KeyboardEvent.code`, vd: 'Space', 'KeyV', 'ShiftLeft').
 */
export function setPushToTalkKey(code) {
  const clean = String(code || '').trim();
  if (!clean) return pttKeyCode;
  pttKeyCode = clean;
  isPttHolding = false;
  saveVoicePttKey(clean);
  emitState();
  return pttKeyCode;
}

/**
 * Gọi khi bắt đầu nhấn giữ phím hoặc nút Push-to-Talk.
 */
export async function startPttTransmit() {
  if (!pttEnabled || activeStatus !== 'connected' || isPttHolding) return;
  isPttHolding = true;
  await setMicrophoneMuted(false);
}

/**
 * Gọi khi thả phím hoặc nút Push-to-Talk (hoặc khi chuyển cửa sổ).
 */
export async function stopPttTransmit() {
  if (!pttEnabled || !isPttHolding) return;
  isPttHolding = false;
  if (activeRoom && activeRoom.localParticipant) {
    await setMicrophoneMuted(true);
  } else {
    emitState();
  }
}
