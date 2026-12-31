import { isFirebaseConfigured, isVapidConfigured } from '../firebaseConfig.js';
import {
  playSendConfirmBlip,
  startIncomingRing,
  stopIncomingRing,
  unlockAudio,
} from './audio.js';
import {
  ACTIVE_CALL_MAX_AGE_MS,
  COOLDOWN_SECONDS,
  DISCORD_REFRESH_INTERVAL_MS,
  GAME_PRESETS,
  INCOMING_CALL_MAX_AGE_MS,
  MAX_NICKNAME_LENGTH,
  ROOM_CODE_LENGTH,
} from './constants.js';
import { fetchDiscordVoiceChannelsAsync } from './discord.js';
import {
  acceptActiveCallAsync,
  createRoomAsync,
  endActiveCallAsync,
  fetchRoomPushTargetsAsync,
  getRoomByCodeAsync,
  joinRoomAsync,
  leaveWebDeviceRoomAsync,
  recordPingAsync,
  saveWebPushTokenAsync,
  startActiveCallAsync,
  subscribeRecentRoomPingsAsync,
  subscribeRoomActiveCallAsync,
  subscribeRoomDevicesAsync,
  trySendExpoPushToAndroidAsync,
  trySendWebPushToBrowsersAsync,
  upsertWebDeviceAsync,
} from './firestore.js';
import {
  enableWebPushAsync,
  getNotificationPermission,
  isWebPushSupported,
  needsIosHomeScreenInstall,
  refreshExistingWebPushTokenAsync,
  registerMessagingServiceWorkerAsync,
  subscribeForegroundMessagesAsync,
} from './messaging.js';
import {
  clearStoredRoom,
  getIosGuideDismissed,
  getLastPingAt,
  getOrCreateDeviceId,
  getSoundEnabled,
  getStoredNickname,
  getStoredRoom,
  getStoredWebPushToken,
  saveIosGuideDismissed,
  saveLastPingAt,
  saveSoundEnabled,
  saveStoredNickname,
  saveStoredRoom,
  saveStoredWebPushToken,
} from './storage.js';
import {
  copyToClipboard,
  formatPingTime,
  isIosDevice,
  isStandaloneMode,
  normalizeRoomCode,
  pickAvatarColor,
} from './utils.js';
import {
  formatPttKeyLabel,
  getVoiceSnapshot,
  joinVoiceRoom,
  leaveVoiceRoom,
  onVoiceStateChange,
  setNoiseGateThresholdDb,
  setPushToTalkEnabled,
  setPushToTalkKey,
  startPttTransmit,
  stopPttTransmit,
  toggleMute,
} from './voice.js';

const RING_CIRCUMFERENCE = 2 * Math.PI * 110;

const state = {
  deviceId: getOrCreateDeviceId(),
  nickname: getStoredNickname(),
  currentRoom: getStoredRoom(),
  isSwitchingRoom: false,
  isDemoMode: false,
  selectedPresetId: GAME_PRESETS[0].id,
  customMessage: '',
  soundEnabled: getSoundEnabled(),
  lastPingAt: getLastPingAt(),
  cooldownLeft: 0,
  isSending: false,
  devices: { totalCount: 0, webCount: 0, androidCount: 0, expoTokens: [], webPushTokens: [] },
  webPushToken: getStoredWebPushToken(),
  isEnablingWebPush: false,
  pings: [],
  isLoadingPings: false,
  firestoreError: null,
  hasLoadedInitialPings: false,
  handledPingIds: new Set(),
  ownPendingPingWindowUntil: 0,
  unsubDevices: null,
  unsubPings: null,
  unsubActiveCall: null,
  activeCall: null,
  incomingCallMeta: null,
  currentOutgoingCallId: null,
  handledCallIds: new Set(),
  lastActiveCallStatusById: new Map(),
  activeCallExpireTimer: null,
  pendingAcceptCallFromNotification: false,
  cooldownTimer: null,
  clockTimer: null,
  feedbackTimer: null,
  bannerTimer: null,
  copyTimer: null,
  deferredInstallPrompt: null,
  isBindingPttKey: false,
  discordTimer: null,
  discordLastFetchMs: 0,
  isFetchingDiscord: false,
  discordData: null,
};

const el = (id) => document.getElementById(id);

function createSvgIcon(pathMarkup, size = 14) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.1');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.innerHTML = pathMarkup;
  return svg;
}

const PRESET_ICONS = {
  bolt: '<polygon points="13 2 4 14 10 14 9 22 18 10 12 10 13 2" fill="currentColor" stroke="none"/>',
  crosshair:
    '<circle cx="12" cy="12" r="7"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/>',
  car: '<path d="M5 17H3v-5l2-5h14l2 5v5h-2"/><circle cx="7.5" cy="17.5" r="2"/><circle cx="16.5" cy="17.5" r="2"/><path d="M9.5 17h5"/>',
  cube: '<path d="m21 16-9 5-9-5V8l9-5 9 5Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>',
};

function getActivePreset() {
  return GAME_PRESETS.find((item) => item.id === state.selectedPresetId) || GAME_PRESETS[0];
}

function getEffectiveMessage() {
  const custom = state.customMessage.trim();
  return custom.length > 0 ? custom : getActivePreset().defaultMessage;
}

