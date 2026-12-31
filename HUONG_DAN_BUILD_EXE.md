# Hướng dẫn đóng gói **Squad Ping Desktop (`.exe`)** cho Windows

Bản desktop dùng **Electron** + **electron-builder**, nạp trực tiếp bản web online tại **`https://kobia-ia.github.io`** nên **không làm ảnh hưởng GitHub Pages** (`node_modules/` và `dist/` đã được thêm vào `.gitignore`).

> **Tự động cập nhật:** Sau khi xuất lại file `.exe` lần này, từ nay mỗi khi bạn sửa giao diện/code web và `git push` lên GitHub Pages, app `.exe` trên máy tính sẽ **tự nhận bản mới mà không cần build lại `.exe`**. Bạn có thể bấm chuột phải icon dưới khay hệ thống → **Tải lại trang** (hoặc nhấn `F5` / `Ctrl+R` khi mở cửa sổ) để xóa cache cũ và tải bản mới ngay lập tức.

> **Yêu cầu trước khi chạy:** Đã cài **Node.js** (kiểm tra bằng `node -v`). Mở **CMD** (Command Prompt) tại thư mục `c:\Users\Administrator\Documents\DUAN\Soft\websouth`.

---

## Bước 1: Cài dependencies

```bat
npm install
```

*(Nếu dùng PowerShell và bị chặn `npm.ps1`, hãy chạy `npm.cmd install` hoặc chuyển sang CMD.)*

---

## Bước 2: Chạy thử bản Desktop trước khi đóng gói

```bat
npm run desktop
```

Khi cửa sổ mở lên, bạn có thể kiểm tra nhanh:
- Đăng nhập biệt danh / vào phòng giống bản web (dùng chung Firestore `squad-ping` và giữ nguyên logic gửi Expo Push qua `EXPO_PUSH_API_URL`).
- Bấm **`X`** → ứng dụng ẩn xuống **khay hệ thống (System Tray)** góc dưới phải Taskbar (không thoát hẳn), vẫn phát chuông & thông báo Windows khi có người gọi.
- **Bấm đúp** icon tray → mở lại cửa sổ.
- **Chuột phải** icon tray → có **Mở Squad Ping**, **Tải lại trang** (xóa cache & tải bản mới từ `https://kobia-ia.github.io`), checkbox **Khởi động cùng Windows** và **Thoát hẳn**.
- Nếu mất mạng lúc mở app → hiển thị màn hình thông báo gọn kèm nút **Thử lại** (không bị màn hình trắng).
- Bấm **Thử chuông báo** để test âm thanh Web Audio & popup.

*(Lưu ý: Tùy chọn **Khởi động cùng Windows** chỉ đăng ký vào Windows Startup khi chạy bản `.exe` đã đóng gói để không đăng ký nhầm `electron.exe` lúc test dev.)*

---

## Bước 3: Xuất file `.exe`

```bat
npm run build:exe
```

*(Hoặc chỉ xuất 1 loại: `npm run build:nsis` cho bộ cài, `npm run build:portable` cho bản chạy ngay.)*

Sau khi build xong, vào thư mục **`dist/`** sẽ thấy 2 file thành phẩm:
- **`dist/SouthSide-K.exe`** — Bộ cài Windows (NSIS), cho phép chọn thư mục cài và tự tạo shortcut **SouthSide** ngoài Desktop + Start Menu.
- **`dist/SouthSide-Portable.exe`** — Bản portable, bấm chạy ngay không cần cài đặt.

---

## Lưu ý cho bản GitHub Pages
- Toàn bộ file web gốc (`index.html`, `styles.css`, `js/`, `firebaseConfig.js`, `manifest.json`, `icons/`, `sw.js`, `firebase-messaging-sw.js`) được giữ nguyên hoàn toàn.
- File `.gitignore` đã loại trừ `node_modules/` và `dist/` nên bạn vẫn `git push` lên GitHub Pages bình thường.
- Icon Windows đã được tạo từ `icon.png` ở thư mục gốc thành file đa kích thước [`icons/icon.ico`](./icons/icon.ico) (16px → 256px).
