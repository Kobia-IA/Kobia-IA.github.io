import { DISCORD_GUILD_ID, DISCORD_WIDGET_URL } from './constants.js';

export function buildDiscordWebUrl(channelId) {
  return `https://discord.com/channels/${DISCORD_GUILD_ID}/${encodeURIComponent(String(channelId || ''))}`;
}

export function buildDiscordDeepLink(channelId) {
  return `discord://-/channels/${DISCORD_GUILD_ID}/${encodeURIComponent(String(channelId || ''))}`;
}

/**
 * Tải danh sách kênh thoại và thành viên đang ngồi trong từng kênh từ Discord Server Widget API.
 * Không throw lỗi để giao diện luôn xử lý gọn gàng khi mất mạng hoặc API bị tắt.
 */
export async function fetchDiscordVoiceChannelsAsync() {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 8000) : null;

  try {
    const response = await fetch(DISCORD_WIDGET_URL, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
      },
      signal: controller ? controller.signal : undefined,
    });

    if (!response.ok) {
      return {
        ok: false,
        channels: [],
        error:
          response.status === 403
            ? 'Server Widget đang tắt trên Discord.'
            : `Không tải được dữ liệu Discord (HTTP ${response.status}).`,
      };
    }

    const data = await response.json();
    const rawChannels = Array.isArray(data.channels) ? data.channels : [];
    const rawMembers = Array.isArray(data.members) ? data.members : [];

    // Gom thành viên theo channel_id để tra cứu nhanh
    const membersByChannel = new Map();
    rawMembers.forEach((member) => {
      if (!member || !member.channel_id) return;
      const cid = String(member.channel_id);
      if (!membersByChannel.has(cid)) {
        membersByChannel.set(cid, []);
      }
      membersByChannel.get(cid).push({
        id: String(member.id || ''),
        username: String(member.username || 'Thành viên').trim() || 'Thành viên',
        avatarUrl: typeof member.avatar_url === 'string' ? member.avatar_url.trim() : '',
        status: typeof member.status === 'string' ? member.status : '',
      });
    });

    const channels = rawChannels
      .filter((ch) => ch && ch.id)
      .slice()
      .sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0))
      .map((ch) => {
        const id = String(ch.id);
        const members = membersByChannel.get(id) || [];
        return {
          id,
          name: String(ch.name || 'Kênh thoại').trim() || 'Kênh thoại',
          members,
          webUrl: buildDiscordWebUrl(id),
          deepLinkUrl: buildDiscordDeepLink(id),
        };
      });

    return {
      ok: true,
      serverName: typeof data.name === 'string' ? data.name : 'South Side',
      channels,
      totalInVoice: channels.reduce((sum, ch) => sum + ch.members.length, 0),
      updatedAtMs: Date.now(),
      error: null,
    };
  } catch (err) {
    const isAbort = Boolean(err && err.name === 'AbortError');
    return {
      ok: false,
      channels: [],
      error: isAbort
        ? 'Hết thời gian chờ kết nối Discord.'
        : 'Không kết nối được tới Discord Widget API.',
    };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}