function calcCooldownLeft(lastPingAtMs) {
  if (!lastPingAtMs || lastPingAtMs <= 0) return 0;
  const remainingMs = COOLDOWN_SECONDS * 1000 - (Date.now() - lastPingAtMs);
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

function renderScreens() {
  const setup = el('screenSetup');
  const room = el('screenRoom');
  const home = el('screenHome');

  if (!state.nickname) {
    setup.hidden = false;
    room.hidden = true;
    home.hidden = true;
    return;
  }

  if ((!state.currentRoom && !state.isDemoMode) || state.isSwitchingRoom) {
    setup.hidden = true;
    room.hidden = false;
    home.hidden = true;
    el('roomUserName').textContent = state.nickname;
    el('roomBackBtn').hidden = !(state.currentRoom || state.isDemoMode);
    el('roomBrandBadge').hidden = Boolean(state.currentRoom || state.isDemoMode);
    el('roomConfigWarning').hidden = isFirebaseConfigured;
    el('joinSubmitBtn').disabled = !isFirebaseConfigured;
    el('createSubmitBtn').disabled = !isFirebaseConfigured;
    return;
  }

  setup.hidden = true;
  room.hidden = true;
  home.hidden = false;
  renderHomeHeader();
  renderSetupBanners();
  renderWebPushUI();
  renderVoiceChannel(getVoiceSnapshot());
  renderDiscordVoice();
  renderPresets();
  renderPreview();
  renderPingButton();
  renderHistory();
}

function renderHomeHeader() {
  const activeRoom = state.currentRoom || {
    code: 'DEMO26',
    name: 'Phòng xem thử',
    hasPassword: false,
  };

  el('homeRoomName').textContent = activeRoom.name;
  el('homeLockIcon').hidden = !activeRoom.hasPassword;
  el('homeUserName').textContent = state.nickname;
  if (!el('copyCodeBtn').classList.contains('copied')) {
    el('copyCodeText').textContent = activeRoom.code;
  }

  const dot = el('deviceStatusDot');
  const text = el('deviceCountText');
  const pill = el('deviceCountPill');

  if (!isFirebaseConfigured) {
    dot.className = 'status-dot offline';
    text.textContent = 'Chế độ xem thử';
    pill.title = 'Dán firebaseConfig.js để kết nối thật';
  } else {
    const { totalCount, androidCount, webCount } = state.devices;
    dot.className = totalCount > 0 ? 'status-dot online' : 'status-dot offline';
    if (androidCount > 0 && webCount > 0) {
      text.textContent = `${totalCount} anh em (${androidCount} app · ${webCount} web)`;
    } else {
      text.textContent = `Đã kết nối ${totalCount} anh em`;
    }
    pill.title = `${androidCount} thiết bị app · ${webCount} thiết bị web`;
  }

  const soundBtn = el('soundToggleBtn');
  soundBtn.classList.toggle('muted', !state.soundEnabled);
  el('soundOnIcon').hidden = !state.soundEnabled;
  el('soundOffIcon').hidden = state.soundEnabled;
}

function renderSetupBanners() {
  el('homeSetupBanner').hidden = isFirebaseConfigured;

  const showIosBanner =
    isIosDevice() && !isStandaloneMode() && !getIosGuideDismissed();
  el('iosBanner').hidden = !showIosBanner;

  el('installPwaBtn').hidden = !state.deferredInstallPrompt || isStandaloneMode();
}

function renderWebPushUI() {
  const card = el('webPushCard');
  const title = el('webPushTitle');
  const desc = el('webPushDesc');
  const btn = el('webPushBtn');
  const iosHint = el('webPushIosHint');

  if (!card) return;

  const needsIosInstall = needsIosHomeScreenInstall();
  const supported = isWebPushSupported();
  const perm = getNotificationPermission();

  card.classList.remove('enabled', 'warning');
  btn.classList.remove('enabled', 'warning');
  iosHint.hidden = true;

  if (needsIosInstall) {
    card.hidden = false;
    title.textContent = 'Thông báo nền trên iPhone';
    desc.textContent = 'Cần mở từ icon ngoài Màn hình chính (iOS 16.4+).';
    btn.hidden = true;
    iosHint.hidden = false;
    return;
  }

  if (!supported) {
    card.hidden = true;
    return;
  }

  card.hidden = false;
  btn.hidden = false;

  if (state.isEnablingWebPush) {
    title.textContent = 'Đang kích hoạt thông báo nền...';
    desc.textContent = 'Đang đăng ký Service Worker và lấy mã FCM.';
    btn.textContent = 'Đang bật...';
    btn.disabled = true;
    return;
  }

  if (perm === 'denied') {
    card.classList.add('warning');
    btn.classList.add('warning');
    title.textContent = 'Thông báo nền đang bị chặn';
    desc.textContent = 'Hãy bật lại quyền thông báo trong cài đặt trình duyệt / iPhone.';
    btn.textContent = 'Đã chặn';
    btn.disabled = true;
    return;
  }

  if (perm === 'granted' && state.webPushToken) {
    card.classList.add('enabled');
    btn.classList.add('enabled');
    title.textContent = 'Đã bật thông báo nền ✓';
    desc.textContent = 'Sẵn sàng nhận chuông gọi cả khi tắt tab / khóa màn hình.';
    btn.textContent = 'Đã bật';
    btn.disabled = false;
    return;
  }

  if (perm === 'granted' && !state.webPushToken) {
    card.classList.add('warning');
    title.textContent = 'Cần hoàn tất lấy FCM token';
    desc.textContent = isVapidConfigured
      ? 'Bấm nút để đồng bộ lại token thông báo nền lên phòng.'
      : 'Hãy dán VAPID_KEY vào firebaseConfig.js rồi bấm thử lại.';
    btn.textContent = 'Lấy mã FCM';
    btn.disabled = false;
    return;
  }

  title.textContent = 'Thông báo nền (tắt tab vẫn nhận)';
  desc.textContent = 'Nhận chuông gọi khi tắt tab hoặc khóa màn hình.';
  btn.textContent = 'Bật thông báo nền';
  btn.disabled = false;
}

async function handleEnableWebPush() {
  if (state.isEnablingWebPush) return;
  unlockAudio();

  state.isEnablingWebPush = true;
  renderWebPushUI();
  updateNotifyPermLabel();

  try {
    const result = await enableWebPushAsync();
    if (result.status === 'granted' && result.token) {
      state.webPushToken = result.token;
      saveStoredWebPushToken(result.token);

      if (isFirebaseConfigured) {
        await saveWebPushTokenAsync(
          state.deviceId,
          result.token,
          state.nickname,
          state.currentRoom?.code || null
        );
      }

      showFeedback('success', 'Đã bật thông báo nền và lưu token lên Firestore!');
    } else if (result.status === 'needs-ios-install') {
      showFeedback('info', result.message);
    } else if (result.status === 'denied') {
      showFeedback('warning', result.message);
    } else {
      showFeedback('info', result.message);
    }
  } catch (err) {
    console.error('[Squad Ping Web] Lỗi bật thông báo nền FCM:', err);
    showFeedback(
      'error',
      err instanceof Error ? err.message : 'Không bật được thông báo nền.'
    );
  } finally {
    state.isEnablingWebPush = false;
    renderWebPushUI();
    updateNotifyPermLabel();
  }
}

function renderVoiceChannel(voice) {
  const card = el('voiceCard');
  if (!card || !voice) return;

  const dot = el('voiceStatusDot');
  const filterBadge = el('voiceFilterBadge');
  const countBadge = el('voiceCountBadge');
  const list = el('voiceParticipantList');
  const pttCheckbox = el('voicePttCheckbox');
  const pttKeyBtn = el('voicePttKeyBtn');
  const gateSlider = el('voiceGateSlider');
  const gateValue = el('voiceGateValue');
  const pttHoldBtn = el('voicePttHoldBtn');
  const pttHoldText = el('voicePttHoldText');
  const errBox = el('voiceError');
  const joinBtn = el('voiceJoinBtn');
  const joinBtnText = el('voiceJoinBtnText');
  const activeBtns = el('voiceActiveBtns');
  const muteBtn = el('voiceMuteBtn');
  const muteText = el('voiceMuteBtnText');
  const micOnIcon = el('voiceMicOnIcon');
  const micOffIcon = el('voiceMicOffIcon');

  const isConnected = voice.status === 'connected' || voice.status === 'reconnecting';
  const isConnecting = voice.status === 'connecting';

  card.classList.toggle('connected', isConnected);
  dot.className = 'voice-dot';
  if (isConnected) dot.classList.add('connected');
  else if (isConnecting || voice.status === 'reconnecting') dot.classList.add('connecting');

  if (filterBadge) {
    if (isConnected && (voice.dspActive || voice.voiceIsolationApplied)) {
      const parts = [];
      if (voice.dspActive) parts.push('Lọc sâu · Gate');
      if (voice.voiceIsolationApplied) parts.push('Tách giọng');
      filterBadge.textContent = parts.join(' · ');
      filterBadge.hidden = false;
    } else {
      filterBadge.hidden = true;
    }
  }

  if (gateSlider && gateValue) {
    const db = Number.isFinite(voice.noiseGateThresholdDb)
      ? voice.noiseGateThresholdDb
      : -42;
    if (document.activeElement !== gateSlider) {
      gateSlider.value = String(db);
    }
    gateValue.textContent = `${db} dB`;
  }

  if (pttCheckbox) {
    pttCheckbox.checked = Boolean(voice.pttEnabled);
  }
  if (pttKeyBtn) {
    pttKeyBtn.classList.toggle('binding', state.isBindingPttKey);
    pttKeyBtn.textContent = state.isBindingPttKey
      ? 'Bấm phím bất kỳ...'
      : `Giữ: ${voice.pttKeyLabel || formatPttKeyLabel(voice.pttKeyCode)}`;
  }

  const participantCount = Array.isArray(voice.participants) ? voice.participants.length : 0;
  countBadge.textContent = isConnected
    ? `${participantCount} trong kênh`
    : voice.status === 'connecting'
      ? 'Đang nối...'
      : '0 người';

  list.textContent = '';
  if (!isConnected || participantCount === 0) {
    const empty = document.createElement('div');
    empty.className = 'voice-empty';
    empty.textContent = isConnecting
      ? 'Đang xin quyền Micro & kết nối tới LiveKit...'
      : 'Chưa tham gia kênh thoại.';
    list.appendChild(empty);
  } else {
    voice.participants.forEach((member) => {
      const row = document.createElement('div');
      row.className = member.isSpeaking ? 'voice-member speaking' : 'voice-member';

      const avatar = document.createElement('div');
      avatar.className = 'voice-avatar';
      avatar.textContent = (member.name || '?').trim().charAt(0).toUpperCase() || '?';

      const nameWrap = document.createElement('div');
      nameWrap.className = 'voice-member-name';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'ellipsis';
      nameSpan.textContent = member.name || 'Đồng đội';
      nameWrap.appendChild(nameSpan);

      if (member.isLocal) {
        const youTag = document.createElement('span');
        youTag.className = 'voice-you-tag';
        youTag.textContent = 'Bạn';
        nameWrap.appendChild(youTag);
      }

      const micWrap = document.createElement('span');
      micWrap.className = member.isMuted ? 'voice-mic-state muted' : 'voice-mic-state';
      micWrap.title = member.isMuted ? 'Mic đang tắt' : 'Mic đang bật';
      micWrap.appendChild(
        createSvgIcon(
          member.isMuted
            ? '<line x1="2" y1="2" x2="22" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" y1="19" x2="12" y2="22"/>'
            : '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/>',
          14
        )
      );

      row.append(avatar, nameWrap, micWrap);
      list.appendChild(row);
    });
  }

  if (voice.error) {
    errBox.textContent = voice.error;
    errBox.hidden = false;
  } else {
    errBox.hidden = true;
  }

  joinBtn.hidden = isConnected;
  joinBtn.disabled = isConnecting;
  joinBtnText.textContent = isConnecting ? 'Đang kết nối...' : 'Vào kênh thoại';

  if (pttHoldBtn && pttHoldText) {
    const showHoldBtn = isConnected && Boolean(voice.pttEnabled);
    pttHoldBtn.hidden = !showHoldBtn;
    pttHoldBtn.classList.toggle('holding', Boolean(voice.isPttHolding));
    pttHoldText.textContent = voice.isPttHolding
      ? 'Đang nói... (thả để tắt)'
      : `Giữ ${voice.pttKeyLabel || 'Space'} để nói`;
  }

  activeBtns.hidden = !isConnected;
  muteBtn.classList.toggle('muted', Boolean(voice.isMuted));
  muteText.textContent = voice.isMuted ? 'Bật Mic' : 'Tắt Mic';
  micOnIcon.hidden = Boolean(voice.isMuted);
  micOffIcon.hidden = !voice.isMuted;
}

function renderDiscordVoice() {
  const body = el('discordVoiceBody');
  const dot = el('discordStatusDot');
  const badge = el('discordTotalBadge');
  const refreshBtn = el('discordRefreshBtn');
  if (!body || !dot || !badge) return;

  if (refreshBtn) {
    refreshBtn.classList.toggle('loading', state.isFetchingDiscord);
    refreshBtn.disabled = state.isFetchingDiscord;
  }

  const data = state.discordData;
  body.textContent = '';

  if (!data) {
    dot.className = 'discord-dot';
    badge.className = 'discord-count-badge';
    badge.textContent = '0';
    const line = document.createElement('div');
    line.className = 'discord-muted-line';
    line.textContent = 'Đang tải kênh thoại Discord...';
    body.appendChild(line);
    return;
  }

  if (!data.ok) {
    dot.className = 'discord-dot';
    badge.className = 'discord-count-badge';
    badge.textContent = '—';
    const line = document.createElement('div');
    line.className = 'discord-muted-line';
    line.textContent = data.error || 'Không tải được dữ liệu Discord.';
    body.appendChild(line);
    return;
  }

  const total = Number(data.totalInVoice) || 0;
  dot.className = total > 0 ? 'discord-dot active' : 'discord-dot';
  badge.className = total > 0 ? 'discord-count-badge active' : 'discord-count-badge';
  badge.textContent = total > 0 ? `${total} online` : '0';

  if (!Array.isArray(data.channels) || data.channels.length === 0) {
    const line = document.createElement('div');
    line.className = 'discord-muted-line';
    line.textContent = 'Chưa có kênh thoại công khai nào.';
    body.appendChild(line);
    return;
  }

  data.channels.forEach((channel) => {
    const hasMembers = channel.members.length > 0;
    const item = document.createElement('div');
    item.className = hasMembers ? 'discord-channel occupied' : 'discord-channel';

    const row = document.createElement('div');
    row.className = 'discord-channel-row';

    const link = document.createElement('a');
    link.className = 'discord-channel-link';
    link.href = channel.deepLinkUrl;
    link.title = `Mở kênh ${channel.name} trong ứng dụng Discord`;

    const icon = createSvgIcon(
      '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
      14
    );
    icon.classList.add('discord-channel-icon');

    const name = document.createElement('span');
    name.className = 'discord-channel-name ellipsis';
    name.textContent = channel.name;

    const count = document.createElement('span');
    count.className = 'discord-channel-count';
    count.textContent = String(channel.members.length);

    link.append(icon, name, count);

    const webLink = document.createElement('a');
    webLink.className = 'discord-web-link';
    webLink.href = channel.webUrl;
    webLink.target = '_blank';
    webLink.rel = 'noopener noreferrer';
    webLink.title = `Mở kênh ${channel.name} trên Discord Web`;
    webLink.textContent = 'Mở web';

    row.append(link, webLink);
    item.appendChild(row);

    if (hasMembers) {
      const membersWrap = document.createElement('div');
      membersWrap.className = 'discord-members';

      channel.members.forEach((member) => {
        const mRow = document.createElement('div');
        mRow.className = 'discord-member';

        const initial = (member.username || '?').trim().charAt(0).toUpperCase() || '?';
        const makeFallback = () => {
          const fb = document.createElement('span');
          fb.className = 'discord-member-fallback';
          fb.textContent = initial;
          return fb;
        };

        if (member.avatarUrl) {
          const img = document.createElement('img');
          img.className = 'discord-member-avatar';
          img.src = member.avatarUrl;
          img.alt = member.username;
          img.width = 20;
          img.height = 20;
          img.loading = 'lazy';
          img.referrerPolicy = 'no-referrer';
          img.addEventListener('error', () => {
            img.replaceWith(makeFallback());
          });
          mRow.appendChild(img);
        } else {
          mRow.appendChild(makeFallback());
        }

        const mName = document.createElement('span');
        mName.className = 'discord-member-name ellipsis';
        mName.textContent = member.username;
        mRow.appendChild(mName);
        membersWrap.appendChild(mRow);
      });

      item.appendChild(membersWrap);
    }

    body.appendChild(item);
  });
}

async function refreshDiscordVoice({ force = false } = {}) {
  if (state.isFetchingDiscord) return;
  if (!force && document.hidden) return;
  if (!force && el('screenHome').hidden) return;

  state.isFetchingDiscord = true;
  renderDiscordVoice();

  try {
    const result = await fetchDiscordVoiceChannelsAsync();
    state.discordData = result;
    state.discordLastFetchMs = Date.now();
  } catch {
    state.discordData = {
      ok: false,
      channels: [],
      error: 'Không kết nối được tới Discord Widget API.',
    };
  } finally {
    state.isFetchingDiscord = false;
    renderDiscordVoice();
  }
}

function startDiscordPolling() {
  if (state.discordTimer) {
    clearInterval(state.discordTimer);
  }
  void refreshDiscordVoice({ force: true });
  state.discordTimer = setInterval(() => {
    void refreshDiscordVoice();
  }, DISCORD_REFRESH_INTERVAL_MS);
}

function renderPresets() {
  const row = el('presetRow');
  row.textContent = '';

  GAME_PRESETS.forEach((preset) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isSelected = preset.id === state.selectedPresetId;
    btn.className = isSelected ? 'game-chip selected' : 'game-chip';

    const icon = createSvgIcon(PRESET_ICONS[preset.icon] || PRESET_ICONS.bolt, 13);

    const label = document.createElement('span');
    label.textContent = preset.label;

    btn.append(icon, label);
    btn.addEventListener('click', () => {
      unlockAudio();
      state.selectedPresetId = preset.id;
      state.customMessage = '';
      el('customMessageInput').value = '';
      el('customMessageClear').hidden = true;
      renderPresets();
      renderPreview();
    });

    row.appendChild(btn);
  });

  el('customMessageInput').placeholder = `Lời nhắn riêng (mặc định: ${getActivePreset().defaultMessage})`;
}

