/**
 * Cấu hình Firebase Web App cho project `squad-ping`.
 *
 * Cách lấy thông tin:
 * 1. Mở Firebase Console -> chọn project `squad-ping`.
 * 2. Vào Cài đặt dự án (Project settings) -> mục "Your apps" -> bấm biểu tượng Web (</>).
 * 3. Đăng ký app (vd: "Squad Ping Web"), sau đó copy các giá trị `firebaseConfig` dán vào bên dưới.
 */

export const firebaseConfig = {
  apiKey: "AIzaSyDuwRnrsV_nDLBVH4G5v53lWzwRHhMO8ME",
  authDomain: "squad-ping.firebaseapp.com",
  projectId: "squad-ping",
  storageBucket: "squad-ping.firebasestorage.app",
  messagingSenderId: "529607680709",
  appId: "1:529607680709:web:4513cf2cce9e668776c6ac",
  measurementId: "G-1QQDBS0BQH"
};

/**
 * Khóa công khai Web Push (VAPID Key / Key pair) cho Firebase Cloud Messaging (FCM).
 *
 * Cách lấy:
 * Firebase Console -> project `squad-ping` -> Cài đặt dự án (Project settings)
 * -> tab "Cloud Messaging" -> mục "Web Push certificates" -> "Generate key pair".
 */
export const VAPID_KEY = 'BAdXtvsGjHnvjpddvcn5wICDNhMRY5Fx91W2TxUemvE-10Wo5XQijajo5D5AsBGd85ZRUCp72XP2jPlOavVzlF8';

function isFilled(value) {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !value.includes('YOUR_') &&
    !value.includes('DAN_')
  );
}

export const isFirebaseConfigured =
  isFilled(firebaseConfig.apiKey) &&
  isFilled(firebaseConfig.authDomain) &&
  isFilled(firebaseConfig.projectId) &&
  isFilled(firebaseConfig.appId);

export const isVapidConfigured = isFilled(VAPID_KEY);
