# Hướng dẫn cấu hình & Deploy **Squad Ping Web** lên GitHub Pages

Ứng dụng **Squad Ping Web** được viết bằng HTML5, CSS3 và JavaScript thuần (không cần build/Node.js), dùng chung project Firebase Firestore **`squad-ping`** với app Android hiện có.

---

## 1. Lấy & dán `firebaseConfig.js`

1. Mở [Firebase Console](https://console.firebase.google.com/) và chọn project **`squad-ping`**.
2. Vào **Cài đặt dự án (Project settings)** (biểu tượng bánh răng góc trên trái).
3. Kéo xuống mục **Your apps** → bấm biểu tượng **Web (`</>`)**.
4. Đặt tên app (ví dụ: `Squad Ping Web`) → bấm **Register app** (không cần tích Firebase Hosting).
5. Copy đối tượng `firebaseConfig` và mở file [`firebaseConfig.js`](./firebaseConfig.js), thay thế các giá trị `YOUR_...`:

```js
export const firebaseConfig = {
  apiKey: 'AIzaSy...',
  authDomain: 'squad-ping.firebaseapp.com',
  projectId: 'squad-ping',
  storageBucket: 'squad-ping.firebasestorage.app',
  messagingSenderId: '123456789012',
  appId: '1:123456789012:web:abcdef...',
};
```

6. Lưu file lại. (Lưu ý: Nếu dùng app ở chế độ chưa điền config, web vẫn mở được và có nút **"Xem thử giao diện & test chuông báo"**.)

---

## 2. Kiểm tra Firestore Rules (dùng chung app Android)

Trong Firebase Console → **Firestore Database** → **Rules**, đảm bảo các collection `rooms`, `devices`, `pings` cho phép đọc/ghi từ ứng dụng (ví dụ mẫu đang dùng chung giữa Web và Android):

```text
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /rooms/{roomCode} {
      allow read, create: if true;
      allow update, delete: if false;
    }
    match /devices/{deviceId} {
      allow read, write: if true;
    }
    match /pings/{pingId} {
      allow read, create: if true;
      allow update, delete: if false;
    }
  }
}
```

> **Gợi ý:** Nếu project `squad-ping` đã cấu hình rules tương tự cho app Android rồi thì bạn không cần sửa gì thêm.

---

## 3. Đưa lên GitHub Pages (miễn phí, có HTTPS cho PWA)

### Cách A — Dùng Git trên máy tính
```bash
git init
git add .
git commit -m "Deploy Squad Ping Web PWA"
git branch -M main
git remote add origin https://github.com/<ten-tai-khoan>/<ten-repo>.git
git push -u origin main
```

### Cách B — Tải trực tiếp trên GitHub.com
1. Tạo repository mới (chế độ **Public** để dùng GitHub Pages miễn phí).
2. Bấm **Add file → Upload files**, kéo toàn bộ các file/thư mục trong `websouth` lên (đảm bảo `index.html`, `manifest.json`, `sw.js`, `firebaseConfig.js`, `js/`, `icons/` nằm ở thư mục gốc của repo).
3. Bấm **Commit changes**.

### Bật GitHub Pages
1. Vào tab **Settings** của repository → chọn **Pages** ở menu trái.
2. Tại mục **Build and deployment**:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main` / `/ (root)` → bấm **Save**.
3. Đợi khoảng 1–2 phút, GitHub sẽ cung cấp link dạng:
   `https://<ten-tai-khoan>.github.io/<ten-repo>/`

---

## 4. Cài ra màn hình chính trên điện thoại

- **iPhone / iPad:** Mở link GitHub Pages bằng **Safari** → bấm nút **Chia sẻ** → chọn **Thêm vào Màn hình chính** → **Thêm**.
- **Android:** Mở link bằng **Chrome** → bấm banner **"Cài Squad Ping Web ra Màn hình chính"** (hoặc menu `⋮` → **Cài đặt ứng dụng**).

---

## 5. Lưu ý kỹ thuật quan trọng

- **Tương thích 100% với app Android:**
  - `rooms/{roomCode}`: mã 6 ký tự in hoa, mật khẩu băm `sha256("squadping:" + roomCode + ":" + password)` giống hệt app Android.
  - `devices/{deviceId}`: thiết bị web được lưu với `platform: "web"` và `token: ""` để app Android đếm đúng tổng số thành viên trong phòng mà không gửi nhầm Expo Push.
  - `pings`: ghi đồng thời `senderName` (cho app Android đọc) và `nickname`, kèm `roomCode`, `gameName`, `message`, `createdAt`, `createdAtMs`, `platform: "web"`.
- **Chuông báo trên iPhone/Web:** Vì trình duyệt không tự phát âm thanh khi chưa có tương tác, hãy chạm nhẹ vào màn hình một lần mỗi phiên mở web để mở khóa Web Audio. Chuông báo và popup cuộc gọi hoạt động realtime khi đang mở tab/ứng dụng PWA.
- **Gọi từ Web sang Android (background push):** Khi bạn bấm **GỌI ANH EM**, web luôn ghi ngay lên Firestore để mọi máy Web đang mở đổ chuông tức thì, đồng thời thử gửi Expo Push tới các máy Android có token trong phòng. Nếu trình duyệt chặn CORS khi gọi thẳng `exp.host`, bạn có thể triển khai thêm một Cloud Function / Cloudflare Worker trung gian nhỏ để chuyển tiếp yêu cầu tới Expo Push API.
- **Cập nhật phiên bản mới:** Khi bạn chỉnh sửa `firebaseConfig.js` hoặc giao diện và push lên GitHub, Service Worker đã dùng chiến lược *network-first* cho HTML/CSS/JS nên người dùng chỉ cần tải lại trang là nhận bản mới ngay.
