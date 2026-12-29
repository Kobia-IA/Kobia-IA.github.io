/**
 * Bộ phát chuông báo cuộc gọi ngắn bằng Web Audio API (không cần tải file MP3 ngoài).
 * Hỗ trợ unlock AudioContext tự động ở lần chạm đầu tiên để chạy mượt trên iOS Safari.
 */

let audioCtx = null;
let ringLoopTimer = null;

function ensureAudioContext() {
  if (typeof window === 'undefined') return null;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  if (!audioCtx) {
    audioCtx = new AudioContextClass();
  }
  return audioCtx;
}

export function unlockAudio() {
  const ctx = ensureAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  try {
    // Phát 1 buffer im lặng cực ngắn để iOS Safari mở khóa kênh phát âm thanh
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
  } catch {
    // Bỏ qua nếu trình duyệt chưa cho phép
  }
}

function scheduleTone(ctx, freq, startOffset, duration, gainPeak = 0.18, type = 'triangle') {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.018);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + duration + 0.02);
}

/**
 * Phát 1 hồi chuông gọi squad hiện đại (3 nốt đi lên vui tai, vang rõ trên loa điện thoại).
 */
export function playPingChimeOnce() {
  const ctx = ensureAudioContext();
  if (!ctx) return false;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }

  try {
    // Chuỗi nốt A5 -> C#6 -> E6 -> A6 kiểu gaming alert/incoming call
    scheduleTone(ctx, 880, 0.0, 0.16, 0.17, 'triangle');
    scheduleTone(ctx, 1108.73, 0.12, 0.16, 0.18, 'triangle');
    scheduleTone(ctx, 1318.51, 0.24, 0.22, 0.2, 'sine');
    // Hồi lặp nhẹ giống chuông điện thoại
    scheduleTone(ctx, 1318.51, 0.56, 0.14, 0.14, 'triangle');
    scheduleTone(ctx, 1760.0, 0.68, 0.34, 0.2, 'sine');
    // Hòa âm nền mềm
    scheduleTone(ctx, 440, 0.0, 0.45, 0.06, 'sine');
    scheduleTone(ctx, 659.25, 0.56, 0.44, 0.06, 'sine');
    return true;
  } catch {
    return false;
  }
}

/**
 * Phát chuông báo lặp nhẹ tối đa 3 hồi khi có cuộc gọi đến (tự dừng khi đóng popup).
 */
export function startIncomingRing(enabled = true) {
  stopIncomingRing();
  if (!enabled) return;

  playPingChimeOnce();
  let repeatCount = 0;
  ringLoopTimer = setInterval(() => {
    repeatCount += 1;
    if (repeatCount >= 2) {
      stopIncomingRing();
      return;
    }
    playPingChimeOnce();
  }, 1900);

  // Rung nhẹ nếu thiết bị hỗ trợ (Android Chrome)
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([260, 120, 260, 120, 420]);
    } catch {
      // iOS Safari không hỗ trợ vibrate — bỏ qua
    }
  }
}

export function stopIncomingRing() {
  if (ringLoopTimer) {
    clearInterval(ringLoopTimer);
    ringLoopTimer = null;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(0);
    } catch {
      // Bỏ qua
    }
  }
}

/**
 * Âm xác nhận rất ngắn khi chính người dùng bấm nút "GỌI ANH EM".
 */
export function playSendConfirmBlip(enabled = true) {
  if (!enabled) return;
  const ctx = ensureAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  try {
    scheduleTone(ctx, 587.33, 0.0, 0.09, 0.12, 'triangle');
    scheduleTone(ctx, 880, 0.07, 0.18, 0.14, 'sine');
  } catch {
    // Bỏ qua
  }
}
