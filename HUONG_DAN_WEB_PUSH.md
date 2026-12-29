# Hướng dẫn bật Web Push Notification (FCM) cho **Squad Ping Web**

Tính năng này giúp người dùng **iPhone (PWA iOS 16.4+), Android và PC** nhận thông báo cuộc gọi ngay cả khi **đã tắt tab hoặc khóa màn hình**, thông qua **Firebase Cloud Messaging (FCM)**.

---

## Bước 1: Lấy **VAPID Key** trên Firebase Console & dán vào code

1. Mở [Firebase Console](https://console.firebase.google.com/) → chọn project **`squad-ping`**.
2. Bấm biểu tượng bánh răng góc trên trái → **Cài đặt dự án (Project settings)**.
3. Chuyển sang tab **Cloud Messaging**.
4. Cuộn xuống mục **Web configuration → Web Push certificates**:
   - Nếu chưa có khóa, bấm **Generate key pair**.
   - Sao chép chuỗi ở cột **Key pair** (bắt đầu bằng `B...`, dài khoảng 87 ký tự).
5. Mở file [`firebaseConfig.js`](./firebaseConfig.js) ở dòng **27**:

```js
export const VAPID_KEY = 'DAN_VAPID_KEY_CUA_BAN_VAO_DAY';
```

   → Thay `'DAN_VAPID_KEY_CUA_BAN_VAO_DAY'` bằng khóa **Key pair** vừa copy, rồi lưu file.

> **Lưu ý:** File [`firebase-messaging-sw.js`](./firebase-messaging-sw.js) (ngang hàng `index.html`) đã được điền sẵn `firebaseConfig` khớp với `firebaseConfig.js` và dùng cùng `FIREBASE_SDK_VERSION = '13.5.1'`. Nếu sau này bạn đổi project Firebase, hãy nhớ cập nhật cả 2 file này.

---

## Bước 2: Đẩy (push) code lên GitHub Pages & kiểm tra `firebase-messaging-sw.js`

1. Đẩy toàn bộ các file mới/đã sửa lên branch `main` của repo GitHub Pages:

```bash
git add .
git commit -m "Add FCM Web Push notifications"
git push origin main
```

   *(Hoặc tải lên thủ công trên GitHub.com bằng **Add file → Upload files**, nhớ có thêm `firebase-messaging-sw.js`, `js/messaging.js` và cập nhật `firebaseConfig.js`, `index.html`, `styles.css`, `sw.js`, `js/constants.js`, `js/storage.js`, `js/firestore.js`, `js/app.js`.)*

2. Chờ 1–2 phút để GitHub Pages deploy bản mới, sau đó mở link web của bạn bằng Chrome/Edge trên PC (bấm `Ctrl+Shift+R` để tải mới).
3. Nhấn **`F12`** → chọn tab **Application** → mục **Service Workers** (cột trái):
   - Bạn phải thấy dòng **`firebase-messaging-sw.js`** với trạng thái chấm xanh **`activated and is running`**.
   - Nếu vẫn thấy `sw.js` cũ, bấm **Unregister** rồi nhấn `Ctrl+Shift+R` tải lại trang.

---

## Bước 3: Bật thông báo & kiểm tra `webPushToken` trên Firestore

1. Trên **PC / Android Chrome**:
   - Vào phòng trong **Squad Ping Web**, bấm nút **"Bật thông báo nền"** ở ngay dưới phần header.
   - Bấm **Cho phép (Allow)** khi trình duyệt hỏi quyền.
   - Giao diện sẽ chuyển sang trạng thái xanh **`Đã bật thông báo nền ✓`**.
2. Trên **iPhone / iPad (iOS 16.4+)**:
   - Mở link GitHub Pages bằng **Safari** → bấm **Chia sẻ** → **Thêm vào Màn hình chính** → **Thêm**.
   - **Đóng Safari**, mở lại app từ **icon Squad Ping ngoài Màn hình chính** (chế độ Standalone PWA).
   - Bấm **"Bật thông báo nền"** → bấm **Cho phép**.
3. Kiểm tra trên Firestore:
   - Mở Firebase Console → **Firestore Database** → collection **`devices`**.
   - Tìm document của thiết bị web (ID bắt đầu bằng **`web_...`**).
   - Xác nhận có đầy đủ các trường:
     - `platform: "web"`
     - `roomCode: "<MÃ_PHÒNG>"`
     - `nickname: "<BIỆT_DANH>"`
     - `token: ""` (để app Android không gửi nhầm Expo Push sang web)
     - **`webPushToken: "<chuỗi FCM token dài>"`**

---

## Bước 4: Cập nhật **Cloudflare Worker (`squad-ping-push`)** để gửi Web Push (FCM HTTP v1)

Firebase đã ngừng API legacy dùng Server Key, nên Cloudflare Worker cần dùng **FCM HTTP v1 API** với **Service Account JSON**:

### 4.1 Tạo Service Account & lưu vào Worker Secrets
1. Firebase Console → **Project settings** → tab **Service accounts** → bấm **Generate new private key** để tải file JSON.
2. Trong Cloudflare Dashboard → **Workers & Pages** → chọn worker **`squad-ping-push`** → **Settings → Variables and Secrets**:
   - Thêm Secret **`FIREBASE_PROJECT_ID`** = `squad-ping`
   - Thêm Secret **`FIREBASE_CLIENT_EMAIL`** = giá trị `client_email` trong file JSON
   - Thêm Secret **`FIREBASE_PRIVATE_KEY`** = toàn bộ giá trị `private_key` (gồm cả `-----BEGIN PRIVATE KEY-----` và `-----END PRIVATE KEY-----`)

### 4.2 Dán code vào Cloudflare Worker (`squad-ping-push`)
Code dưới đây giữ nguyên route gửi **Expo Push** cho app Android (`POST /`) và thêm route **`POST /web-push`** gửi **FCM HTTP v1** (dùng Web Crypto API gốc, không cần cài thư viện ngoài):

```js
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
};

let cachedAccessToken = null;
let cachedTokenExp = 0;

function base64UrlEncode(input) {
  const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function pemToArrayBuffer(pem) {
  const clean = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function getFcmAccessToken(env) {
  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && nowSec < cachedTokenExp - 60) {
    return cachedAccessToken;
  }

  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: env.FIREBASE_CLIENT_EMAIL,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );

  const signingInput = `${header}.${claim}`;
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(env.FIREBASE_PRIVATE_KEY),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const jwt = `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!tokenRes.ok) {
    throw new Error(`OAuth2 token error ${tokenRes.status}: ${await tokenRes.text()}`);
  }

  const tokenData = await tokenRes.json();
  cachedAccessToken = tokenData.access_token;
  cachedTokenExp = nowSec + (tokenData.expires_in || 3600);
  return cachedAccessToken;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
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

    // Route gửi Web Push (FCM HTTP v1) tới các máy Web/iPhone khác đã tắt tab
    if (url.pathname === '/web-push') {
      try {
        const body = await request.json();
        const tokens = Array.isArray(body.tokens) ? body.tokens.filter(Boolean) : [];
        if (tokens.length === 0) {
          return jsonResponse({ sentCount: 0, failedCount: 0, invalidTokens: [] });
        }

        const accessToken = await getFcmAccessToken(env);
        const fcmUrl = `https://fcm.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/messages:send`;

        // Gửi data-only để firebase-messaging-sw.js tự showNotification (tránh nhân đôi thông báo)
        const dataPayload = {
          roomCode: String(body.roomCode || ''),
          roomName: String(body.roomName || ''),
          nickname: String(body.nickname || body.senderName || 'Đồng đội'),
          senderName: String(body.senderName || body.nickname || 'Đồng đội'),
          gameName: String(body.gameName || 'Vào game ngay!'),
          message: String(body.message || 'Vào quẩy ngay anh em!'),
          title: String(body.title || ''),
          body: String(body.body || ''),
          pingId: String(body.pingId || ''),
          sentAt: String(body.sentAt || Date.now()),
        };

        let sentCount = 0;
        let failedCount = 0;
        const invalidTokens = [];

        await Promise.all(
          tokens.map(async (token) => {
            const res = await fetch(fcmUrl, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                message: {
                  token,
                  data: dataPayload,
                  webpush: {
                    headers: {
                      Urgency: 'high',
                      TTL: '30',
                    },
                  },
                },
              }),
            });

            if (res.ok) {
              sentCount += 1;
            } else {
              failedCount += 1;
              const errText = await res.text().catch(() => '');
              if (errText.includes('UNREGISTERED') || errText.includes('NOT_FOUND')) {
                invalidTokens.push(token);
              }
            }
          })
        );

        return jsonResponse({ sentCount, failedCount, invalidTokens });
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

### 4.3 Kết nối Worker URL vào project Web
Sau khi deploy Worker, mở file [`js/constants.js`](./js/constants.js) dòng **16** và dán URL `/web-push`:

```js
export const WEB_PUSH_API_URL = 'https://squad-ping-push.<ten-ban>.workers.dev/web-push';
```

*(Lưu ý: Khi chưa dán `WEB_PUSH_API_URL`, web vẫn lưu lịch sử `pings`, đổ chuông realtime và gửi Expo Push sang app Android bình thường.)*
