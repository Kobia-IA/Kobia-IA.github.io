# Hướng dẫn bật **Phòng đối thoại nhóm (Voice Channel)** bằng **LiveKit Cloud**

Tính năng này cho phép anh em trong cùng phòng Squad Ping (`roomCode`) vào chung một kênh thoại kiểu Discord ngay trên **GitHub Pages** và **bản Electron `.exe`** (chưa cần cài bundler hay server riêng).

---

## Bước 1: Tạo project miễn phí trên LiveKit Cloud & lấy 3 thông số

1. Truy cập [https://livekit.io/](https://livekit.io/) → đăng ký/đăng nhập tài khoản **LiveKit Cloud** (gói **Build** miễn phí).
2. Tạo một project mới (ví dụ: `squad-ping-voice`).
3. Vào mục **Settings → Keys** (hoặc màn hình tổng quan project) và sao chép 3 thông số:
   - **`LIVEKIT_URL`**: dạng `wss://<ten-project>.livekit.cloud`
   - **`LIVEKIT_API_KEY`**: dạng `APIxxxxxxxx`
   - **`LIVEKIT_API_SECRET`**: chuỗi bí mật dài

---

## Bước 2: Thêm route `/livekit-token` trên Cloudflare Worker (`squad-ping-push`)

### 2.1 Lưu 3 biến môi trường trên Cloudflare
1. Mở [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → chọn worker **`squad-ping-push`**.
2. Vào **Settings → Variables and Secrets** → thêm 3 Secret/Variable:
   - **`LIVEKIT_URL`** = `wss://<ten-project>.livekit.cloud`
   - **`LIVEKIT_API_KEY`** = giá trị API Key vừa lấy
   - **`LIVEKIT_API_SECRET`** = giá trị API Secret vừa lấy

### 2.2 Code JavaScript hoàn chỉnh cho Worker (ký JWT HS256 thuần Web Crypto API)
Không cần cài bất kỳ package npm nào. Code dưới đây xử lý:
- **`POST /livekit-token`** — Cấp `{ token, url }` để client vào đúng phòng LiveKit trùng `roomCode`.
- **Các route khác (`POST /`)** — Giữ nguyên chức năng chuyển tiếp **Expo Push** sang app Android.

> Nếu Worker của bạn đang có thêm route `POST /web-push` (từ `HUONG_DAN_WEB_PUSH.md`), chỉ cần chèn khối `if (url.pathname === '/livekit-token') { ... }` vào ngay trước route mặc định.

```js
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

function base64UrlEncode(input) {
  const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function createLiveKitToken({ apiKey, apiSecret, roomName, identity, name }) {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: apiKey,
      sub: identity,
      name,
      nbf: nowSec - 10,
      exp: nowSec + 6 * 3600, // Token hợp lệ 6 giờ cho việc kết nối vào kênh
      video: {
        room: roomName,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      },
    })
  );

  const signingInput = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(apiSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(signingInput)
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method Not Allowed' }, 405);
    }

    const url = new URL(request.url);

    // Route cấp token LiveKit cho Kênh thoại (Voice Channel)
    if (url.pathname === '/livekit-token') {
      try {
        if (!env.LIVEKIT_URL || !env.LIVEKIT_API_KEY || !env.LIVEKIT_API_SECRET) {
          return jsonResponse(
            {
              error:
                'Worker chưa cấu hình đủ LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET.',
            },
            500
          );
        }

        const body = await request.json().catch(() => ({}));
        const roomCode = String(body.roomCode || '')
          .toUpperCase()
          .replace(/[^A-Z0-9_-]/g, '')
          .slice(0, 32);
        const nickname = String(body.nickname || 'Thành viên').trim().slice(0, 32) || 'Thành viên';
        const rawDeviceId = String(body.deviceId || '')
          .trim()
          .replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 40);

        if (roomCode.length < 2) {
          return jsonResponse({ error: 'roomCode không hợp lệ.' }, 400);
        }

        const identity =
          rawDeviceId || `user_${Math.random().toString(36).slice(2, 10)}`;

        const token = await createLiveKitToken({
          apiKey: env.LIVEKIT_API_KEY.trim(),
          apiSecret: env.LIVEKIT_API_SECRET.trim(),
          roomName: roomCode,
          identity,
          name: nickname,
        });

        return jsonResponse({
          token,
          url: env.LIVEKIT_URL.trim(),
          room: roomCode,
          identity,
        });
      } catch (err) {
        return jsonResponse({ error: String(err?.message || err) }, 500);
      }
    }

    // Route mặc định: chuyển tiếp Expo Push sang app Android (giữ nguyên)
    const rawBody = await request.text();
    const expoRes = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: rawBody,
    });
    const expoText = await expoRes.text();
    return new Response(expoText, {
      status: expoRes.status,
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
    });
  },
};
```

Bấm **Deploy** để xuất bản Worker mới. Endpoint của project hiện đã được cấu hình sẵn trong [`js/constants.js`](./js/constants.js):

```js
export const LIVEKIT_TOKEN_API_URL =
  'https://squad-ping-push.huukhanh030907.workers.dev/livekit-token';
```

---

## Bước 3: Đẩy code lên GitHub Pages & kiểm tra trên 2 tab / thiết bị

Tại thư mục `c:\Users\Administrator\Documents\DUAN\Soft\websouth`:

```bat
git add .
git commit -m "Add LiveKit voice channel"
git push origin main
```

1. Đợi 1–2 phút để GitHub Pages cập nhật.
2. Mở **`https://kobia-ia.github.io`** trên **2 tab trình duyệt** (hoặc 1 tab PC + 1 điện thoại, hoặc **app `.exe`** sau khi bấm chuột phải khay hệ thống → **Tải lại trang**).
3. Cho cả 2 vào **cùng 1 phòng** (`roomCode` giống nhau).
4. Trên cả 2 máy, kéo xuống thẻ **🔊 Kênh thoại** → bấm **"Vào kênh thoại"** → chọn **Cho phép Micro**.
5. Nói thử để kiểm tra:
   - Thẻ người đang nói tự động **sáng viền xanh lá** giống Discord.
   - Bấm **"Tắt Mic / Bật Mic"** đổi icon mic trực tiếp trên máy còn lại.
   - Bấm **"Rời kênh thoại"** hoặc rời phòng Squad Ping / đóng tab sẽ tự ngắt kết nối âm thanh.

> **Lưu ý cho bản Electron `.exe`:** File [`electron/main.js`](./electron/main.js) đã được bổ sung quyền `media` (micro). Bạn chỉ cần build lại `.exe` 1 lần (`npm run build:exe`) nếu bản `.exe` cũ chưa có quyền `media`.
