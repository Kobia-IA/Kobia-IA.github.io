/**
 * Hằng số dùng chung — đồng bộ 100% với app Android "Squad Ping".
 */

export const FIREBASE_SDK_VERSION = '13.5.1';

export const FIRESTORE_COLLECTIONS = {
  ROOMS: 'rooms',
  DEVICES: 'devices',
  PINGS: 'pings',
};

export const EXPO_PUSH_API_URL = 'https://squad-ping-push.huukhanh030907.workers.dev';
// Endpoint Cloudflare Worker chuyển tiếp Web Push (FCM) tới các máy Web/iPhone khác đã tắt tab.
// Ví dụ: 'https://squad-ping-push.<ten-cua-ban>.workers.dev/web-push'
export const WEB_PUSH_API_URL = 'https://squad-ping-push.huukhanh030907.workers.dev/web-push';
// Endpoint Cloudflare Worker cấp JWT LiveKit cho kênh thoại nhóm (Voice Channel).
export const LIVEKIT_TOKEN_API_URL =
  'https://squad-ping-push.huukhanh030907.workers.dev/livekit-token';
// Discord Server Widget API (South Side)
export const DISCORD_GUILD_ID = '989236089736818758';
export const DISCORD_WIDGET_URL = `https://discord.com/api/guilds/${DISCORD_GUILD_ID}/widget.json`;
export const DISCORD_REFRESH_INTERVAL_MS = 15 * 1000;
export const NOTIFICATION_CHANNEL_ID = 'squad-call-channel';
export const NOTIFICATION_SOUND_FILE = 'default';
export const NOTIFICATION_CATEGORY_ID = 'INCOMING_CALL';
export const PUSH_TTL_SECONDS = 30;

export const COOLDOWN_SECONDS = 15;
export const PING_HISTORY_LIMIT = 5;
export const MAX_NICKNAME_LENGTH = 20;
export const MAX_MESSAGE_LENGTH = 60;
export const ROOM_CODE_LENGTH = 6;
export const MAX_ROOM_NAME_LENGTH = 28;
export const MAX_ROOM_PASSWORD_LENGTH = 24;

// Loại bỏ ký tự dễ nhầm lẫn (O/0, I/1) — khớp với app Android
export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Chỉ tự phát chuông popup cho ping mới phát sinh trong vòng 2 phút gần nhất
export const INCOMING_CALL_MAX_AGE_MS = 120 * 1000;
// Chỉ xử lý tự động vào kênh thoại cho `activeCall` mới phát sinh trong vòng 60 giây gần nhất
export const ACTIVE_CALL_MAX_AGE_MS = 60 * 1000;

export const STORAGE_KEYS = {
  NICKNAME: 'squadping_web_nickname',
  ROOM: 'squadping_web_room',
  ROOM_CODE: 'squadping_web_room_code',
  DEVICE_ID: 'squadping_web_device_id',
  LAST_PING_AT: 'squadping_web_last_ping_at',
  SOUND_ENABLED: 'squadping_web_sound_enabled',
  IOS_GUIDE_DISMISSED: 'squadping_web_ios_guide_dismissed',
  NOTIFY_ENABLED: 'squadping_web_notify_enabled',
  WEB_PUSH_TOKEN: 'squadping_web_push_token',
  VOICE_PTT_ENABLED: 'squadping_web_voice_ptt_enabled',
  VOICE_PTT_KEY: 'squadping_web_voice_ptt_key',
  VOICE_NOISE_GATE_DB: 'squadping_web_voice_noise_gate_db',
};

export const GAME_PRESETS = [
  {
    id: 'now',
    label: 'Vào game ngay!',
    defaultMessage: 'Vào quẩy ngay anh em!',
    accentColor: '#FF2E51',
    icon: 'bolt',
  },
  {
    id: 'valorant',
    label: 'Valorant',
    defaultMessage: 'Thiếu người, vào leo rank!',
    accentColor: '#FF4655',
    icon: 'crosshair',
  },
  {
    id: 'gta',
    label: 'GTA Online',
    defaultMessage: 'Làm heist nào anh em!',
    accentColor: '#22C55E',
    icon: 'car',
  },
  {
    id: 'minecraft',
    label: 'Minecraft',
    defaultMessage: 'Vào server xây tiếp đi!',
    accentColor: '#38BDF8',
    icon: 'cube',
  },
];

export const AVATAR_PALETTE = [
  '#FF2E51',
  '#00E5FF',
  '#22C55E',
  '#A855F7',
  '#F59E0B',
  '#38BDF8',
];