function renderPreview() {
  const activeRoom = state.currentRoom || { name: 'Phòng xem thử' };
  const preset = getActivePreset();
  el('previewTitle').textContent = `📞 [${activeRoom.name}] ${state.nickname} đang gọi!`;
  el('previewBody').textContent = `${preset.label} - ${getEffectiveMessage()}`;
}

function renderPingButton() {
  const wrapper = el('pingWrapper');
  const btn = el('bigPingBtn');
  const content = el('pingBtnContent');
  const barTrack = el('cooldownBarTrack');
  const barFill = el('cooldownBarFill');
  const hint = el('pingHintText');

  const isCoolingDown = state.cooldownLeft > 0;
  const disabled = isCoolingDown || state.isSending;

  btn.disabled = disabled;
  btn.classList.toggle('cooldown', isCoolingDown);
  wrapper.classList.toggle('disabled', disabled);

  content.textContent = '';

  if (state.isSending) {
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    const label = document.createElement('span');
    label.className = 'sending-label';
    label.textContent = 'ĐANG GỌI...';
    content.append(spinner, label);
    btn.setAttribute('aria-label', 'Đang gửi cuộc gọi');
  } else if (isCoolingDown) {
    const num = document.createElement('span');
    num.className = 'cooldown-num';
    num.textContent = `${state.cooldownLeft}s`;
    const sub = document.createElement('span');
    sub.className = 'cooldown-sub';
    sub.textContent = 'CHỜ HỒI CHIÊU';
    content.append(num, sub);
    btn.setAttribute('aria-label', `Đang chờ hồi chiêu ${state.cooldownLeft} giây`);
  } else {
    const bolt = createSvgIcon(PRESET_ICONS.bolt, 17);
    bolt.classList.add('ping-bolt');
    const title = document.createElement('span');
    title.className = 'ping-title';
    title.textContent = 'GỌI ANH EM';
    const sub = document.createElement('span');
    sub.className = 'ping-sub';
    sub.textContent = 'PING';
    content.append(bolt, title, sub);
    btn.setAttribute('aria-label', 'Bấm để gọi anh em vào game');
  }

  if (barTrack && barFill) {
    if (isCoolingDown) {
      const pct = Math.max(0, Math.min(100, (state.cooldownLeft / COOLDOWN_SECONDS) * 100));
      barTrack.hidden = false;
      barFill.style.width = `${pct}%`;
    } else {
      barTrack.hidden = true;
      barFill.style.width = '0%';
    }
  }

  const activeCode = state.currentRoom ? state.currentRoom.code : 'DEMO26';
  hint.textContent = isCoolingDown
    ? 'Đợi hết đếm ngược để tránh gửi lặp.'
    : `Phát chuông & thông báo tới phòng ${activeCode}.`;
}

