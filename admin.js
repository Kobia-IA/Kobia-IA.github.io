(function () {
  "use strict";

  const {
    STORAGE_KEYS,
    SAMPLE_IMAGE_POOL,
    FALLBACK_IMAGE_SVG,
    DEFAULT_PRODUCTS,
    loadProducts,
    loadOrders,
    saveJSON,
    formatVND,
    escapeHTML,
    normalizeText,
    getUniqueCategories,
    getSafeImageUrl,
    attachImageFallbacks,
    formatDateTime,
    showToast,
    createConfirmController,
  } = window.SORA;

  const ADMIN_PASSWORD = "admin123";

  const state = {
    authenticated: false,
    products: [],
    orders: [],
    adminTab: "products", // "products" | "orders"
    adminFilter: {
      search: "",
      category: "ALL",
    },
  };

  let confirmModal = null;

  const el = {
    // Auth Gate
    authGate: document.getElementById("admin-auth-gate"),
    authCard: document.getElementById("auth-card"),
    loginForm: document.getElementById("admin-login-form"),
    passwordInput: document.getElementById("admin-password-input"),
    togglePasswordBtn: document.getElementById("toggle-password-btn"),
    eyeIconShow: document.getElementById("eye-icon-show"),
    eyeIconHide: document.getElementById("eye-icon-hide"),
    authError: document.getElementById("auth-error"),
    logoutBtn: document.getElementById("admin-logout-btn"),

    // Dashboard
    dashboard: document.getElementById("admin-dashboard"),
    resetDemoDataBtn: document.getElementById("reset-demo-data-btn"),
    openAddProductBtn: document.getElementById("open-add-product-btn"),
    kpiProducts: document.getElementById("kpi-products"),
    kpiCategories: document.getElementById("kpi-categories"),
    kpiStock: document.getElementById("kpi-stock"),
    kpiOrders: document.getElementById("kpi-orders"),
    adminTabs: document.querySelectorAll(".admin-tab"),
    ordersTabCount: document.getElementById("orders-tab-count"),
    adminProductsPanel: document.getElementById("admin-products-panel"),
    adminOrdersPanel: document.getElementById("admin-orders-panel"),
    adminSearchInput: document.getElementById("admin-search-input"),
    adminCategoryFilter: document.getElementById("admin-category-filter"),
    adminProductsTbody: document.getElementById("admin-products-tbody"),
    adminEmptyProducts: document.getElementById("admin-empty-products"),
    adminOrdersList: document.getElementById("admin-orders-list"),
    adminEmptyOrders: document.getElementById("admin-empty-orders"),

    // Product Modal
    productModal: document.getElementById("product-modal"),
    productModalTitle: document.getElementById("product-modal-title"),
    closeProductModal: document.getElementById("close-product-modal"),
    cancelProductModal: document.getElementById("cancel-product-modal"),
    productForm: document.getElementById("product-form"),
    prodId: document.getElementById("prod-id"),
    prodName: document.getElementById("prod-name"),
    prodCategorySelect: document.getElementById("prod-category-select"),
    customCategoryGroup: document.getElementById("custom-category-group"),
    prodCustomCategory: document.getElementById("prod-custom-category"),
    prodBadge: document.getElementById("prod-badge"),
    prodPrice: document.getElementById("prod-price"),
    prodPricePreview: document.getElementById("prod-price-preview"),
    prodStock: document.getElementById("prod-stock"),
    prodDescription: document.getElementById("prod-description"),
    prodImageUrl: document.getElementById("prod-image-url"),
    prodImageFile: document.getElementById("prod-image-file"),
    prodImagePreview: document.getElementById("prod-image-preview"),
    useSampleImageBtn: document.getElementById("use-sample-image-btn"),
    prodErrorName: document.getElementById("prod-error-name"),
    prodErrorCategory: document.getElementById("prod-error-category"),
    prodErrorPrice: document.getElementById("prod-error-price"),
    prodErrorStock: document.getElementById("prod-error-stock"),
  };

  function getProductById(id) {
    return state.products.find((p) => p.id === id) || null;
  }

  // ==================== AUTHENTICATION ====================
  function isSessionAuthenticated() {
    try {
      return sessionStorage.getItem(STORAGE_KEYS.ADMIN_SESSION) === "1";
    } catch {
      return false;
    }
  }

  function setSessionAuthenticated(flag) {
    try {
      if (flag) {
        sessionStorage.setItem(STORAGE_KEYS.ADMIN_SESSION, "1");
      } else {
        sessionStorage.removeItem(STORAGE_KEYS.ADMIN_SESSION);
      }
    } catch {
      // Ignore sessionStorage restriction errors
    }
  }

  function unlockAdmin(silent = false) {
    state.authenticated = true;
    setSessionAuthenticated(true);

    el.authGate.classList.add("hidden");
    el.dashboard.classList.remove("hidden");
    el.logoutBtn.classList.remove("hidden");

    state.products = loadProducts();
    state.orders = loadOrders();
    renderAdmin();

    if (!silent) {
      showToast("Đăng nhập quản trị thành công.", "success");
    }
  }

  function lockAdmin() {
    state.authenticated = false;
    setSessionAuthenticated(false);

    closeProductModal();
    el.adminProductsTbody.innerHTML = "";
    el.adminOrdersList.innerHTML = "";
    el.dashboard.classList.add("hidden");
    el.logoutBtn.classList.add("hidden");
    el.authGate.classList.remove("hidden");

    el.passwordInput.value = "";
    el.passwordInput.type = "password";
    el.eyeIconShow.classList.remove("hidden");
    el.eyeIconHide.classList.add("hidden");
    el.authError.textContent = "";
    el.passwordInput.classList.remove("invalid");
    el.passwordInput.focus();
  }

  function handleLoginSubmit(event) {
    event.preventDefault();
    const entered = el.passwordInput.value;

    if (entered === ADMIN_PASSWORD) {
      el.authError.textContent = "";
      el.passwordInput.classList.remove("invalid");
      unlockAdmin(false);
      return;
    }

    el.passwordInput.classList.add("invalid");
    el.authError.textContent = "Mật khẩu không chính xác. Vui lòng thử lại.";
    el.authCard.classList.remove("shake");
    void el.authCard.offsetWidth;
    el.authCard.classList.add("shake");
    el.passwordInput.select();
  }

  function togglePasswordVisibility() {
    const isPassword = el.passwordInput.type === "password";
    el.passwordInput.type = isPassword ? "text" : "password";
    el.eyeIconShow.classList.toggle("hidden", isPassword);
    el.eyeIconHide.classList.toggle("hidden", !isPassword);
    el.togglePasswordBtn.setAttribute(
      "aria-label",
      isPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"
    );
  }

  // ==================== RENDER DASHBOARD ====================
  function renderAdmin() {
    if (!state.authenticated) return;

    const categories = getUniqueCategories(state.products);
    const totalStock = state.products.reduce((sum, p) => sum + (Number(p.stock) || 0), 0);

    el.kpiProducts.textContent = String(state.products.length);
    el.kpiCategories.textContent = String(categories.length);
    el.kpiStock.textContent = String(totalStock);
    el.kpiOrders.textContent = String(state.orders.length);
    el.ordersTabCount.textContent = String(state.orders.length);

    el.adminTabs.forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.adminTab === state.adminTab);
    });
    el.adminProductsPanel.classList.toggle("hidden", state.adminTab !== "products");
    el.adminOrdersPanel.classList.toggle("hidden", state.adminTab !== "orders");

    const currentCat = state.adminFilter.category;
    el.adminCategoryFilter.innerHTML =
      `<option value="ALL">Tất cả danh mục</option>` +
      categories
        .map(
          (cat) =>
            `<option value="${escapeHTML(cat)}" ${
              currentCat === cat ? "selected" : ""
            }>${escapeHTML(cat)}</option>`
        )
        .join("");

    renderAdminProductsTable();
    renderAdminOrdersList();
  }

  function renderAdminProductsTable() {
    const queryNorm = normalizeText(state.adminFilter.search);
    const filtered = state.products.filter((p) => {
      const catOk =
        state.adminFilter.category === "ALL" || p.category === state.adminFilter.category;
      if (!catOk) return false;
      if (!queryNorm) return true;
      return normalizeText(`${p.name} ${p.category} ${p.description}`).includes(queryNorm);
    });

    if (filtered.length === 0) {
      el.adminProductsTbody.innerHTML = "";
      el.adminEmptyProducts.classList.remove("hidden");
      return;
    }

    el.adminEmptyProducts.classList.add("hidden");
    el.adminProductsTbody.innerHTML = filtered
      .map((p) => {
        const stock = Number(p.stock) || 0;
        let statusClass = "in-stock";
        let statusLabel = "Đang bán";
        if (stock <= 0) {
          statusClass = "out-stock";
          statusLabel = "Hết hàng";
        } else if (stock <= 5) {
          statusClass = "low-stock";
          statusLabel = "Sắp hết";
        }

        return `
          <tr>
            <td>
              <div class="admin-prod-cell">
                <img class="admin-prod-thumb" src="${escapeHTML(getSafeImageUrl(p.image))}" alt="${escapeHTML(p.name)}" data-fallback="true" />
                <div>
                  <div class="admin-prod-name">${escapeHTML(p.name)}</div>
                  ${
                    p.badge
                      ? `<span class="admin-prod-badge-mini">${escapeHTML(p.badge)}</span>`
                      : ""
                  }
                </div>
              </div>
            </td>
            <td>${escapeHTML(p.category)}</td>
            <td><strong>${formatVND(p.price)}</strong></td>
            <td>${stock}</td>
            <td><span class="status-badge ${statusClass}">${statusLabel}</span></td>
            <td class="text-right">
              <div class="table-actions">
                <button type="button" class="btn btn-secondary btn-sm" data-edit-prod="${escapeHTML(p.id)}">Sửa</button>
                <button type="button" class="btn btn-danger btn-sm" data-delete-prod="${escapeHTML(p.id)}">Xóa</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");

    attachImageFallbacks(el.adminProductsTbody);
  }

  function renderAdminOrdersList() {
    if (state.orders.length === 0) {
      el.adminOrdersList.innerHTML = "";
      el.adminEmptyOrders.classList.remove("hidden");
      return;
    }

    el.adminEmptyOrders.classList.add("hidden");
    el.adminOrdersList.innerHTML = state.orders
      .map(
        (ord) => `
        <div class="order-card">
          <div class="order-card-head">
            <div>
              <strong>#${escapeHTML(ord.id)}</strong>
              <span style="margin-left: 10px; color: var(--ink-muted); font-size: 13px;">${escapeHTML(
                formatDateTime(ord.createdAt)
              )}</span>
            </div>
            <div>
              <span class="status-badge in-stock" style="margin-right: 8px;">${
                ord.customer.payment === "COD" ? "COD" : "Chuyển khoản"
              }</span>
              <strong>${formatVND(ord.total)}</strong>
            </div>
          </div>
          <div class="order-card-meta">
            <span><strong>Khách:</strong> ${escapeHTML(ord.customer.name)}</span>
            <span><strong>SĐT:</strong> ${escapeHTML(ord.customer.phone)}</span>
            <span><strong>Địa chỉ:</strong> ${escapeHTML(ord.customer.address)}</span>
            ${
              ord.customer.note
                ? `<span><strong>Ghi chú:</strong> ${escapeHTML(ord.customer.note)}</span>`
                : ""
            }
          </div>
          <div class="order-card-items">
            ${ord.items
              .map(
                (item) =>
                  `<span class="order-item-chip">${escapeHTML(item.name)} × ${item.qty}</span>`
              )
              .join("")}
          </div>
        </div>
      `
      )
      .join("");
  }

  // ==================== PRODUCT ADD / EDIT MODAL ====================
  function openProductModal(productId = null) {
    if (!state.authenticated) return;

    clearProductFormErrors();
    el.prodImageFile.value = "";
    const editing = productId ? getProductById(productId) : null;

    const categories = Array.from(
      new Set(["Công nghệ", "Phụ kiện", "Không gian sống", ...getUniqueCategories(state.products)])
    );
    el.prodCategorySelect.innerHTML =
      categories
        .map((cat) => `<option value="${escapeHTML(cat)}">${escapeHTML(cat)}</option>`)
        .join("") + `<option value="__NEW__">+ Danh mục mới...</option>`;

    if (editing) {
      el.productModalTitle.textContent = "Chỉnh sửa sản phẩm";
      el.prodId.value = editing.id;
      el.prodName.value = editing.name;
      el.prodCategorySelect.value = editing.category;
      el.customCategoryGroup.classList.add("hidden");
      el.prodCustomCategory.value = "";
      el.prodBadge.value = editing.badge || "";
      el.prodPrice.value = editing.price;
      el.prodStock.value = editing.stock;
      el.prodDescription.value = editing.description || "";
      el.prodImageUrl.value = editing.image || "";
    } else {
      el.productModalTitle.textContent = "Thêm sản phẩm mới";
      el.prodId.value = "";
      el.productForm.reset();
      el.prodCategorySelect.value = categories[0];
      el.customCategoryGroup.classList.add("hidden");
      el.prodStock.value = 10;
      const sample = SAMPLE_IMAGE_POOL[state.products.length % SAMPLE_IMAGE_POOL.length];
      el.prodImageUrl.value = sample;
    }

    updateProductPricePreview();
    updateProductImagePreview();
    el.productModal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    setTimeout(() => el.prodName.focus(), 40);
  }

  function closeProductModal() {
    el.productModal.classList.add("hidden");
    document.body.style.overflow = "";
  }

  function clearProductFormErrors() {
    [el.prodName, el.prodCustomCategory, el.prodPrice, el.prodStock].forEach((input) =>
      input.classList.remove("invalid")
    );
    el.prodErrorName.textContent = "";
    el.prodErrorCategory.textContent = "";
    el.prodErrorPrice.textContent = "";
    el.prodErrorStock.textContent = "";
  }

  function updateProductPricePreview() {
    const val = Number(el.prodPrice.value) || 0;
    el.prodPricePreview.textContent = formatVND(val);
  }

  function updateProductImagePreview() {
    el.prodImagePreview.src = getSafeImageUrl(el.prodImageUrl.value);
  }

  function handleImageUpload(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    if (file.type === "image/svg+xml") {
      const reader = new FileReader();
      reader.onload = () => {
        el.prodImageUrl.value = String(reader.result || "");
        updateProductImagePreview();
      };
      reader.readAsDataURL(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 600;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        el.prodImageUrl.value = canvas.toDataURL("image/jpeg", 0.82);
        updateProductImagePreview();
      };
      img.onerror = () => {
        showToast("Không thể đọc định dạng ảnh này.", "error");
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  }

  function handleProductFormSubmit(event) {
    event.preventDefault();
    clearProductFormErrors();

    const id = el.prodId.value.trim();
    const name = el.prodName.value.trim();
    const selectedCategory = el.prodCategorySelect.value;
    const category =
      selectedCategory === "__NEW__" ? el.prodCustomCategory.value.trim() : selectedCategory;
    const badge = el.prodBadge.value.trim();
    const priceRaw = el.prodPrice.value.trim();
    const stockRaw = el.prodStock.value.trim();
    const price = Number(priceRaw);
    const stock = Number(stockRaw);
    const description = el.prodDescription.value.trim();
    const image =
      el.prodImageUrl.value.trim() ||
      SAMPLE_IMAGE_POOL[Math.floor(Math.random() * SAMPLE_IMAGE_POOL.length)];

    let valid = true;
    if (name.length < 2) {
      el.prodName.classList.add("invalid");
      el.prodErrorName.textContent = "Vui lòng nhập tên sản phẩm.";
      valid = false;
    }
    if (!category) {
      el.prodCustomCategory.classList.add("invalid");
      el.prodErrorCategory.textContent = "Vui lòng nhập tên danh mục.";
      valid = false;
    }
    if (priceRaw === "" || Number.isNaN(price) || price < 0) {
      el.prodPrice.classList.add("invalid");
      el.prodErrorPrice.textContent = "Giá bán phải là số không âm.";
      valid = false;
    }
    if (stockRaw === "" || Number.isNaN(stock) || stock < 0 || !Number.isInteger(stock)) {
      el.prodStock.classList.add("invalid");
      el.prodErrorStock.textContent = "Tồn kho phải là số nguyên không âm.";
      valid = false;
    }

    if (!valid) return;

    if (id) {
      const idx = state.products.findIndex((p) => p.id === id);
      if (idx !== -1) {
        state.products[idx] = {
          ...state.products[idx],
          name,
          category,
          badge,
          price: Math.round(price),
          stock,
          description,
          image,
        };
        showToast(`Đã cập nhật sản phẩm "${name}".`, "success");
      }
    } else {
      const newProduct = {
        id: "prod-" + Date.now(),
        name,
        category,
        badge,
        price: Math.round(price),
        stock,
        description,
        image,
      };
      state.products.unshift(newProduct);
      showToast(`Đã thêm sản phẩm mới "${name}".`, "success");
    }

    if (!saveJSON(STORAGE_KEYS.PRODUCTS, state.products)) return;

    closeProductModal();
    renderAdmin();
  }

  // ==================== EVENT BINDING ====================
  function bindEvents() {
    el.loginForm.addEventListener("submit", handleLoginSubmit);
    el.togglePasswordBtn.addEventListener("click", togglePasswordVisibility);
    el.logoutBtn.addEventListener("click", () => {
      lockAdmin();
      showToast("Đã đăng xuất khỏi trang quản trị.", "info");
    });

    el.adminTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        state.adminTab = tab.dataset.adminTab;
        renderAdmin();
      });
    });

    el.adminSearchInput.addEventListener("input", () => {
      state.adminFilter.search = el.adminSearchInput.value;
      renderAdminProductsTable();
    });

    el.adminCategoryFilter.addEventListener("change", () => {
      state.adminFilter.category = el.adminCategoryFilter.value;
      renderAdminProductsTable();
    });

    el.openAddProductBtn.addEventListener("click", () => openProductModal(null));

    el.adminProductsTbody.addEventListener("click", (e) => {
      const editBtn = e.target.closest("[data-edit-prod]");
      if (editBtn) {
        openProductModal(editBtn.dataset.editProd);
        return;
      }
      const delBtn = e.target.closest("[data-delete-prod]");
      if (delBtn) {
        const prod = getProductById(delBtn.dataset.deleteProd);
        if (!prod) return;
        confirmModal.open(
          "Xóa sản phẩm",
          `Bạn có chắc chắn muốn xóa "${prod.name}" khỏi cửa hàng?`,
          () => {
            state.products = state.products.filter((p) => p.id !== prod.id);
            saveJSON(STORAGE_KEYS.PRODUCTS, state.products);
            renderAdmin();
            showToast(`Đã xóa sản phẩm "${prod.name}".`, "info");
          },
          "Xóa sản phẩm"
        );
      }
    });

    el.resetDemoDataBtn.addEventListener("click", () => {
      confirmModal.open(
        "Khôi phục dữ liệu mẫu",
        "Thao tác này sẽ đặt lại toàn bộ danh sách sản phẩm về 8 sản phẩm mẫu ban đầu.",
        () => {
          state.products = DEFAULT_PRODUCTS.map((p) => ({ ...p }));
          saveJSON(STORAGE_KEYS.PRODUCTS, state.products);
          renderAdmin();
          showToast("Đã khôi phục dữ liệu sản phẩm mẫu.", "success");
        },
        "Khôi phục"
      );
    });

    // Product Modal
    el.closeProductModal.addEventListener("click", closeProductModal);
    el.cancelProductModal.addEventListener("click", closeProductModal);
    el.productModal.addEventListener("click", (e) => {
      if (e.target === el.productModal) closeProductModal();
    });

    el.prodCategorySelect.addEventListener("change", () => {
      const isNew = el.prodCategorySelect.value === "__NEW__";
      el.customCategoryGroup.classList.toggle("hidden", !isNew);
      if (isNew) el.prodCustomCategory.focus();
    });

    el.prodPrice.addEventListener("input", updateProductPricePreview);
    el.prodImageUrl.addEventListener("input", updateProductImagePreview);
    el.prodImagePreview.addEventListener("error", () => {
      el.prodImagePreview.src = FALLBACK_IMAGE_SVG;
    });
    el.prodImageFile.addEventListener("change", handleImageUpload);
    el.useSampleImageBtn.addEventListener("click", () => {
      const current = el.prodImageUrl.value.trim();
      const idx = SAMPLE_IMAGE_POOL.indexOf(current);
      const next = SAMPLE_IMAGE_POOL[(idx + 1) % SAMPLE_IMAGE_POOL.length];
      el.prodImageUrl.value = next;
      updateProductImagePreview();
    });

    el.productForm.addEventListener("submit", handleProductFormSubmit);

    // Sync updates if orders/products change from storefront tab
    window.addEventListener("storage", (e) => {
      if (!state.authenticated) return;
      if (e.key === STORAGE_KEYS.PRODUCTS || e.key === STORAGE_KEYS.ORDERS) {
        state.products = loadProducts();
        state.orders = loadOrders();
        renderAdmin();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (confirmModal.isOpen()) {
        confirmModal.close();
      } else if (!el.productModal.classList.contains("hidden")) {
        closeProductModal();
      }
    });
  }

  // ==================== INIT ====================
  function init() {
    confirmModal = createConfirmController();
    bindEvents();

    if (isSessionAuthenticated()) {
      unlockAdmin(true);
    } else {
      lockAdmin();
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
