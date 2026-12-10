(function (global) {
  "use strict";

  const STORAGE_KEYS = {
    PRODUCTS: "sora_products_v1",
    CART: "sora_cart_v1",
    ORDERS: "sora_orders_v1",
    ADMIN_SESSION: "sora_admin_auth_v1",
  };

  const FREE_SHIPPING_THRESHOLD = 500000;
  const STANDARD_SHIPPING_FEE = 30000;

  const SAMPLE_IMAGE_POOL = [
    "assets/images/headphones.svg",
    "assets/images/keyboard.svg",
    "assets/images/speaker.svg",
    "assets/images/mouse.svg",
    "assets/images/bottle.svg",
    "assets/images/bag.svg",
    "assets/images/lamp.svg",
    "assets/images/candle.svg",
  ];

  const FALLBACK_IMAGE_SVG =
    "data:image/svg+xml;charset=UTF-8," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="600" height="600">
        <rect width="600" height="600" fill="#EFECE6"/>
        <rect x="210" y="200" width="180" height="180" rx="24" fill="#DFDAD0"/>
        <circle cx="268" cy="264" r="18" fill="#B5AFA4"/>
        <path d="M225 352 L285 292 L328 332 L352 310 L375 352 Z" fill="#A39D92"/>
      </svg>`
    );

  const DEFAULT_PRODUCTS = [
    {
      id: "prod-1",
      name: "Tai nghe Studio ANC Pro",
      category: "Công nghệ",
      price: 2490000,
      stock: 12,
      badge: "Bán chạy",
      description:
        "Tai nghe chụp tai chống ồn chủ động đa tầng, đệm da êm ái, thời lượng pin lên đến 40 giờ liên tục qua USB-C.",
      image: "assets/images/headphones.svg",
    },
    {
      id: "prod-2",
      name: "Bàn phím cơ Minimal 75%",
      category: "Công nghệ",
      price: 1850000,
      stock: 8,
      badge: "Mới",
      description:
        "Khung nhôm CNC nguyên khối, hỗ trợ 3 chế độ kết nối Bluetooth/2.4G/Type-C, keycap PBT phối màu trung tính.",
      image: "assets/images/keyboard.svg",
    },
    {
      id: "prod-3",
      name: "Loa Bluetooth Gốm Nordic",
      category: "Công nghệ",
      price: 1390000,
      stock: 15,
      badge: "",
      description:
        "Âm thanh 360 độ ấm áp với thân loa gốm mờ kết hợp vải dệt âm học và núm xoay hợp kim tinh xảo.",
      image: "assets/images/speaker.svg",
    },
    {
      id: "prod-4",
      name: "Chuột công thái học Silent",
      category: "Công nghệ",
      price: 790000,
      stock: 20,
      badge: "",
      description:
        "Thiết kế ôm tay giảm mỏi cổ tay khi làm việc dài, click siêu êm không tiếng ồn, pin sạc dùng 60 ngày.",
      image: "assets/images/mouse.svg",
    },
    {
      id: "prod-5",
      name: "Bình giữ nhiệt Matte 500ml",
      category: "Phụ kiện",
      price: 420000,
      stock: 30,
      badge: "Phổ biến",
      description:
        "Thép không gỉ 304 hai lớp chân không giữ lạnh 24h và giữ nóng 12h, bề mặt phủ nhám chống trầy xước.",
      image: "assets/images/bottle.svg",
    },
    {
      id: "prod-6",
      name: "Túi đeo chéo Canvas Utility",
      category: "Phụ kiện",
      price: 680000,
      stock: 10,
      badge: "",
      description:
        "Vải canvas dệt dày kháng nước nhẹ, ngăn chống sốc vừa iPad 11 inch cùng nhiều ngăn phụ tiện lợi hằng ngày.",
      image: "assets/images/bag.svg",
    },
    {
      id: "prod-7",
      name: "Đèn bàn LED Halo Cảm Ứng",
      category: "Không gian sống",
      price: 950000,
      stock: 5,
      badge: "Giới hạn",
      description:
        "Đèn bàn không dây thân nhôm đen mờ, điều chỉnh 3 mức độ sáng ấm bảo vệ mắt bằng cảm ứng chạm trên đỉnh.",
      image: "assets/images/lamp.svg",
    },
    {
      id: "prod-8",
      name: "Nến thơm Gỗ Tuyết Tùng & Hổ Phách",
      category: "Không gian sống",
      price: 360000,
      stock: 24,
      badge: "",
      description:
        "Sáp đậu nành tự nhiên 100% bấc cotton trong hũ thủy tinh hổ phách kèm nắp gỗ, hương thơm dịu nhẹ thư giãn.",
      image: "assets/images/candle.svg",
    },
  ];

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    } catch (err) {
      console.warn("Failed to read from localStorage:", key, err);
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      console.error("Failed to save to localStorage:", key, err);
      showToast("Bộ nhớ trình duyệt đã đầy, không thể lưu thay đổi lớn hơn.", "error");
      return false;
    }
  }

  function loadProducts() {
    const stored = loadJSON(STORAGE_KEYS.PRODUCTS, null);
    if (Array.isArray(stored)) {
      return stored;
    }
    const defaults = DEFAULT_PRODUCTS.map((p) => ({ ...p }));
    saveJSON(STORAGE_KEYS.PRODUCTS, defaults);
    return defaults;
  }

  function loadCart() {
    const stored = loadJSON(STORAGE_KEYS.CART, []);
    return Array.isArray(stored) ? stored : [];
  }

  function loadOrders() {
    const stored = loadJSON(STORAGE_KEYS.ORDERS, []);
    return Array.isArray(stored) ? stored : [];
  }

  function formatVND(amount) {
    const safe = Math.max(0, Math.round(Number(amount) || 0));
    return new Intl.NumberFormat("vi-VN").format(safe) + " ₫";
  }

  function escapeHTML(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeText(str) {
    return String(str ?? "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .trim();
  }

  function getUniqueCategories(products) {
    const set = new Set();
    products.forEach((p) => {
      if (p.category && p.category.trim()) {
        set.add(p.category.trim());
      }
    });
    return Array.from(set);
  }

  function getSafeImageUrl(url) {
    const trimmed = String(url ?? "").trim();
    return trimmed || FALLBACK_IMAGE_SVG;
  }

  function attachImageFallbacks(root) {
    const imgs = root.querySelectorAll("img[data-fallback]");
    imgs.forEach((img) => {
      img.addEventListener("error", function onError() {
        img.removeEventListener("error", onError);
        img.src = FALLBACK_IMAGE_SVG;
      });
    });
  }

  function formatDateTime(isoString) {
    try {
      const date = new Date(isoString);
      return date.toLocaleString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });
    } catch {
      return isoString;
    }
  }

  function showToast(message, type = "info") {
    const container = document.getElementById("toast-container");
    if (!container) return;

    while (container.children.length >= 2) {
      container.firstElementChild.remove();
    }

    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(8px)";
      toast.style.transition = "all 0.2s ease";
      setTimeout(() => toast.remove(), 220);
    }, 2200);
  }

  function createConfirmController() {
    const modal = document.getElementById("confirm-modal");
    const titleEl = document.getElementById("confirm-title");
    const messageEl = document.getElementById("confirm-message");
    const cancelBtn = document.getElementById("confirm-cancel-btn");
    const okBtn = document.getElementById("confirm-ok-btn");

    let callback = null;

    function close() {
      callback = null;
      modal.classList.add("hidden");
      document.body.style.overflow = "";
    }

    function open(title, message, onConfirm, okLabel = "Xác nhận") {
      titleEl.textContent = title;
      messageEl.textContent = message;
      okBtn.textContent = okLabel;
      callback = onConfirm;
      modal.classList.remove("hidden");
      document.body.style.overflow = "hidden";
    }

    cancelBtn.addEventListener("click", close);
    modal.addEventListener("click", (e) => {
      if (e.target === modal) close();
    });
    okBtn.addEventListener("click", () => {
      const cb = callback;
      close();
      if (typeof cb === "function") cb();
    });

    return {
      open,
      close,
      isOpen: () => !modal.classList.contains("hidden"),
    };
  }

  global.SORA = {
    STORAGE_KEYS,
    FREE_SHIPPING_THRESHOLD,
    STANDARD_SHIPPING_FEE,
    SAMPLE_IMAGE_POOL,
    FALLBACK_IMAGE_SVG,
    DEFAULT_PRODUCTS,
    loadJSON,
    saveJSON,
    loadProducts,
    loadCart,
    loadOrders,
    formatVND,
    escapeHTML,
    normalizeText,
    getUniqueCategories,
    getSafeImageUrl,
    attachImageFallbacks,
    formatDateTime,
    showToast,
    createConfirmController,
  };
})(window);