function renderHistory() {
  const body = el('historyBody');
  const liveDot = el('historyLiveDot');
  body.textContent = '';

  if (!isFirebaseConfigured) {
    liveDot.classList.add('off');
    if (state.pings.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'history-empty';
      empty.textContent =
        'Dán cấu hình vào firebaseConfig.js để đồng bộ lịch sử gọi realtime với app Android.';
      body.appendChild(empty);
      return;
    }
  } else {
    liveDot.classList.toggle('off', Boolean(state.firestoreError));
  }

  if (state.firestoreError) {
    const err = document.createElement('div');
    err.className = 'history-empty warn';
    err.textContent = state.firestoreError;
    body.appendChild(err);
    return;
  }

  if (state.isLoadingPings) {
    const loading = document.createElement('div');
    loading.className = 'history-empty';
    loading.textContent = 'Đang tải lịch sử gọi...';
    body.appendChild(loading);
    return;
  }

  if (state.pings.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = 'Chưa có lượt gọi nào trong phòng này.';
    body.appendChild(empty);
    return;
  }

  const nowMs = Date.now();
  state.pings.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'history-row';

    const initial = (item.senderName || item.nickname || '?').trim().charAt(0).toUpperCase() || '?';

    const avatar = document.createElement('div');
    avatar.className = 'history-avatar';
    avatar.textContent = initial;

    const content = document.createElement('div');
    content.className = 'history-row-content';

    const top = document.createElement('div');
    top.className = 'history-row-top';

    const senderWrap = document.createElement('div');
    senderWrap.className = 'history-sender';

    const senderName = document.createElement('span');
    senderName.className = 'ellipsis';
    senderName.textContent = item.senderName || item.nickname || 'Ẩn danh';
    senderWrap.appendChild(senderName);

    const tag = document.createElement('span');
    tag.className = 'platform-tag';
    tag.textContent = item.platform === 'web' ? 'WEB' : 'APP';
    senderWrap.appendChild(tag);

    const time = document.createElement('span');
    time.className = 'history-time';
    time.textContent = formatPingTime(item.createdAtMs, nowMs);

    top.append(senderWrap, time);

    const msg = document.createElement('div');
    msg.className = 'history-msg';
    msg.textContent =
      item.gameName && !item.message.startsWith(item.gameName)
        ? `${item.gameName} - ${item.message}`
        : item.message;

    content.append(top, msg);
    row.append(avatar, content);
    body.appendChild(row);
  });
}

function showFeedback(type, text) {
  if (state.feedbackTimer) clearTimeout(state.feedbackTimer);
  const pill = el('feedbackPill');
  const hint = el('pingHintText');
  pill.className = `feedback-pill ${type}`;
  el('feedbackText').textContent = text;
  pill.hidden = false;
  hint.hidden = true;

  state.feedbackTimer = setTimeout(() => {
    pill.hidden = true;
    hint.hidden = false;
  }, 4800);
}

function showLiveBanner(title, text) {
  if (state.bannerTimer) clearTimeout(state.bannerTimer);
  el('liveBannerTitle').textContent = title;
  el('liveBannerText').textContent = text;
  el('liveBanner').hidden = false;

  state.bannerTimer = setTimeout(() => {
    el('liveBanner').hidden = true;
  }, 5500);
}

function fireShockwave() {
  const ring = el('shockwaveRing');
  ring.classList.remove('fire');
  // Trigger reflow để chạy lại animation
  void ring.offsetWidth;
  ring.classList.add('fire');
}

function showIncomingCall(ping) {
  state.incomingCallMeta = ping || null;
  const roomName = state.currentRoom ? state.currentRoom.name : 'Phòng xem thử';
  const roomCode = ping.roomCode || (state.currentRoom ? state.currentRoom.code : 'DEMO26');
  const caller = ping.senderName || ping.nickname || 'Đồng đội';
  const initial = caller.trim().charAt(0).toUpperCase() || 'G';

  el('incomingRoomLabel').textContent = `${roomName} • #${roomCode}`;
  el('incomingAvatar').textContent = initial;
  el('incomingCallerName').textContent = caller;
  el('incomingGameName').textContent = ping.gameName || 'Vào game ngay!';
  el('incomingMessageText').textContent = ping.message || 'Vào quẩy ngay anh em!';
  el('modalIncomingCall').hidden = false;

  startIncomingRing(state.soundEnabled);
  showLiveBanner(`📞 ${caller} đang gọi!`, `${ping.gameName} - ${ping.message}`);

  // Bắn thông báo hệ thống nếu người dùng đã cấp quyền Notification và đang chuyển tab
  if (
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted' &&
    document.hidden
  ) {
    try {
      const title = `📞 [${roomName}] ${caller} đang gọi!`;
      const options = {
        body: `${ping.gameName} - ${ping.message}`,
        icon: './icons/icon-192.png',
        badge: './icons/favicon-32.png',
        tag: `squad-ping-${ping.id || Date.now()}`,
        renotify: true,
        data: {
          url: './',
          roomCode,
          callId: ping.callId || state.activeCall?.callId || '',
        },
      };
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready
          .then((reg) => reg.showNotification(title, options))
          .catch(() => {});
      } else {
        new Notification(title, options);
      }
    } catch {
      // iOS Safari non-PWA hoặc trình duyệt không cho tạo Notification
    }
  }
}

function closeIncomingCall() {
  stopIncomingRing();
  el('modalIncomingCall').hidden = true;
}

function isActiveCallFresh(activeCall) {
  if (!activeCall || !activeCall.callId) return false;
  if (activeCall.status === 'ended') return false;
  return Date.now() - activeCall.createdAtMs <= ACTIVE_CALL_MAX_AGE_MS;
}

function clearActiveCallExpireTimer() {
  if (state.activeCallExpireTimer) {
    clearTimeout(state.activeCallExpireTimer);
    state.activeCallExpireTimer = null;
  }
}

async function handleAcceptIncomingCall(callIdOverride = '') {
  closeIncomingCall();
  unlockAudio();

  if (!isFirebaseConfigured || !state.currentRoom) {
    return;
  }

  const roomCode = state.currentRoom.code;
  const metaCallId = state.incomingCallMeta?.callId || '';
  const activeCallId = isActiveCallFresh(state.activeCall) ? state.activeCall.callId : '';
  const callId = String(callIdOverride || activeCallId || metaCallId || Date.now().toString());
  state.incomingCallMeta = null;

  if (state.handledCallIds.has(callId)) {
    return;
  }
  state.handledCallIds.add(callId);

  try {
    await acceptActiveCallAsync(roomCode, {
      acceptedBy: state.deviceId,
      acceptedByName: state.nickname,
      expectedCallId: callId,
    });
  } catch (err) {
    console.error('[Squad Ping Web] Không cập nhật được activeCall = accepted:', err);
  }

  const voice = getVoiceSnapshot();
  if (voice.status === 'connected' && voice.roomCode === roomCode) {
    return;
  }

  showFeedback('success', 'Đã đồng ý lời gọi! Đang vào kênh thoại...');
  await joinVoiceRoom({
    roomCode,
    nickname: state.nickname,
    deviceId: state.deviceId,
  });
}

