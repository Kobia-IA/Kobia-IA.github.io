(function () {
  "use strict";

  const {
    STORAGE_KEYS,
    FREE_SHIPPING_THRESHOLD,
    STANDARD_SHIPPING_FEE,
    loadProducts,
    loadCart,
    loadOrders,
    saveJSON,
    formatVND,
    escapeHTML,
    normalizeText,
    getUniqueCategories,
    getSafeImageUrl,
    attachImageFallbacks,
    showToast,
    createConfirmController,
  } = window.SORA;

  // ==================== STATE ====================
  const state = {
    products: [],
    cart: [],
    currentView: "store", // "store" | "checkout"
    storeFilter: {
      search: "",
      category: "ALL",
      sort: "default",
    },
  };

  let confirmModal = null;

  // ==================== DOM CACHE ====================
  const el = {
    brandLogo: document.getElementById("brand-logo"),
    cartCountBadge: document.getElementById("cart-count-badge"),
    openCartBtn: document.getElementById("open-cart-btn"),

    // Views
    storeView: document.getElementById("store-view"),
    checkoutView: document.getElementById("checkout-view"),

    // Storefront
    heroTotalProducts: document.getElementById("hero-total-products"),
    searchInput: document.getElementById("search-input"),
    clearSearchBtn: document.getElementById("clear-search-btn"),
    sortSelect: document.getElementById("sort-select"),
    categoryFilters: document.getElementById("category-filters"),
    resultsCount: document.getElementById("results-count"),
    productGrid: document.getElementById("product-grid"),
    storeEmptyState: document.getElementById("store-empty-state"),
    resetFiltersBtn: document.getElementById("reset-filters-btn"),

    // Cart Drawer
    cartBackdrop: document.getElementById("cart-backdrop"),
    cartDrawer: document.getElementById("cart-drawer"),
    closeCartBtn: document.getElementById("close-cart-btn"),
    drawerItemCount: document.getElementById("drawer-item-count"),
    shippingBanner: document.getElementById("shipping-banner"),
    shippingBannerText: document.getElementById("shipping-banner-text"),
    shippingProgressFill: document.getElementById("shipping-progress-fill"),
    cartItemsContainer: document.getElementById("cart-items-container"),
    cartEmptyState: document.getElementById("cart-empty-state"),
    cartContinueBtn: document.getElementById("cart-continue-btn"),
    cartDrawerFooter: document.getElementById("cart-drawer-footer"),
    cartSubtotal: document.getElementById("cart-subtotal"),
    cartShipping: document.getElementById("cart-shipping"),
    cartTotal: document.getElementById("cart-total"),
    proceedCheckoutBtn: document.getElementById("proceed-checkout-btn"),
    clearCartBtn: document.getElementById("clear-cart-btn"),

    // Checkout
    backToStoreBtn: document.getElementById("back-to-store-btn"),
    checkoutFormWrapper: document.getElementById("checkout-form-wrapper"),
    checkoutForm: document.getElementById("checkout-form"),
    customerName: document.getElementById("customer-name"),
    customerPhone: document.getElementById("customer-phone"),
    customerEmail: document.getElementById("customer-email"),
    customerAddress: document.getElementById("customer-address"),
    customerNote: document.getElementById("customer-note"),
    errorName: document.getElementById("error-name"),
    errorPhone: document.getElementById("error-phone"),
    errorEmail: document.getElementById("error-email"),
    errorAddress: document.getElementById("error-address"),
    editCartFromCheckout: document.getElementById("edit-cart-from-checkout"),
    checkoutItemsList: document.getElementById("checkout-items-list"),
    checkoutSubtotal: document.getElementById("checkout-subtotal"),
    checkoutShipping: document.getElementById("checkout-shipping"),
    checkoutTotal: document.getElementById("checkout-total"),
    orderSuccessWrapper: document.getElementById("order-success-wrapper"),
    successOrderId: document.getElementById("success-order-id"),
    successOrderDetails: document.getElementById("success-order-details"),
    continueAfterOrderBtn: document.getElementById("continue-after-order-btn"),

    // Quick View Modal
    quickviewModal: document.getElementById("quickview-modal"),
    closeQvModal: document.getElementById("close-qv-modal"),
    quickviewContent: document.getElementById("quickview-content"),
  };

  function getProductById(id) {
    return state.products.find((p) => p.id === id) || null;
  }

  // ==================== CART CALCULATIONS & SYNC ====================
  function syncAndSaveCart() {
    const synced = [];
    state.cart.forEach((entry) => {
      const prod = getProductById(entry.productId);
      if (!prod || prod.stock <= 0) return;
      const clampedQty = Math.min(Math.max(1, Number(entry.qty) || 1), prod.stock);
      synced.push({ productId: prod.id, qty: clampedQty });
    });

    state.cart = synced;
    saveJSON(STORAGE_KEYS.CART, state.cart);
  }

  function getCartDetails() {
    const items = [];
    let totalCount = 0;
    let subtotal = 0;

    state.cart.forEach((entry) => {
      const product = getProductById(entry.productId);
      if (!product) return;
      const lineTotal = product.price * entry.qty;
      items.push({ product, qty: entry.qty, lineTotal });
      totalCount += entry.qty;
      subtotal += lineTotal;
    });

    const shipping =
      subtotal === 0 ? 0 : subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : STANDARD_SHIPPING_FEE;
    const total = subtotal + shipping;

    return { items, totalCount, subtotal, shipping, total };
  }

  function addToCart(productId, qtyToAdd = 1, triggerButton = null) {
    const product = getProductById(productId);
    if (!product) return;

    if (product.stock <= 0) {
      showToast("Sản phẩm này hiện đã hết hàng.", "error");
      return;
    }

    const existing = state.cart.find((item) => item.productId === productId);
    const currentQty = existing ? existing.qty : 0;

    if (currentQty + qtyToAdd > product.stock) {
      showToast(`Chỉ còn tối đa ${product.stock} sản phẩm "${product.name}" trong kho.`, "error");
      return;
    }

    if (existing) {
      existing.qty += qtyToAdd;
    } else {
      state.cart.push({ productId, qty: qtyToAdd });
    }

    saveJSON(STORAGE_KEYS.CART, state.cart);
    renderCart();
    bumpCartBadge();
    showToast(`Đã thêm "${product.name}" vào giỏ hàng.`, "success");

    if (triggerButton) {
      if (!triggerButton.dataset.originalHtml) {
        triggerButton.dataset.originalHtml = triggerButton.innerHTML;
      }
      if (triggerButton._addedTimer) {
        clearTimeout(triggerButton._addedTimer);
      }
      triggerButton.classList.add("added");
      triggerButton.innerHTML = "<span>✓ Đã thêm</span>";
      triggerButton._addedTimer = setTimeout(() => {
        triggerButton.classList.remove("added");
        if (triggerButton.dataset.originalHtml) {
          triggerButton.innerHTML = triggerButton.dataset.originalHtml;
        }
        triggerButton._addedTimer = null;
      }, 950);
    }
  }

  function updateCartQty(productId, delta) {
    const item = state.cart.find((c) => c.productId === productId);
    const product = getProductById(productId);
    if (!item || !product) return;

    const nextQty = item.qty + delta;
    if (nextQty <= 0) {
      removeCartItem(productId);
      return;
    }
    if (nextQty > product.stock) {
      showToast(`Đã đạt số lượng tối đa trong kho (${product.stock}).`, "info");
      return;
    }

    item.qty = nextQty;
    saveJSON(STORAGE_KEYS.CART, state.cart);
    renderCart();
    if (state.currentView === "checkout") {
      renderCheckoutSummary();
    }
  }

  function removeCartItem(productId) {
    state.cart = state.cart.filter((c) => c.productId !== productId);
    saveJSON(STORAGE_KEYS.CART, state.cart);
    renderCart();
    if (state.currentView === "checkout") {
      if (state.cart.length === 0) {
        switchView("store");
        showToast("Giỏ hàng trống, đã quay lại cửa hàng.", "info");
      } else {
        renderCheckoutSummary();
      }
    }
  }

  function bumpCartBadge() {
    el.cartCountBadge.classList.remove("bump");
    void el.cartCountBadge.offsetWidth;
    el.cartCountBadge.classList.add("bump");
  }

  // ==================== VIEW NAVIGATION ====================
  function switchView(viewName) {
    state.currentView = viewName;
    el.storeView.classList.toggle("hidden", viewName !== "store");
    el.checkoutView.classList.toggle("hidden", viewName !== "checkout");

    if (viewName === "store") {
      renderStorefront();
    } else if (viewName === "checkout") {
      renderCheckoutView();
    }

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ==================== RENDER: STOREFRONT ====================
  function renderStorefront() {
    const categories = getUniqueCategories(state.products);
    if (state.storeFilter.category !== "ALL" && !categories.includes(state.storeFilter.category)) {
      state.storeFilter.category = "ALL";
    }

    el.heroTotalProducts.textContent = String(state.products.length);
    renderCategoryPills(categories);

    const queryNorm = normalizeText(state.storeFilter.search);
    let filtered = state.products.filter((p) => {
      const matchCategory =
        state.storeFilter.category === "ALL" || p.category === state.storeFilter.category;
      if (!matchCategory) return false;

      if (!queryNorm) return true;
      const haystack = normalizeText(`${p.name} ${p.description} ${p.category}`);
      return haystack.includes(queryNorm);
    });

    if (state.storeFilter.sort === "price-asc") {
      filtered = [...filtered].sort((a, b) => a.price - b.price);
    } else if (state.storeFilter.sort === "price-desc") {
      filtered = [...filtered].sort((a, b) => b.price - a.price);
    } else if (state.storeFilter.sort === "name-asc") {
      filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name, "vi"));
    }

    el.resultsCount.textContent = `Hiển thị ${filtered.length} sản phẩm`;
    el.clearSearchBtn.classList.toggle("hidden", !state.storeFilter.search);

    if (filtered.length === 0) {
      el.productGrid.innerHTML = "";
      el.storeEmptyState.classList.remove("hidden");
      return;
    }

    el.storeEmptyState.classList.add("hidden");
    el.productGrid.innerHTML = filtered
      .map((product) => {
        const isOut = product.stock <= 0;
        const isLow = product.stock > 0 && product.stock <= 5;

        return `
          <article class="product-card" data-id="${escapeHTML(product.id)}">
            <div class="product-media" data-quickview="${escapeHTML(product.id)}">
              <img src="${escapeHTML(getSafeImageUrl(product.image))}" alt="${escapeHTML(product.name)}" data-fallback="true" loading="lazy" />
              ${
                product.badge
                  ? `<span class="product-badge">${escapeHTML(product.badge)}</span>`
                  : ""
              }
              ${
                isOut
                  ? `<span class="product-stock-tag out">Hết hàng</span>`
                  : isLow
                  ? `<span class="product-stock-tag low">Còn ${product.stock}</span>`
                  : ""
              }
            </div>
            <div class="product-info">
              <span class="product-category">${escapeHTML(product.category)}</span>
              <h3 class="product-title" data-quickview="${escapeHTML(product.id)}">${escapeHTML(product.name)}</h3>
              <p class="product-desc">${escapeHTML(product.description || "Sản phẩm thiết kế tối giản, chất lượng cao.")}</p>
              <div class="product-footer">
                <span class="product-price">${formatVND(product.price)}</span>
                <button
                  type="button"
                  class="add-cart-btn"
                  data-add-cart="${escapeHTML(product.id)}"
                  ${isOut ? "disabled" : ""}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <line x1="12" y1="5" x2="12" y2="19"></line>
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                  </svg>
                  <span>${isOut ? "Hết hàng" : "Thêm vào giỏ"}</span>
                </button>
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    attachImageFallbacks(el.productGrid);
  }

  function renderCategoryPills(categories) {
    const allCount = state.products.length;
    const pills = [
      { key: "ALL", label: `Tất cả (${allCount})` },
      ...categories.map((cat) => {
        const count = state.products.filter((p) => p.category === cat).length;
        return { key: cat, label: `${cat} (${count})` };
      }),
    ];

    el.categoryFilters.innerHTML = pills
      .map(
        (pill) => `
        <button
          type="button"
          class="category-pill ${state.storeFilter.category === pill.key ? "active" : ""}"
          data-category="${escapeHTML(pill.key)}"
          role="tab"
          aria-selected="${state.storeFilter.category === pill.key ? "true" : "false"}"
        >
          ${escapeHTML(pill.label)}
        </button>
      `
      )
      .join("");
  }

  // ==================== RENDER: CART DRAWER ====================
  function openCartDrawer() {
    el.cartBackdrop.classList.remove("hidden");
    el.cartDrawer.classList.add("open");
    el.cartDrawer.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
  }

  function closeCartDrawer() {
    el.cartBackdrop.classList.add("hidden");
    el.cartDrawer.classList.remove("open");
    el.cartDrawer.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
  }

  function renderCart() {
    syncAndSaveCart();
    const { items, totalCount, subtotal, shipping, total } = getCartDetails();

    el.cartCountBadge.textContent = String(totalCount);
    el.cartCountBadge.classList.toggle("empty", totalCount === 0);
    el.drawerItemCount.textContent = `${totalCount} sản phẩm`;

    if (subtotal === 0) {
      el.shippingBanner.classList.add("hidden");
    } else {
      el.shippingBanner.classList.remove("hidden");
      const progress = Math.min(100, Math.round((subtotal / FREE_SHIPPING_THRESHOLD) * 100));
      el.shippingProgressFill.style.width = `${progress}%`;

      if (subtotal >= FREE_SHIPPING_THRESHOLD) {
        el.shippingBannerText.innerHTML =
          "🎉 Đơn hàng của bạn đã đủ điều kiện <strong>miễn phí vận chuyển</strong>!";
      } else {
        const remaining = FREE_SHIPPING_THRESHOLD - subtotal;
        el.shippingBannerText.innerHTML = `Mua thêm <strong>${formatVND(
          remaining
        )}</strong> để được miễn phí vận chuyển`;
      }
    }

    if (items.length === 0) {
      el.cartItemsContainer.innerHTML = "";
      el.cartItemsContainer.classList.add("hidden");
      el.cartEmptyState.classList.remove("hidden");
      el.cartDrawerFooter.classList.add("hidden");
      return;
    }

    el.cartItemsContainer.classList.remove("hidden");
    el.cartEmptyState.classList.add("hidden");
    el.cartDrawerFooter.classList.remove("hidden");

    el.cartItemsContainer.innerHTML = items
      .map(({ product, qty, lineTotal }) => {
        const atMax = qty >= product.stock;
        return `
          <div class="cart-item">
            <img class="cart-item-img" src="${escapeHTML(getSafeImageUrl(product.image))}" alt="${escapeHTML(product.name)}" data-fallback="true" />
            <div class="cart-item-body">
              <div class="cart-item-top">
                <div>
                  <h4 class="cart-item-title">${escapeHTML(product.name)}</h4>
                  <div class="cart-item-price">${formatVND(product.price)} / món</div>
                </div>
                <button
                  type="button"
                  class="cart-remove-btn"
                  data-remove-cart="${escapeHTML(product.id)}"
                  aria-label="Xóa ${escapeHTML(product.name)} khỏi giỏ"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="3 6 5 6 21 6"></polyline>
                    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                    <path d="M10 11v6"></path>
                    <path d="M14 11v6"></path>
                  </svg>
                </button>
              </div>
              <div class="cart-item-controls">
                <div class="qty-stepper">
                  <button type="button" class="qty-btn" data-qty-dec="${escapeHTML(product.id)}" aria-label="Giảm số lượng">−</button>
                  <span class="qty-val">${qty}</span>
                  <button type="button" class="qty-btn" data-qty-inc="${escapeHTML(product.id)}" ${
          atMax ? "disabled" : ""
        } aria-label="Tăng số lượng">+</button>
                </div>
                <span class="cart-item-subtotal">${formatVND(lineTotal)}</span>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    attachImageFallbacks(el.cartItemsContainer);

    el.cartSubtotal.textContent = formatVND(subtotal);
    el.cartShipping.textContent = shipping === 0 ? "Miễn phí" : formatVND(shipping);
    el.cartTotal.textContent = formatVND(total);
  }

  // ==================== CHECKOUT ====================
  function renderCheckoutView() {
    el.orderSuccessWrapper.classList.add("hidden");
    el.checkoutFormWrapper.classList.remove("hidden");
    clearCheckoutErrors();
    renderCheckoutSummary();
  }

  function renderCheckoutSummary() {
    const { items, subtotal, shipping, total } = getCartDetails();

    if (items.length === 0) {
      switchView("store");
      return;
    }

    el.checkoutItemsList.innerHTML = items
      .map(
        ({ product, qty, lineTotal }) => `
        <div class="checkout-item-row">
          <img src="${escapeHTML(getSafeImageUrl(product.image))}" alt="${escapeHTML(product.name)}" data-fallback="true" />
          <div class="checkout-item-info">
            <strong>${escapeHTML(product.name)}</strong>
            <span>SL: ${qty} × ${formatVND(product.price)}</span>
          </div>
          <span class="checkout-item-total">${formatVND(lineTotal)}</span>
        </div>
      `
      )
      .join("");

    attachImageFallbacks(el.checkoutItemsList);

    el.checkoutSubtotal.textContent = formatVND(subtotal);
    el.checkoutShipping.textContent = shipping === 0 ? "Miễn phí" : formatVND(shipping);
    el.checkoutTotal.textContent = formatVND(total);
  }

  function clearCheckoutErrors() {
    [el.customerName, el.customerPhone, el.customerEmail, el.customerAddress].forEach((input) =>
      input.classList.remove("invalid")
    );
    el.errorName.textContent = "";
    el.errorPhone.textContent = "";
    el.errorEmail.textContent = "";
    el.errorAddress.textContent = "";
  }

  function handleCheckoutSubmit(event) {
    event.preventDefault();
    clearCheckoutErrors();

    const name = el.customerName.value.trim();
    const phone = el.customerPhone.value.trim();
    const email = el.customerEmail.value.trim();
    const address = el.customerAddress.value.trim();
    const note = el.customerNote.value.trim();
    const paymentRadio = el.checkoutForm.querySelector('input[name="payment"]:checked');
    const payment = paymentRadio ? paymentRadio.value : "COD";

    let valid = true;

    if (name.length < 2) {
      el.customerName.classList.add("invalid");
      el.errorName.textContent = "Vui lòng nhập họ và tên người nhận.";
      valid = false;
    }

    const cleanPhone = phone.replace(/[\s.\-()]/g, "");
    if (!/^(\+84|0)[0-9]{8,10}$/.test(cleanPhone)) {
      el.customerPhone.classList.add("invalid");
      el.errorPhone.textContent = "Số điện thoại không hợp lệ (VD: 0901234567).";
      valid = false;
    }

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      el.customerEmail.classList.add("invalid");
      el.errorEmail.textContent = "Định dạng email không hợp lệ.";
      valid = false;
    }

    if (address.length < 5) {
      el.customerAddress.classList.add("invalid");
      el.errorAddress.textContent = "Vui lòng nhập địa chỉ giao hàng đầy đủ.";
      valid = false;
    }

    const { items, subtotal, shipping, total } = getCartDetails();
    if (items.length === 0) {
      showToast("Giỏ hàng của bạn đang trống.", "error");
      switchView("store");
      return;
    }

    if (!valid) return;

    const orderId = "SORA-" + String(Date.now()).slice(-6);
    const orderRecord = {
      id: orderId,
      createdAt: new Date().toISOString(),
      customer: { name, phone, email, address, note, payment },
      items: items.map(({ product, qty }) => ({
        productId: product.id,
        name: product.name,
        price: product.price,
        qty,
        image: product.image,
      })),
      subtotal,
      shipping,
      total,
    };

    items.forEach(({ product, qty }) => {
      const target = getProductById(product.id);
      if (target) {
        target.stock = Math.max(0, target.stock - qty);
      }
    });
    saveJSON(STORAGE_KEYS.PRODUCTS, state.products);

    const existingOrders = loadOrders();
    existingOrders.unshift(orderRecord);
    saveJSON(STORAGE_KEYS.ORDERS, existingOrders);

    state.cart = [];
    saveJSON(STORAGE_KEYS.CART, state.cart);
    renderCart();
    el.checkoutForm.reset();

    el.checkoutFormWrapper.classList.add("hidden");
    el.orderSuccessWrapper.classList.remove("hidden");
    el.successOrderId.textContent = `#${orderId}`;

    const paymentLabel =
      payment === "COD" ? "Thanh toán khi nhận hàng (COD)" : "Chuyển khoản ngân hàng (VietQR)";

    el.successOrderDetails.innerHTML = `
      <div class="success-detail-box">
        <span>Người nhận</span>
        <strong>${escapeHTML(name)}</strong>
      </div>
      <div class="success-detail-box">
        <span>Số điện thoại</span>
        <strong>${escapeHTML(phone)}</strong>
      </div>
      <div class="success-detail-box full">
        <span>Địa chỉ giao hàng</span>
        <strong>${escapeHTML(address)}</strong>
      </div>
      <div class="success-detail-box">
        <span>Phương thức thanh toán</span>
        <strong>${escapeHTML(paymentLabel)}</strong>
      </div>
      <div class="success-detail-box">
        <span>Tổng thanh toán (${orderRecord.items.reduce((acc, i) => acc + i.qty, 0)} món)</span>
        <strong>${formatVND(total)}</strong>
      </div>
      ${
        note
          ? `<div class="success-detail-box full"><span>Ghi chú</span><strong>${escapeHTML(note)}</strong></div>`
          : ""
      }
    `;

    showToast(`Đặt hàng #${orderId} thành công!`, "success");
  }

  // ==================== QUICK VIEW MODAL ====================
  function openQuickView(productId) {
    const product = getProductById(productId);
    if (!product) return;

    const isOut = product.stock <= 0;
    let qvQty = 1;

    el.quickviewContent.innerHTML = `
      <div class="qv-media">
        <img src="${escapeHTML(getSafeImageUrl(product.image))}" alt="${escapeHTML(product.name)}" data-fallback="true" />
      </div>
      <div class="qv-details">
        <span class="product-category">${escapeHTML(product.category)}</span>
        <h2 id="qv-title">${escapeHTML(product.name)}</h2>
        <div class="qv-price">${formatVND(product.price)}</div>
        <p class="qv-desc">${escapeHTML(
          product.description || "Sản phẩm thiết kế tối giản, chất lượng cao."
        )}</p>
        <div class="qv-meta">
          Tình trạng: <strong>${
            isOut ? "Tạm hết hàng" : `Còn ${product.stock} sản phẩm`
          }</strong>
        </div>
        <div class="qv-actions">
          <div class="qty-stepper">
            <button type="button" class="qty-btn" id="qv-dec" ${isOut ? "disabled" : ""}>−</button>
            <span class="qty-val" id="qv-qty">1</span>
            <button type="button" class="qty-btn" id="qv-inc" ${isOut ? "disabled" : ""}>+</button>
          </div>
          <button type="button" class="btn btn-primary" id="qv-add-btn" ${isOut ? "disabled" : ""}>
            ${isOut ? "Hết hàng" : "Thêm vào giỏ hàng"}
          </button>
        </div>
      </div>
    `;

    attachImageFallbacks(el.quickviewContent);

    const qtyDisplay = document.getElementById("qv-qty");
    const decBtn = document.getElementById("qv-dec");
    const incBtn = document.getElementById("qv-inc");
    const addBtn = document.getElementById("qv-add-btn");

    decBtn.addEventListener("click", () => {
      if (qvQty > 1) {
        qvQty -= 1;
        qtyDisplay.textContent = String(qvQty);
      }
    });

    incBtn.addEventListener("click", () => {
      if (qvQty < product.stock) {
        qvQty += 1;
        qtyDisplay.textContent = String(qvQty);
      }
    });

    addBtn.addEventListener("click", () => {
      addToCart(product.id, qvQty);
      closeQuickView();
    });

    el.quickviewModal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closeQuickView() {
    el.quickviewModal.classList.add("hidden");
    document.body.style.overflow = "";
  }

  // ==================== EVENT BINDING ====================
  function bindEvents() {
    el.brandLogo.addEventListener("click", (e) => {
      e.preventDefault();
      switchView("store");
    });

    el.searchInput.addEventListener("input", () => {
      state.storeFilter.search = el.searchInput.value;
      renderStorefront();
    });

    el.clearSearchBtn.addEventListener("click", () => {
      state.storeFilter.search = "";
      el.searchInput.value = "";
      renderStorefront();
      el.searchInput.focus();
    });

    el.sortSelect.addEventListener("change", () => {
      state.storeFilter.sort = el.sortSelect.value;
      renderStorefront();
    });

    el.categoryFilters.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-category]");
      if (!btn) return;
      state.storeFilter.category = btn.dataset.category;
      renderStorefront();
    });

    el.resetFiltersBtn.addEventListener("click", () => {
      state.storeFilter.search = "";
      state.storeFilter.category = "ALL";
      state.storeFilter.sort = "default";
      el.searchInput.value = "";
      el.sortSelect.value = "default";
      renderStorefront();
    });

    el.productGrid.addEventListener("click", (e) => {
      const addBtn = e.target.closest("[data-add-cart]");
      if (addBtn) {
        addToCart(addBtn.dataset.addCart, 1, addBtn);
        return;
      }
      const qvTrigger = e.target.closest("[data-quickview]");
      if (qvTrigger) {
        openQuickView(qvTrigger.dataset.quickview);
      }
    });

    // Cart Drawer
    el.openCartBtn.addEventListener("click", openCartDrawer);
    el.closeCartBtn.addEventListener("click", closeCartDrawer);
    el.cartBackdrop.addEventListener("click", closeCartDrawer);
    el.cartContinueBtn.addEventListener("click", () => {
      closeCartDrawer();
      switchView("store");
    });

    el.cartItemsContainer.addEventListener("click", (e) => {
      const decBtn = e.target.closest("[data-qty-dec]");
      if (decBtn) {
        updateCartQty(decBtn.dataset.qtyDec, -1);
        return;
      }
      const incBtn = e.target.closest("[data-qty-inc]");
      if (incBtn) {
        updateCartQty(incBtn.dataset.qtyInc, 1);
        return;
      }
      const remBtn = e.target.closest("[data-remove-cart]");
      if (remBtn) {
        removeCartItem(remBtn.dataset.removeCart);
      }
    });

    el.clearCartBtn.addEventListener("click", () => {
      confirmModal.open(
        "Xóa giỏ hàng",
        "Bạn có chắc chắn muốn xóa toàn bộ sản phẩm trong giỏ hàng?",
        () => {
          state.cart = [];
          saveJSON(STORAGE_KEYS.CART, state.cart);
          renderCart();
          showToast("Đã xóa toàn bộ giỏ hàng.", "info");
        },
        "Xóa hết"
      );
    });

    el.proceedCheckoutBtn.addEventListener("click", () => {
      if (state.cart.length === 0) return;
      closeCartDrawer();
      switchView("checkout");
    });

    // Checkout
    el.backToStoreBtn.addEventListener("click", () => switchView("store"));
    el.editCartFromCheckout.addEventListener("click", openCartDrawer);
    el.checkoutForm.addEventListener("submit", handleCheckoutSubmit);
    el.continueAfterOrderBtn.addEventListener("click", () => switchView("store"));

    // Quick View Modal
    el.closeQvModal.addEventListener("click", closeQuickView);
    el.quickviewModal.addEventListener("click", (e) => {
      if (e.target === el.quickviewModal) closeQuickView();
    });

    // Sync updates if Admin changes products in another tab
    window.addEventListener("storage", (e) => {
      if (e.key === STORAGE_KEYS.PRODUCTS) {
        state.products = loadProducts();
        renderCart();
        if (state.currentView === "store") renderStorefront();
        else if (state.currentView === "checkout") renderCheckoutSummary();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (confirmModal.isOpen()) {
        confirmModal.close();
      } else if (!el.quickviewModal.classList.contains("hidden")) {
        closeQuickView();
      } else if (el.cartDrawer.classList.contains("open")) {
        closeCartDrawer();
      }
    });
  }

  // ==================== INIT ====================
  function init() {
    confirmModal = createConfirmController();
    state.products = loadProducts();
    state.cart = loadCart();

    bindEvents();
    renderCart();
    renderStorefront();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
