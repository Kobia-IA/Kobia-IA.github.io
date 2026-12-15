(() => {
  "use strict";

  // Tránh chạy trùng lặp nếu script được nạp lại
  if (window.__shieldGuardLoaded) return;
  window.__shieldGuardLoaded = true;

  const HOVER_DELAY_MS = 300;
  const DEFAULT_SETTINGS = {
    hoverEnabled: true,
    apiEnabled: true,
    whitelist: []
  };

  let settings = { ...DEFAULT_SETTINGS };
  let bannerHost = null;
  let bannerShadow = null;
  let tooltipHost = null;
  let tooltipShadow = null;

  let dismissedBannerForUrl = "";
  let currentPageReport = null;

  let hoverTimer = null;
  let activeAnchor = null;
  let lastMouseX = 0;
  let lastMouseY = 0;
  const localLinkApiCache = new Map();

  // ---------------- Cài đặt & Đồng bộ ----------------

  async function loadSettings() {
    try {
      const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
      settings = {
        hoverEnabled: stored.hoverEnabled !== false,
        apiEnabled: stored.apiEnabled !== false,
        whitelist: Array.isArray(stored.whitelist) ? stored.whitelist : []
      };
    } catch (_) {
      settings = { ...DEFAULT_SETTINGS };
    }
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes.hoverEnabled) {
      settings.hoverEnabled = changes.hoverEnabled.newValue !== false;
      if (!settings.hoverEnabled) {
        cancelHoverAndHide();
      }
    }
    if (changes.apiEnabled) {
      settings.apiEnabled = changes.apiEnabled.newValue !== false;
      localLinkApiCache.clear();
    }
    if (changes.whitelist) {
      settings.whitelist = Array.isArray(changes.whitelist.newValue) ? changes.whitelist.newValue : [];
      dismissedBannerForUrl = "";
      scanCurrentPage();
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") return false;
    if (message.type === "GET_CURRENT_PAGE_REPORT") {
      if (currentPageReport && currentPageReport.url === location.href) {
        sendResponse({ ok: true, report: currentPageReport });
      } else {
        scanCurrentPage().then((report) => sendResponse({ ok: true, report }));
        return true;
      }
    }
    if (message.type === "RESCAN_PAGE") {
      dismissedBannerForUrl = "";
      loadSettings()
        .then(() => scanCurrentPage())
        .then((report) => sendResponse({ ok: true, report }));
      return true;
    }
    return false;
  });

  // ---------------- Thu thập tín hiệu DOM ----------------

  function isElementHidden(el) {
    if (!el) return false;
    try {
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        parseFloat(style.opacity) === 0
      ) {
        return true;
      }
      const rect = el.getBoundingClientRect();
      return rect.width <= 2 || rect.height <= 2;
    } catch (_) {
      return false;
    }
  }

  function collectDomSignals() {
    const pageDomain = RiskEngine.getDomainParts(location.hostname).registrableDomain;
    const isRemoteHttpPage = location.protocol === "http:" || location.protocol === "https:";

    const passwordInputs = Array.from(
      document.querySelectorAll(
        'input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"]'
      )
    );
    const hasPasswordInput = passwordInputs.length > 0;

    let insecureFormAction = false;
    const externalFormDomains = [];

    const forms = Array.from(document.querySelectorAll("form"));
    for (const form of forms) {
      const containsSensitiveInput = Boolean(
        form.querySelector(
          'input[type="password"], input[autocomplete*="password"], input[name*="otp" i], input[name*="pin" i], input[name*="card" i], input[name*="cvv" i], input[name*="pass" i]'
        )
      );
      if (!containsSensitiveInput) continue;

      const rawAction = form.getAttribute("action");
      let resolvedAction;
      try {
        resolvedAction = new URL(rawAction || location.href, location.href);
      } catch (_) {
        continue;
      }

      if (
        resolvedAction.protocol === "http:" &&
        !RiskEngine.isPrivateOrLocalHost(resolvedAction.hostname)
      ) {
        insecureFormAction = true;
      }

      if (resolvedAction.protocol === "http:" || resolvedAction.protocol === "https:") {
        const actionDomain = RiskEngine.getDomainParts(resolvedAction.hostname).registrableDomain;
        const isDifferentDomain = isRemoteHttpPage
          ? actionDomain && actionDomain !== pageDomain
          : !RiskEngine.isPrivateOrLocalHost(resolvedAction.hostname);

        if (isDifferentDomain && !externalFormDomains.includes(actionDomain)) {
          externalFormDomains.push(actionDomain);
        }
      }
    }

    // Kiểm tra meta refresh chuyển hướng sang tên miền khác
    let hasMetaRefreshExternal = false;
    const metaRefreshes = Array.from(document.querySelectorAll('meta[http-equiv="refresh" i]'));
    for (const meta of metaRefreshes) {
      const content = meta.getAttribute("content") || "";
      const urlMatch = content.match(/url\s*=\s*['"]?([^'";]+)['"]?/i);
      if (urlMatch && urlMatch[1]) {
        try {
          const target = new URL(urlMatch[1].trim(), location.href);
          if (target.protocol === "http:" || target.protocol === "https:") {
            const targetDomain = RiskEngine.getDomainParts(target.hostname).registrableDomain;
            if (!isRemoteHttpPage || (targetDomain && targetDomain !== pageDomain)) {
              hasMetaRefreshExternal = true;
              break;
            }
          }
        } catch (_) {}
      }
    }

    // Kiểm tra iframe ẩn tải từ tên miền khác
    const hiddenIframeDomains = [];
    const iframes = Array.from(document.querySelectorAll("iframe[src]"));
    for (const frame of iframes) {
      const src = frame.getAttribute("src");
      if (!src) continue;
      try {
        const target = new URL(src, location.href);
        if (target.protocol !== "http:" && target.protocol !== "https:") continue;
        const targetDomain = RiskEngine.getDomainParts(target.hostname).registrableDomain;
        const isExternal = isRemoteHttpPage
          ? targetDomain && targetDomain !== pageDomain
          : !RiskEngine.isPrivateOrLocalHost(target.hostname);

        if (isExternal && isElementHidden(frame) && !hiddenIframeDomains.includes(targetDomain)) {
          hiddenIframeDomains.push(targetDomain);
        }
      } catch (_) {}
    }

    const h1 = document.querySelector("h1");
    const pageText = [document.title || "", h1 ? h1.textContent || "" : ""]
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 220);

    return {
      hasPasswordInput,
      insecureFormAction,
      externalFormDomains,
      hasMetaRefreshExternal,
      hiddenIframeDomains,
      pageText
    };
  }

  // ---------------- Tiện ích rời trang & Safe Browsing ----------------

  function leavePageSafely() {
    if (window.history.length > 1 && document.referrer) {
      try {
        const refOrigin = new URL(document.referrer).origin;
        if (refOrigin !== location.origin) {
          window.history.back();
          return;
        }
      } catch (_) {}
    }

    try {
      chrome.runtime.sendMessage({ type: "LEAVE_PAGE_SAFELY" }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          window.location.replace("about:blank");
        }
      });
    } catch (_) {
      window.location.replace("about:blank");
    }
  }

  async function addCurrentHostToWhitelist() {
    const host = RiskEngine.normalizeDomainInput(location.hostname);
    if (!host) return;
    const stored = await chrome.storage.local.get({ whitelist: [] });
    const list = Array.isArray(stored.whitelist) ? stored.whitelist : [];
    if (!list.includes(host)) {
      await chrome.storage.local.set({ whitelist: [...list, host] });
    }
    removeWarningBanner();
  }

  function querySafeBrowsing(url) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "CHECK_SAFE_BROWSING", url }, (response) => {
          if (chrome.runtime.lastError || !response || !response.result) {
            resolve({ isThreat: false, threatTypes: [], apiStatus: "error" });
            return;
          }
          resolve(response.result);
        });
      } catch (_) {
        resolve({ isThreat: false, threatTypes: [], apiStatus: "error" });
      }
    });
  }

  function reportPageToBackground(report) {
    try {
      chrome.runtime.sendMessage({ type: "REPORT_PAGE_RESULT", report }, () => {
        void chrome.runtime.lastError;
      });
    } catch (_) {}
  }

  // ---------------- Shadow DOM: Banner cảnh báo trang ----------------

  function removeWarningBanner() {
    if (bannerHost && bannerHost.parentNode) {
      bannerHost.parentNode.removeChild(bannerHost);
    }
    bannerHost = null;
    bannerShadow = null;
  }

  function createShieldSvg(color) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "24");
    svg.setAttribute("height", "24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", color);
    svg.setAttribute("stroke-width", "2.2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");

    const path = document.createElementNS(svgNS, "path");
    path.setAttribute("d", "M12 2L4 5.5v6.1c0 5.1 3.4 9.7 8 10.9 4.6-1.2 8-5.8 8-10.9V5.5L12 2z");
    const line1 = document.createElementNS(svgNS, "line");
    line1.setAttribute("x1", "12");
    line1.setAttribute("y1", "8");
    line1.setAttribute("x2", "12");
    line1.setAttribute("y2", "13");
    const dot = document.createElementNS(svgNS, "circle");
    dot.setAttribute("cx", "12");
    dot.setAttribute("cy", "16.5");
    dot.setAttribute("r", "0.8");
    dot.setAttribute("fill", color);

    svg.append(path, line1, dot);
    return svg;
  }

  function renderWarningBanner(report) {
    // Silent Mode: Tuyệt đối không hiển thị khi trang an toàn hoặc nằm trong Whitelist
    if (!report || report.level === "safe" || report.isWhitelisted) {
      removeWarningBanner();
      return;
    }

    if (dismissedBannerForUrl === location.href) {
      return;
    }

    if (!bannerHost || !bannerShadow) {
      bannerHost = document.createElement("div");
      bannerHost.id = "shieldguard-banner-host";
      bannerShadow = bannerHost.attachShadow({ mode: "closed" });
      (document.documentElement || document.body).appendChild(bannerHost);
    }

    const isDanger = report.level === "danger";
    const accentColor = isDanger ? "#ef4444" : "#eab308";

    bannerShadow.textContent = "";

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial !important;
        display: block !important;
        position: fixed !important;
        top: 0 !important;
        left: 0 !important;
        right: 0 !important;
        z-index: 2147483647 !important;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif !important;
        -webkit-font-smoothing: antialiased !important;
      }
      * {
        box-sizing: border-box;
      }
      .sg-backdrop {
        background: ${isDanger ? "rgba(0, 0, 0, 0.45)" : "transparent"};
        backdrop-filter: ${isDanger ? "blur(4px)" : "none"};
        padding: 12px 16px;
      }
      .sg-banner {
        max-width: 960px;
        margin: 0 auto;
        border-radius: 12px;
        padding: 14px 16px;
        color: #fafafa;
        background: #09090b;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-left: 3px solid ${accentColor};
        box-shadow: 0 20px 48px rgba(0, 0, 0, 0.55);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
      }
      .sg-main {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        flex: 1 1 460px;
      }
      .sg-icon {
        width: 34px;
        height: 34px;
        border-radius: 8px;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        margin-top: 1px;
      }
      .sg-title-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin-bottom: 5px;
      }
      .sg-title {
        font-size: 14px;
        font-weight: 600;
        letter-spacing: -0.015em;
        color: #fafafa;
      }
      .sg-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        font-weight: 600;
        padding: 2px 8px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.05);
        border: 1px solid rgba(255, 255, 255, 0.12);
        color: ${isDanger ? "#fca5a5" : "#fde047"};
      }
      .sg-dot {
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: ${accentColor};
      }
      .sg-reasons {
        margin: 0;
        padding-left: 16px;
        font-size: 12px;
        line-height: 1.5;
        color: #a1a1aa;
      }
      .sg-reasons li + li {
        margin-top: 2px;
      }
      .sg-actions {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .sg-btn-leave {
        appearance: none;
        border: none;
        border-radius: 8px;
        padding: 8px 14px;
        font-size: 12.5px;
        font-weight: 600;
        cursor: pointer;
        background: #fafafa;
        color: #09090b;
        transition: opacity 0.15s ease;
      }
      .sg-btn-leave:hover {
        opacity: 0.88;
      }
      .sg-btn-ghost {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 8px;
        padding: 7px 11px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        background: transparent;
        color: #a1a1aa;
        transition: color 0.15s ease, border-color 0.15s ease;
      }
      .sg-btn-ghost:hover {
        color: #fafafa;
        border-color: rgba(255, 255, 255, 0.28);
      }
      .sg-btn-close {
        appearance: none;
        border: none;
        background: transparent;
        color: #71717a;
        font-size: 18px;
        line-height: 1;
        padding: 4px 6px;
        cursor: pointer;
        transition: color 0.15s ease;
      }
      .sg-btn-close:hover {
        color: #fafafa;
      }
    `;

    const backdrop = document.createElement("div");
    backdrop.className = "sg-backdrop";

    const banner = document.createElement("div");
    banner.className = "sg-banner";

    const main = document.createElement("div");
    main.className = "sg-main";

    const iconBox = document.createElement("div");
    iconBox.className = "sg-icon";
    iconBox.appendChild(createShieldSvg(accentColor));

    const textCol = document.createElement("div");

    const titleRow = document.createElement("div");
    titleRow.className = "sg-title-row";

    const title = document.createElement("span");
    title.className = "sg-title";
    title.textContent = isDanger ? "Trang web có dấu hiệu nguy hiểm" : "Trang web có dấu hiệu đáng ngờ";

    const badge = document.createElement("span");
    badge.className = "sg-badge";
    const dot = document.createElement("span");
    dot.className = "sg-dot";
    const badgeText = document.createElement("span");
    badgeText.textContent = `${report.label} · ${report.score}%`;
    badge.append(dot, badgeText);

    titleRow.append(title, badge);

    const list = document.createElement("ul");
    list.className = "sg-reasons";
    (report.reasons || []).slice(0, 4).forEach((reason) => {
      const li = document.createElement("li");
      li.textContent = reason;
      list.appendChild(li);
    });

    textCol.append(titleRow, list);
    main.append(iconBox, textCol);

    const actions = document.createElement("div");
    actions.className = "sg-actions";

    const leaveBtn = document.createElement("button");
    leaveBtn.className = "sg-btn-leave";
    leaveBtn.type = "button";
    leaveBtn.textContent = "Rời khỏi trang an toàn";
    leaveBtn.addEventListener("click", leavePageSafely);

    const trustBtn = document.createElement("button");
    trustBtn.className = "sg-btn-ghost";
    trustBtn.type = "button";
    trustBtn.textContent = "Tin cậy";
    trustBtn.addEventListener("click", addCurrentHostToWhitelist);

    const dismissBtn = document.createElement("button");
    dismissBtn.className = "sg-btn-close";
    dismissBtn.type = "button";
    dismissBtn.title = "Đóng";
    dismissBtn.textContent = "×";
    dismissBtn.addEventListener("click", () => {
      dismissedBannerForUrl = location.href;
      removeWarningBanner();
    });

    actions.append(leaveBtn);
    if (location.hostname) {
      actions.append(trustBtn);
    }
    actions.append(dismissBtn);

    banner.append(main, actions);
    backdrop.appendChild(banner);
    bannerShadow.append(style, backdrop);
  }

  // ---------------- Quét toàn trang ----------------

  async function scanCurrentPage() {
    const targetUrl = location.href;
    const domSignals = collectDomSignals();
    const localReport = RiskEngine.analyzePage(targetUrl, domSignals, {
      whitelist: settings.whitelist
    });

    currentPageReport = {
      ...localReport,
      apiStatus: "skipped",
      scannedAt: Date.now()
    };

    if (localReport.isWhitelisted) {
      removeWarningBanner();
      reportPageToBackground(currentPageReport);
      return currentPageReport;
    }

    // Nếu Lớp 1 đã thấy rủi ro, cảnh báo ngay lập tức không chờ API
    if (localReport.level !== "safe") {
      renderWarningBanner(currentPageReport);
    } else {
      removeWarningBanner();
    }
    reportPageToBackground(currentPageReport);

    if (settings.apiEnabled && localReport.isScannable) {
      const apiResult = await querySafeBrowsing(targetUrl);
      if (location.href !== targetUrl) return currentPageReport;

      const merged = RiskEngine.mergeWithSafeBrowsing(localReport, apiResult);
      currentPageReport = {
        ...merged,
        scannedAt: Date.now()
      };

      if (currentPageReport.level !== "safe") {
        renderWarningBanner(currentPageReport);
      } else {
        removeWarningBanner();
      }
      reportPageToBackground(currentPageReport);
    }

    return currentPageReport;
  }

  // ---------------- Shadow DOM: Hover Link Scanner Tooltip ----------------

  function ensureTooltipElements() {
    if (!tooltipHost || !tooltipShadow) {
      tooltipHost = document.createElement("div");
      tooltipHost.id = "shieldguard-tooltip-host";
      tooltipShadow = tooltipHost.attachShadow({ mode: "closed" });
      (document.documentElement || document.body).appendChild(tooltipHost);
    }
  }

  function hideTooltip() {
    if (tooltipShadow) {
      tooltipShadow.textContent = "";
    }
  }

  function cancelHoverAndHide() {
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    activeAnchor = null;
    hideTooltip();
  }

  function getLevelTheme(level) {
    if (level === "danger") {
      return {
        accent: "#ef4444",
        pillText: "#fca5a5",
        pillBorder: "rgba(239, 68, 68, 0.35)"
      };
    }
    if (level === "warning") {
      return {
        accent: "#eab308",
        pillText: "#fde047",
        pillBorder: "rgba(234, 179, 8, 0.35)"
      };
    }
    return {
      accent: "#22c55e",
      pillText: "#86efac",
      pillBorder: "rgba(255, 255, 255, 0.12)"
    };
  }

  function renderTooltip(result, cursorX, cursorY) {
    ensureTooltipElements();
    tooltipShadow.textContent = "";

    const theme = getLevelTheme(result.level);
    const isRisky = result.level !== "safe";
    const hasReasons = isRisky && Array.isArray(result.reasons) && result.reasons.length > 0;
    const displayHost = (result.hostname || result.protocol || "Không xác định").replace(/^www\./, "");
    const showRootDomain =
      !result.isShortened &&
      result.registrableDomain &&
      displayHost &&
      result.registrableDomain !== displayHost;

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial !important;
        position: fixed !important;
        top: 0 !important;
        left: 0 !important;
        z-index: 2147483647 !important;
        pointer-events: none !important;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif !important;
        -webkit-font-smoothing: antialiased !important;
      }
      * {
        box-sizing: border-box;
      }
      .sg-tip {
        position: fixed;
        width: ${isRisky ? "268px" : "auto"};
        max-width: min(280px, calc(100vw - 24px));
        background: #09090b;
        color: #fafafa;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 9px;
        padding: ${isRisky ? "9px 11px" : "7px 10px"};
        box-shadow: 0 12px 30px rgba(0, 0, 0, 0.52);
        font-size: 11.5px;
        line-height: 1.4;
      }
      .sg-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .sg-domain {
        font-size: 12px;
        font-weight: 600;
        color: #fafafa;
        letter-spacing: -0.01em;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
      }
      .sg-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid ${theme.pillBorder};
        color: ${theme.pillText};
        white-space: nowrap;
        flex-shrink: 0;
        font-variant-numeric: tabular-nums;
      }
      .sg-dot {
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: ${theme.accent};
      }
      .sg-sub {
        margin-top: 3px;
        font-size: 10.5px;
        color: ${result.isShortened ? "#fde047" : "#71717a"};
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .sg-bar-track {
        width: 100%;
        height: 2px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        overflow: hidden;
        margin-top: 7px;
      }
      .sg-bar-fill {
        height: 100%;
        width: ${Math.max(result.score, 4)}%;
        background: ${theme.accent};
        border-radius: 999px;
      }
      .sg-reasons {
        margin: 7px 0 0;
        padding-left: 14px;
        font-size: 11px;
        color: #a1a1aa;
      }
      .sg-reasons li + li {
        margin-top: 2px;
      }
    `;

    const tip = document.createElement("div");
    tip.className = "sg-tip";

    const top = document.createElement("div");
    top.className = "sg-top";

    const domain = document.createElement("div");
    domain.className = "sg-domain";
    domain.textContent = displayHost;

    const pill = document.createElement("span");
    pill.className = "sg-pill";
    const dot = document.createElement("span");
    dot.className = "sg-dot";
    const pillText = document.createElement("span");
    pillText.textContent = `${result.label} · ${result.score}%`;
    pill.append(dot, pillText);

    top.append(domain, pill);
    tip.appendChild(top);

    if (result.isShortened) {
      const sub = document.createElement("div");
      sub.className = "sg-sub";
      sub.textContent = "Link rút gọn — ẩn tên miền đích";
      tip.appendChild(sub);
    } else if (showRootDomain) {
      const sub = document.createElement("div");
      sub.className = "sg-sub";
      sub.textContent = `Domain gốc: ${result.registrableDomain}`;
      tip.appendChild(sub);
    }

    if (isRisky) {
      const barTrack = document.createElement("div");
      barTrack.className = "sg-bar-track";
      const barFill = document.createElement("div");
      barFill.className = "sg-bar-fill";
      barTrack.appendChild(barFill);
      tip.appendChild(barTrack);
    }

    if (hasReasons) {
      const ul = document.createElement("ul");
      ul.className = "sg-reasons";
      result.reasons.slice(0, 3).forEach((reason) => {
        const li = document.createElement("li");
        li.textContent = reason;
        ul.appendChild(li);
      });
      tip.appendChild(ul);
    }

    tip.style.left = "-9999px";
    tip.style.top = "-9999px";
    tooltipShadow.append(style, tip);

    const rect = tip.getBoundingClientRect();
    const margin = 12;
    const offset = 14;
    let left = cursorX + offset;
    let topPos = cursorY + offset;

    if (left + rect.width > window.innerWidth - margin) {
      left = Math.max(margin, cursorX - rect.width - offset);
    }
    if (topPos + rect.height > window.innerHeight - margin) {
      topPos = Math.max(margin, cursorY - rect.height - offset);
    }
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(topPos)}px`;
  }

  async function evaluateAndShowTooltip(anchor) {
    if (!anchor || activeAnchor !== anchor || !settings.hoverEnabled) return;

    const targetHref = anchor.href || anchor.getAttribute("href") || "";
    const localResult = RiskEngine.analyzeUrl(targetHref, {
      context: "link",
      whitelist: settings.whitelist
    });

    // Bỏ qua liên kết neo nội trang hoặc liên kết không có đích điều hướng
    if (
      !localResult.isScannable &&
      localResult.score === 0 &&
      !localResult.isWhitelisted &&
      !localResult.hostname
    ) {
      return;
    }

    const shouldQueryApi =
      settings.apiEnabled && localResult.isScannable && !localResult.isWhitelisted;

    if (!shouldQueryApi) {
      renderTooltip(localResult, lastMouseX, lastMouseY);
      return;
    }

    const cachedApi = localLinkApiCache.get(localResult.url);
    if (cachedApi) {
      const merged = RiskEngine.mergeWithSafeBrowsing(localResult, cachedApi);
      renderTooltip(merged, lastMouseX, lastMouseY);
      return;
    }

    // Hiển thị tức thì kết quả Lớp 1, chỉ vẽ lại nếu Safe Browsing phát hiện mối đe dọa
    renderTooltip(localResult, lastMouseX, lastMouseY);

    const apiResult = await querySafeBrowsing(localResult.url);
    if (apiResult.apiStatus === "clean" || apiResult.apiStatus === "threat") {
      localLinkApiCache.set(localResult.url, apiResult);
    }

    if (!apiResult.isThreat || activeAnchor !== anchor || !settings.hoverEnabled) return;

    const merged = RiskEngine.mergeWithSafeBrowsing(localResult, apiResult);
    renderTooltip(merged, lastMouseX, lastMouseY);
  }

  function handleMouseOver(event) {
    if (!settings.hoverEnabled) return;
    const target = event.target;
    if (!target || typeof target.closest !== "function") return;

    if (target === bannerHost || target === tooltipHost) return;

    const anchor = target.closest("a[href]");
    if (!anchor) return;

    lastMouseX = event.clientX;
    lastMouseY = event.clientY;

    if (anchor === activeAnchor) return;

    cancelHoverAndHide();
    activeAnchor = anchor;
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      evaluateAndShowTooltip(anchor);
    }, HOVER_DELAY_MS);
  }

  function handleMouseMove(event) {
    if (!activeAnchor) return;
    lastMouseX = event.clientX;
    lastMouseY = event.clientY;
  }

  function handleMouseOut(event) {
    if (!activeAnchor) return;
    const related = event.relatedTarget;
    if (related && activeAnchor.contains(related)) return;
    cancelHoverAndHide();
  }

  // ---------------- Theo dõi DOM thay đổi bất thường ----------------

  let domScanDebounce = null;
  function setupMutationWatcher() {
    if (!document.documentElement) return;
    const observer = new MutationObserver((mutations) => {
      let relevant = false;
      for (const m of mutations) {
        if (m.target === bannerHost || m.target === tooltipHost) continue;
        for (const node of m.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (node === bannerHost || node === tooltipHost) continue;
          const tag = node.tagName;
          if (
            tag === "FORM" ||
            tag === "INPUT" ||
            tag === "IFRAME" ||
            tag === "META" ||
            (node.querySelector &&
              node.querySelector('input[type="password"], form, iframe, meta[http-equiv="refresh" i]'))
          ) {
            relevant = true;
            break;
          }
        }
        if (relevant) break;
      }

      if (relevant) {
        clearTimeout(domScanDebounce);
        domScanDebounce = setTimeout(() => {
          scanCurrentPage();
        }, 350);
      }
    });

    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  // ---------------- Khởi chạy ----------------

  async function init() {
    await loadSettings();

    document.addEventListener("mouseover", handleMouseOver, true);
    document.addEventListener("mousemove", handleMouseMove, { passive: true, capture: true });
    document.addEventListener("mouseout", handleMouseOut, true);
    window.addEventListener("scroll", cancelHoverAndHide, { passive: true });
    window.addEventListener("blur", cancelHoverAndHide);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") cancelHoverAndHide();
    });

    setupMutationWatcher();
    await scanCurrentPage();
  }

  init();
})();