function stopRoomSubscriptions() {
  clearActiveCallExpireTimer();
  if (typeof state.unsubDevices === 'function') {
    state.unsubDevices();
    state.unsubDevices = null;
  }
  if (typeof state.unsubPings === 'function') {
    state.unsubPings();
    state.unsubPings = null;
  }
  if (typeof state.unsubActiveCall === 'function') {
    state.unsubActiveCall();
    state.unsubActiveCall = null;
  }
}

async function startRoomSubscriptions() {
  stopRoomSubscriptions();
  if (!isFirebaseConfigured || !state.currentRoom) {
    state.isLoadingPings = false;
    state.firestoreError = null;
    renderHistory();
    renderHomeHeader();
    return;
  }

  const targetCode = state.currentRoom.code;
  state.isLoadingPings = true;
  state.firestoreError = null;
  state.hasLoadedInitialPings = false;
  state.handledPingIds = new Set();
  renderHistory();

  try {
    const unsubDevices = await subscribeRoomDevicesAsync(
      targetCode,
      (info) => {
        if (!state.currentRoom || state.currentRoom.code !== targetCode) return;
        state.devices = info;
        renderHomeHeader();
      },
      (err) => {
        state.firestoreError = `Không đọc được danh sách thiết bị: ${err.message}`;
        renderHistory();
      }
    );

    const unsubPings = await subscribeRecentRoomPingsAsync(
      targetCode,
      (items) => {
        if (!state.currentRoom || state.currentRoom.code !== targetCode) return;

        if (!state.hasLoadedInitialPings) {
          // Ghi nhớ lịch sử cũ lúc mới mở phòng để không đổ chuông oan
          items.forEach((item) => state.handledPingIds.add(item.id));
          state.hasLoadedInitialPings = true;
        } else {
          const nowMs = Date.now();
          const newIncoming = items.find((item) => {
            if (state.handledPingIds.has(item.id)) return false;
            const isRecent = nowMs - item.createdAtMs <= INCOMING_CALL_MAX_AGE_MS;
            const isOwnDevice =
              item.senderDeviceId && item.senderDeviceId === state.deviceId;
            const isOwnJustSent =
              !item.senderDeviceId &&
              nowMs <= state.ownPendingPingWindowUntil &&
              item.senderName === state.nickname;
            return isRecent && !isOwnDevice && !isOwnJustSent;
          });

          items.forEach((item) => state.handledPingIds.add(item.id));
          if (newIncoming) {
            showIncomingCall(newIncoming);
          }
        }

        state.pings = items;
        state.isLoadingPings = false;
        state.firestoreError = null;
        renderHistory();
      },
      (err) => {
        state.isLoadingPings = false;
        state.firestoreError = `Không tải được lịch sử: ${err.message}`;
        renderHistory();
      }
    );

    const unsubActiveCall = await subscribeRoomActiveCallAsync(
      targetCode,
      (activeCall) => {
        if (!state.currentRoom || state.currentRoom.code !== targetCode) return;

        state.activeCall = activeCall;
        if (!activeCall || !activeCall.callId) return;

        const prevStatus = state.lastActiveCallStatusById.get(activeCall.callId) || null;
        state.lastActiveCallStatusById.set(activeCall.callId, activeCall.status);

        // Chỉ xử lý các activeCall mới phát sinh trong vòng 60 giây gần nhất (chống ép vào kênh khi tải lại trang)
        if (!isActiveCallFresh(activeCall)) {
          state.pendingAcceptCallFromNotification = false;
          return;
        }

        // Trường hợp mở web trực tiếp từ thông báo để đồng ý cuộc gọi
        if (
          state.pendingAcceptCallFromNotification &&
          activeCall.callerId !== state.deviceId &&
          !state.handledCallIds.has(activeCall.callId) &&
          (activeCall.status === 'ringing' || activeCall.status === 'accepted')
        ) {
          state.pendingAcceptCallFromNotification = false;
          void handleAcceptIncomingCall(activeCall.callId);
          return;
        }

        // Máy NGƯỜI GỌI: khi activeCall chuyển từ 'ringing' -> 'accepted' và callerId === deviceId của mình
        const isMyOutgoingCall = activeCall.callerId === state.deviceId;
        const justAccepted =
          activeCall.status === 'accepted' &&
          (prevStatus === 'ringing' || state.currentOutgoingCallId === activeCall.callId);

        if (
          isMyOutgoingCall &&
          justAccepted &&
          activeCall.acceptedBy !== state.deviceId &&
          !state.handledCallIds.has(activeCall.callId)
        ) {
          state.handledCallIds.add(activeCall.callId);
          if (state.currentOutgoingCallId === activeCall.callId) {
            state.currentOutgoingCallId = null;
          }
          clearActiveCallExpireTimer();

          const accepterName = activeCall.acceptedByName || 'Đồng đội';
          const toastText = `${accepterName} đã đồng ý! Đang vào kênh thoại...`;
          showLiveBanner('📞 Đã có người bắt máy!', toastText);
          showFeedback('success', toastText);

          const voice = getVoiceSnapshot();
          if (!(voice.status === 'connected' && voice.roomCode === targetCode)) {
            void joinVoiceRoom({
              roomCode: targetCode,
              nickname: state.nickname,
              deviceId: state.deviceId,
            });
          }
        }
      },
      (err) => {
        console.error('[Squad Ping Web] Lỗi lắng nghe activeCall:', err);
      }
    );

    // Kiểm tra phòng chưa đổi trong lúc await import SDK
    if (!state.currentRoom || state.currentRoom.code !== targetCode) {
      unsubDevices();
      unsubPings();
      unsubActiveCall();
      return;
    }

    state.unsubDevices = unsubDevices;
    state.unsubPings = unsubPings;
    state.unsubActiveCall = unsubActiveCall;
  } catch (err) {
    state.isLoadingPings = false;
    state.firestoreError =
      err instanceof Error ? err.message : 'Lỗi kết nối Firebase Firestore.';
    renderHistory();
  }
}

function startCooldownTimer() {
  if (state.cooldownTimer) {
    clearInterval(state.cooldownTimer);
    state.cooldownTimer = null;
  }

  const tick = () => {
    const next = calcCooldownLeft(state.lastPingAt);
    if (next !== state.cooldownLeft) {
      state.cooldownLeft = next;
      renderPingButton();
    }
    if (next === 0 && state.cooldownTimer) {
      clearInterval(state.cooldownTimer);
      state.cooldownTimer = null;
    }
  };

  tick();
  if (state.cooldownLeft > 0) {
    state.cooldownTimer = setInterval(tick, 250);
  }
}

function triggerCooldown() {
  const now = Date.now();
  state.lastPingAt = now;
  saveLastPingAt(now);
  startCooldownTimer();
}

async function handlePingClick() {
  if (state.isSending || state.cooldownLeft > 0) return;
  unlockAudio();
  fireShockwave();
  playSendConfirmBlip(state.soundEnabled);

  const preset = getActivePreset();
  const message = getEffectiveMessage();

  if (!isFirebaseConfigured || !state.currentRoom) {
    state.pings = [
      {
        id: `demo-${Date.now()}`,
        roomCode: 'DEMO26',
        senderName: state.nickname,
        nickname: state.nickname,
        gameName: preset.label,
        message,
        platform: 'web',
        senderDeviceId: state.deviceId,
        createdAtMs: Date.now(),
      },
      ...state.pings,
    ].slice(0, 5);
    triggerCooldown();
    renderHistory();
    showFeedback(
      'warning',
      'Đã mô phỏng cuộc gọi! Dán config vào firebaseConfig.js để gọi thật.'
    );
    return;
  }

  state.isSending = true;
  state.ownPendingPingWindowUntil = Date.now() + 8000;
  renderPingButton();

  try {
    // 1. Tạo callId mới và ghi activeCall (status: 'ringing') lên rooms/{roomCode}
    const callId = Date.now().toString();
    state.currentOutgoingCallId = callId;
    state.lastActiveCallStatusById.set(callId, 'ringing');
    clearActiveCallExpireTimer();

    try {
      const createdCall = await startActiveCallAsync(state.currentRoom.code, {
        callId,
        callerId: state.deviceId,
        callerName: state.nickname,
      });
      if (createdCall) {
        state.activeCall = createdCall;
      }
      // Tự đánh dấu ended nếu sau 60 giây không ai bắt máy
      const callingRoomCode = state.currentRoom.code;
      state.activeCallExpireTimer = setTimeout(() => {
        if (
          state.activeCall &&
          state.activeCall.callId === callId &&
          state.activeCall.status === 'ringing'
        ) {
          void endActiveCallAsync(callingRoomCode, callId);
          if (state.currentOutgoingCallId === callId) {
            state.currentOutgoingCallId = null;
          }
        }
      }, ACTIVE_CALL_MAX_AGE_MS);
    } catch (callErr) {
      console.error('[Squad Ping Web] Không ghi được activeCall lên Firestore:', callErr);
    }

    // 2. Ghi Firestore `pings` ngay lập tức để lưu lịch sử và đổ chuông realtime trên Web
    const recorded = await recordPingAsync({
      roomCode: state.currentRoom.code,
      nickname: state.nickname,
      gameName: preset.label,
      message,
      sentToCount: Math.max(0, state.devices.totalCount - 1),
      senderDeviceId: state.deviceId,
      callId,
    });
    state.handledPingIds.add(recorded.id);
    triggerCooldown();

    // 3. Sau khi lưu ping, truy vấn collection `devices` để lấy đồng thời:
    //    - `expoTokens` (`expoPushToken` hoặc `token`) gửi sang máy Android
    //    - `webPushTokens` (`webPushToken`) gửi sang các máy Web khác đã tắt tab (nếu đã cấu hình Worker)
    let expoTokens = [];
    let webPushTokens = [];
    let pushRes = { sentCount: 0, failedCount: 0, blockedByCors: false };
    let webPushRes = { sentCount: 0, failedCount: 0, skipped: true };
    let pushQueryFailed = false;

    try {
      const targets = await fetchRoomPushTargetsAsync(
        state.currentRoom.code,
        state.deviceId
      );
      expoTokens = targets.expoTokens;
      webPushTokens = targets.webPushTokens;

      if (expoTokens.length > 0) {
        pushRes = await trySendExpoPushToAndroidAsync({
          tokens: expoTokens,
          roomCode: state.currentRoom.code,
          roomName: state.currentRoom.name,
          nickname: state.nickname,
          senderName: state.nickname,
          gameName: preset.label,
          message,
          callId,
        });
      }
    } catch (pushErr) {
      pushQueryFailed = true;
      console.error(
        '[Squad Ping Web] Lỗi khi truy vấn token hoặc gửi push tới máy Android:',
        pushErr
      );
    }

    // 4. Tùy chọn gửi kèm Web Push (FCM) tới các thiết bị Web khác — cô lập try/catch riêng
    //    để không bao giờ ảnh hưởng luồng gọi Android nếu chưa cấu hình Worker `/web-push`.
    if (webPushTokens.length > 0) {
      try {
        webPushRes = await trySendWebPushToBrowsersAsync({
          tokens: webPushTokens,
          roomCode: state.currentRoom.code,
          roomName: state.currentRoom.name,
          nickname: state.nickname,
          senderName: state.nickname,
          gameName: preset.label,
          message,
          pingId: recorded.id,
          callId,
        });
      } catch (webErr) {
        console.error('[Squad Ping Web] Lỗi khi gửi kèm Web Push:', webErr);
      }
    }

    const webSuffix =
      webPushRes.sentCount > 0 ? ` + ${webPushRes.sentCount} máy web nền` : '';

    if (pushRes.sentCount > 0) {
      showFeedback(
        'success',
        pushRes.failedCount > 0
          ? `Đã gọi ${pushRes.sentCount} máy Android${webSuffix} (${pushRes.failedCount} máy lỗi)!`
          : `Đã gọi ${pushRes.sentCount} máy Android${webSuffix} & báo tới anh em web!`
      );
    } else if (webPushRes.sentCount > 0) {
      showFeedback(
        'success',
        `Đã gửi thông báo nền tới ${webPushRes.sentCount} máy web khác!`
      );
    } else if (pushRes.blockedByCors) {
      showFeedback(
        'info',
        `Đã lưu & báo realtime trên Web! (Trình duyệt chặn CORS khi gọi thẳng Expo Push tới ${expoTokens.length} máy Android — xem Console)`
      );
    } else if (pushQueryFailed || pushRes.failedCount > 0) {
      showFeedback(
        'info',
        `Đã lưu lịch sử & báo realtime trên Web! (Chưa gửi được push tới Android — xem Console)`
      );
    } else if (state.devices.webCount > 1) {
      showFeedback(
        'success',
        `Đang đổ chuông tới ${state.devices.webCount - 1} anh em web khác!`
      );
    } else {
      showFeedback(
        'info',
        `Đã phát ping trong phòng ${state.currentRoom.code}!`
      );
    }
  } catch (err) {
    showFeedback(
      'error',
      err instanceof Error ? `Lỗi gửi cuộc gọi: ${err.message}` : 'Không gửi được ping.'
    );
  } finally {
    state.isSending = false;
    renderPingButton();
  }
}

async function enterRoom(room) {
  if (state.copyTimer) {
    clearTimeout(state.copyTimer);
    state.copyTimer = null;
  }
  el('copyCodeBtn').classList.remove('copied');

  const voice = getVoiceSnapshot();
  if (voice.roomCode && voice.roomCode !== room.code) {
    void leaveVoiceRoom();
  }

  state.currentRoom = room;
  state.activeCall = null;
  state.currentOutgoingCallId = null;
  state.incomingCallMeta = null;
  state.lastActiveCallStatusById = new Map();
  state.isDemoMode = false;
  state.isSwitchingRoom = false;
  saveStoredRoom(room);
  renderScreens();

  if (isFirebaseConfigured) {
    upsertWebDeviceAsync(
      state.deviceId,
      state.nickname,
      room.code,
      state.webPushToken
    ).catch(() => {});
  }
  await startRoomSubscriptions();
}

async function leaveRoom() {
  if (state.copyTimer) {
    clearTimeout(state.copyTimer);
    state.copyTimer = null;
  }
  el('copyCodeBtn').classList.remove('copied');

  const prevRoom = state.currentRoom;
  if (prevRoom && state.activeCall?.callId && state.activeCall.status === 'ringing' && state.activeCall.callerId === state.deviceId) {
    void endActiveCallAsync(prevRoom.code, state.activeCall.callId);
  }
  state.activeCall = null;
  state.currentOutgoingCallId = null;
  state.incomingCallMeta = null;
  await leaveVoiceRoom();
  stopRoomSubscriptions();
  clearStoredRoom();
  state.currentRoom = null;
  state.isDemoMode = false;
  state.isSwitchingRoom = false;
  state.pings = [];
  state.devices = {
    totalCount: 0,
    webCount: 0,
    androidCount: 0,
    expoTokens: [],
    webPushTokens: [],
  };
  renderScreens();

  if (isFirebaseConfigured && prevRoom) {
    leaveWebDeviceRoomAsync(state.deviceId).catch(() => {});
  }
}

function switchRoomTab(mode) {
  const isJoin = mode === 'join';
  el('joinForm').hidden = !isJoin;
  el('createForm').hidden = isJoin;
  el('tabJoinBtn').classList.toggle('active-cyan', isJoin);
  el('tabJoinBtn').classList.toggle('active-red', false);
  el('tabJoinBtn').setAttribute('aria-selected', String(isJoin));
  el('tabCreateBtn').classList.toggle('active-red', !isJoin);
  el('tabCreateBtn').classList.toggle('active-cyan', false);
  el('tabCreateBtn').setAttribute('aria-selected', String(!isJoin));
  el('joinError').hidden = true;
  el('createError').hidden = true;
}

function updateNotifyPermLabel() {
  const label = el('sheetNotifyPermText');
  const btn = el('sheetNotifyPermBtn');
  if (needsIosHomeScreenInstall()) {
    label.textContent = 'Thêm ra Màn hình chính iPhone để bật thông báo';
    btn.disabled = true;
    return;
  }
  if (!isWebPushSupported()) {
    label.textContent = 'Thông báo nền chưa hỗ trợ ở trình duyệt này';
    btn.disabled = true;
    return;
  }
  btn.disabled = false;
  if (Notification.permission === 'granted' && state.webPushToken) {
    label.textContent = 'Đã bật thông báo nền ✓ (bấm để đồng bộ lại)';
  } else if (Notification.permission === 'granted') {
    label.textContent = 'Lấy lại FCM token thông báo nền';
  } else if (Notification.permission === 'denied') {
    label.textContent = 'Thông báo nền đang bị chặn trong cài đặt';
  } else {
    label.textContent = 'Bật thông báo nền (FCM)';
  }
}

function bindEvents() {
  // Mở khóa Web Audio ngay lần chạm đầu tiên (quan trọng cho iPhone Safari)
  const unlockOnce = () => {
    unlockAudio();
  };
  document.addEventListener('pointerdown', unlockOnce, { once: true, passive: true });
  document.addEventListener('touchend', unlockOnce, { once: true, passive: true });

  // Setup screen
  const setupInput = el('setupNicknameInput');
  const setupCounter = el('setupCounter');
  const setupClear = el('setupNicknameClear');
  setupInput.addEventListener('input', () => {
    setupCounter.textContent = `${setupInput.value.length}/${MAX_NICKNAME_LENGTH}`;
    setupClear.hidden = setupInput.value.length === 0;
    el('setupError').textContent = '';
  });
  setupClear.addEventListener('click', () => {
    setupInput.value = '';
    setupCounter.textContent = `0/${MAX_NICKNAME_LENGTH}`;
    setupClear.hidden = true;
    setupInput.focus();
  });

  el('setupForm').addEventListener('submit', (e) => {
    e.preventDefault();
    unlockAudio();
    const clean = setupInput.value.trim();
    if (clean.length < 2) {
      el('setupError').textContent = 'Biệt danh cần ít nhất 2 ký tự.';
      return;
    }
    state.nickname = clean;
    saveStoredNickname(clean);
    if (isFirebaseConfigured) {
      upsertWebDeviceAsync(
        state.deviceId,
        clean,
        state.currentRoom?.code || null,
        state.webPushToken
      ).catch(() => {});
    }
    renderScreens();
  });

  // Room screen
  el('roomBackBtn').addEventListener('click', () => {
    state.isSwitchingRoom = false;
    renderScreens();
  });
  el('tabJoinBtn').addEventListener('click', () => switchRoomTab('join'));
  el('tabCreateBtn').addEventListener('click', () => switchRoomTab('create'));

  const joinCodeInput = el('joinCodeInput');
  joinCodeInput.addEventListener('input', () => {
    const normalized = normalizeRoomCode(joinCodeInput.value);
    if (joinCodeInput.value !== normalized) joinCodeInput.value = normalized;
    el('joinError').hidden = true;
  });

  el('joinPasswordInput').addEventListener('input', () => {
    el('joinError').hidden = true;
  });
  el('createNameInput').addEventListener('input', () => {
    el('createError').hidden = true;
  });

  document.querySelectorAll('.toggle-pw-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = el(btn.dataset.target);
      target.type = target.type === 'password' ? 'text' : 'password';
    });
  });

  el('joinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    unlockAudio();
    const code = normalizeRoomCode(joinCodeInput.value);
    const errBox = el('joinError');
    if (code.length !== ROOM_CODE_LENGTH) {
      errBox.textContent = `Vui lòng nhập đủ ${ROOM_CODE_LENGTH} ký tự mã phòng.`;
      errBox.hidden = false;
      return;
    }

    const btn = el('joinSubmitBtn');
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Đang kiểm tra...';
    errBox.hidden = true;

    try {
      const room = await joinRoomAsync({
        roomCode: code,
        password: el('joinPasswordInput').value,
      });
      el('joinPasswordInput').value = '';
      await enterRoom(room);
    } catch (err) {
      errBox.textContent = err instanceof Error ? err.message : 'Không thể tham gia phòng.';
      errBox.hidden = false;
    } finally {
      btn.disabled = !isFirebaseConfigured;
      btn.innerHTML = orig;
    }
  });

  el('createForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    unlockAudio();
    const name = el('createNameInput').value.trim();
    const errBox = el('createError');
    if (name.length < 2) {
      errBox.textContent = 'Tên phòng cần ít nhất 2 ký tự.';
      errBox.hidden = false;
      return;
    }

    const btn = el('createSubmitBtn');
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Đang tạo phòng...';
    errBox.hidden = true;

    try {
      const room = await createRoomAsync({
        name,
        password: el('createPasswordInput').value,
        createdBy: state.nickname,
      });
      el('createNameInput').value = '';
      el('createPasswordInput').value = '';
      await enterRoom(room);
      showFeedback('success', `Đã tạo phòng! Copy mã ${room.code} gửi cho anh em nhé.`);
    } catch (err) {
      errBox.textContent = err instanceof Error ? err.message : 'Không thể tạo phòng mới.';
      errBox.hidden = false;
    } finally {
      btn.disabled = !isFirebaseConfigured;
      btn.innerHTML = orig;
    }
  });

  el('enterDemoBtn').addEventListener('click', () => {
    unlockAudio();
    state.isDemoMode = true;
    state.isSwitchingRoom = false;
    renderScreens();
  });

  // Home controls
  el('copyCodeBtn').addEventListener('click', async () => {
    const code = state.currentRoom ? state.currentRoom.code : 'DEMO26';
    const ok = await copyToClipboard(code);
    const btn = el('copyCodeBtn');
    const text = el('copyCodeText');
    if (ok) {
      btn.classList.add('copied');
      text.textContent = 'Đã copy!';
      if (state.copyTimer) clearTimeout(state.copyTimer);
      state.copyTimer = setTimeout(() => {
        btn.classList.remove('copied');
        text.textContent = state.currentRoom ? state.currentRoom.code : 'DEMO26';
      }, 2000);
    } else {
      showFeedback('info', `Mã phòng của bạn: ${code}`);
    }
  });

  el('soundToggleBtn').addEventListener('click', () => {
    unlockAudio();
    state.soundEnabled = !state.soundEnabled;
    saveSoundEnabled(state.soundEnabled);
    renderHomeHeader();
    showFeedback(
      'info',
      state.soundEnabled ? 'Đã bật âm thanh chuông báo.' : 'Đã tắt âm thanh chuông báo.'
    );
  });

  const msgInput = el('customMessageInput');
  const msgClear = el('customMessageClear');
  msgInput.addEventListener('input', () => {
    state.customMessage = msgInput.value;
    msgClear.hidden = msgInput.value.length === 0;
    renderPreview();
  });
  msgClear.addEventListener('click', () => {
    state.customMessage = '';
    msgInput.value = '';
    msgClear.hidden = true;
    renderPreview();
    msgInput.focus();
  });

  el('bigPingBtn').addEventListener('click', handlePingClick);
  el('webPushBtn').addEventListener('click', handleEnableWebPush);
  el('discordRefreshBtn').addEventListener('click', () => {
    void refreshDiscordVoice({ force: true });
  });

  el('voiceJoinBtn').addEventListener('click', async () => {
    unlockAudio();
    const roomCode = state.currentRoom ? state.currentRoom.code : '';
    if (!roomCode) {
      showFeedback('warning', 'Hãy vào một phòng thật trước khi bật kênh thoại.');
      return;
    }
    await joinVoiceRoom({
      roomCode,
      nickname: state.nickname,
      deviceId: state.deviceId,
    });
  });

  el('voiceMuteBtn').addEventListener('click', async () => {
    await toggleMute();
  });

  el('voiceLeaveBtn').addEventListener('click', async () => {
    const currentCall = state.activeCall;
    const roomCode = state.currentRoom ? state.currentRoom.code : '';
    await leaveVoiceRoom();
    if (
      roomCode &&
      currentCall &&
      currentCall.callId &&
      currentCall.status !== 'ended' &&
      (currentCall.callerId === state.deviceId || currentCall.acceptedBy === state.deviceId)
    ) {
      void endActiveCallAsync(roomCode, currentCall.callId);
    }
  });

  // Push-to-Talk: bật/tắt chế độ, đổi phím tắt, nhấn giữ bằng bàn phím hoặc cảm ứng
  el('voicePttCheckbox').addEventListener('change', async (e) => {
    state.isBindingPttKey = false;
    await setPushToTalkEnabled(e.target.checked);
  });

  el('voicePttKeyBtn').addEventListener('click', () => {
    state.isBindingPttKey = !state.isBindingPttKey;
    renderVoiceChannel(getVoiceSnapshot());
  });

  el('voiceGateSlider').addEventListener('input', (e) => {
    const db = Number(e.target.value);
    el('voiceGateValue').textContent = `${db} dB`;
    setNoiseGateThresholdDb(db);
  });

  const pttHoldBtn = el('voicePttHoldBtn');
  const stopHold = () => {
    void stopPttTransmit();
  };
  pttHoldBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    void startPttTransmit();
  });
  pttHoldBtn.addEventListener('pointerup', stopHold);
  pttHoldBtn.addEventListener('pointercancel', stopHold);
  pttHoldBtn.addEventListener('pointerleave', stopHold);

  const isTypingTarget = (target) => {
    if (!target || typeof target !== 'object') return false;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable === true;
  };

  window.addEventListener('keydown', (e) => {
    if (state.isBindingPttKey) {
      e.preventDefault();
      state.isBindingPttKey = false;
      if (e.code && e.code !== 'Escape') {
        setPushToTalkKey(e.code);
      } else {
        renderVoiceChannel(getVoiceSnapshot());
      }
      return;
    }

    const voice = getVoiceSnapshot();
    if (!voice.pttEnabled || voice.status !== 'connected') return;
    if (e.repeat || isTypingTarget(e.target)) return;
    if (e.code === voice.pttKeyCode) {
      e.preventDefault();
      void startPttTransmit();
    }
  });

  window.addEventListener('keyup', (e) => {
    const voice = getVoiceSnapshot();
    if (!voice.pttEnabled) return;
    if (e.code === voice.pttKeyCode) {
      void stopPttTransmit();
    }
  });

  window.addEventListener('blur', () => {
    void stopPttTransmit();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      void stopPttTransmit();
    }
  });

  // Tự động rời kênh thoại khi đóng tab hoặc tắt app
  window.addEventListener('beforeunload', () => {
    void leaveVoiceRoom();
  });
  window.addEventListener('pagehide', () => {
    void leaveVoiceRoom();
  });

  el('testAlertBtn').addEventListener('click', () => {
    unlockAudio();
    showIncomingCall({
      id: `test-${Date.now()}`,
      roomCode: state.currentRoom ? state.currentRoom.code : 'DEMO26',
      senderName: 'Đồng đội (Test)',
      gameName: getActivePreset().label,
      message: getEffectiveMessage(),
    });
  });

  el('iosGuideBtn').addEventListener('click', () => {
    el('modalIosGuide').hidden = false;
  });

  el('iosBannerDismiss').addEventListener('click', () => {
    saveIosGuideDismissed();
    el('iosBanner').hidden = true;
  });

  el('installPwaBtn').addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice.catch(() => {});
    state.deferredInstallPrompt = null;
    renderSetupBanners();
  });

  el('liveBannerClose').addEventListener('click', () => {
    el('liveBanner').hidden = true;
  });

  // Edit nickname modal
  const openEditNickname = () => {
    el('editNicknameInput').value = state.nickname;
    el('editNicknameError').textContent = '';
    el('modalNickname').hidden = false;
    setTimeout(() => el('editNicknameInput').focus(), 40);
  };
  el('homeUserPill').addEventListener('click', openEditNickname);
  el('roomUserPill').addEventListener('click', openEditNickname);

  el('editNicknameForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const clean = el('editNicknameInput').value.trim();
    if (clean.length < 2) {
      el('editNicknameError').textContent = 'Biệt danh cần ít nhất 2 ký tự.';
      return;
    }
    state.nickname = clean;
    saveStoredNickname(clean);
    el('modalNickname').hidden = true;
    renderScreens();
    if (isFirebaseConfigured) {
      upsertWebDeviceAsync(
        state.deviceId,
        clean,
        state.currentRoom?.code || null,
        state.webPushToken
      ).catch(() => {});
    }
  });

  // Room menu sheet
  el('roomMenuBtn').addEventListener('click', () => {
    const activeRoom = state.currentRoom || { code: 'DEMO26', name: 'Phòng xem thử' };
    el('modalRoomMenuTitle').textContent = activeRoom.name;
    el('modalRoomMenuSub').textContent = `Mã phòng: ${activeRoom.code}`;
    updateNotifyPermLabel();
    el('modalRoomMenu').hidden = false;
  });

  el('sheetSwitchRoomBtn').addEventListener('click', () => {
    el('modalRoomMenu').hidden = true;
    state.isSwitchingRoom = true;
    renderScreens();
  });

  el('sheetNotifyPermBtn').addEventListener('click', async () => {
    el('modalRoomMenu').hidden = true;
    await handleEnableWebPush();
  });

  el('sheetLeaveRoomBtn').addEventListener('click', () => {
    el('modalRoomMenu').hidden = true;
    void leaveRoom();
  });

  // Generic close modal handlers
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      el(btn.dataset.closeModal).hidden = true;
    });
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });

  // Incoming call buttons
  el('incomingDismissBtn').addEventListener('click', closeIncomingCall);
  el('incomingJoinBtn').addEventListener('click', () => {
    void handleAcceptIncomingCall();
  });

  // Cập nhật cooldown & làm mới Discord widget khi quay lại tab
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      startCooldownTimer();
      renderHistory();
      if (
        !el('screenHome').hidden &&
        Date.now() - state.discordLastFetchMs >= DISCORD_REFRESH_INTERVAL_MS
      ) {
        void refreshDiscordVoice({ force: true });
      }
    }
  });

  // Lắng nghe sự kiện cài PWA trên Android/Chrome/Edge
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    state.deferredInstallPrompt = event;
    renderSetupBanners();
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    renderSetupBanners();
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    registerMessagingServiceWorkerAsync().catch((err) => {
      console.error('[Squad Ping Web] Đăng ký firebase-messaging-sw.js thất bại:', err);
    });
  });
}

async function syncWebPushInBackground() {
  if (!isFirebaseConfigured) return;

  const refreshedToken = await refreshExistingWebPushTokenAsync();
  if (refreshedToken) {
    state.webPushToken = refreshedToken;
    saveStoredWebPushToken(refreshedToken);
    renderWebPushUI();
    saveWebPushTokenAsync(
      state.deviceId,
      refreshedToken,
      state.nickname,
      state.currentRoom?.code || null
    ).catch(() => {});
  }

  subscribeForegroundMessagesAsync((payload) => {
    const data = (payload && payload.data) || {};
    const pingId = data.pingId || '';
    if (pingId && state.handledPingIds.has(pingId)) return;
    if (pingId) state.handledPingIds.add(pingId);

    const callerName = data.nickname || data.senderName || 'Đồng đội';
    showLiveBanner(
      `📞 ${callerName} đang gọi!`,
      `${data.gameName || 'Vào game ngay!'} - ${data.message || 'Vào quẩy ngay anh em!'}`
    );
  }).catch(() => {});
}

function handleNotificationLaunchParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('acceptCall') === '1') {
      state.pendingAcceptCallFromNotification = true;
      const callId = params.get('callId') || '';
      if (callId && isFirebaseConfigured && state.currentRoom) {
        // Sẽ được kiểm tra độ mới <= 60s trong onSnapshot activeCall trước khi auto-join
        state.pendingAcceptCallFromNotification = true;
      }
      window.history.replaceState({}, '', window.location.pathname);
    }
  } catch {
    // Bỏ qua nếu URL không hợp lệ
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      const msg = event && event.data;
      if (!msg || msg.type !== 'ACCEPT_INCOMING_CALL') return;
      if (state.activeCall && isActiveCallFresh(state.activeCall)) {
        void handleAcceptIncomingCall(msg.callId || state.activeCall.callId);
      } else {
        state.pendingAcceptCallFromNotification = true;
      }
    });
  }
}

async function bootstrap() {
  onVoiceStateChange(renderVoiceChannel);
  handleNotificationLaunchParams();
  bindEvents();
  registerServiceWorker();
  startCooldownTimer();
  renderScreens();
  startDiscordPolling();

  state.clockTimer = setInterval(() => {
    if (!el('screenHome').hidden && state.pings.length > 0) {
      renderHistory();
    }
  }, 30_000);

  if (state.nickname && isFirebaseConfigured) {
    upsertWebDeviceAsync(
      state.deviceId,
      state.nickname,
      state.currentRoom?.code || null,
      state.webPushToken
    ).catch(() => {});
    void syncWebPushInBackground();
  }

  if (state.nickname && state.currentRoom) {
    if (isFirebaseConfigured) {
      try {
        const fresh = await getRoomByCodeAsync(state.currentRoom.code);
        if (fresh) {
          state.currentRoom = fresh;
          saveStoredRoom(fresh);
          renderHomeHeader();
          renderPreview();
        } else {
          // Phòng đã bị xóa trên Firestore
          clearStoredRoom();
          state.currentRoom = null;
          renderScreens();
          return;
        }
      } catch {
        // Giữ phòng đã lưu nếu tạm mất mạng
      }
      await startRoomSubscriptions();
    }
  }
}

void bootstrap();
