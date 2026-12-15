(() => {
  "use strict";

  const DEFAULT_SETTINGS = {
    hoverEnabled: true,
    apiEnabled: true,
    whitelist: []
  };

  const headerDot = document.getElementById("headerDot");
  const headerStateText = document.getElementById("headerStateText");
  const safetyScoreValue = document.getElementById("safetyScoreValue");
  const statusPill = document.getElementById("statusPill");
  const statusDot = document.getElementById("statusDot");
  const statusLabel = document.getElementById("statusLabel");
  const scoreMeterFill = document.getElementById("scoreMeterFill");
  const currentHostEl = document.getElementById("currentHost");
  const reasonsBox = document.getElementById("reasonsBox");
  const reasonsList = document.getElementById("reasonsList");
  const fileAccessHint = document.getElementById("fileAccessHint");

  const toggleHover = document.getElementById("toggleHover");
  const toggleApi = document.getElementById("toggleApi");
  const trustCurrentBtn = document.getElementById("trustCurrentBtn");
  const whitelistCount = document.getElementById("whitelistCount");
  const whitelistForm = document.getElementById("whitelistForm");
  const whitelistInput = document.getElementById("whitelistInput");
  const whitelistContainer = document.getElementById("whitelistContainer");

  let activeTab = null;
  let currentSettings = { ...DEFAULT_SETTINGS };

  function renderReport(report) {
    if (!report) return;

    const level = report.level || "safe";
    const safety =
      typeof report.safetyScore === "number" ? report.safetyScore : 100 - (report.score || 0);

    safetyScoreValue.textContent = String(safety);
    scoreMeterFill.style.width = `${Math.max(4, safety)}%`;
    scoreMeterFill.className = "score-meter-fill " + (level === "safe" ? "" : level);

    statusPill.className = "status-pill " + (level === "safe" ? "" : level);
    statusDot.className = "dot " + (level === "safe" ? "" : level);
    headerDot.className = "dot " + (level === "safe" ? "" : level);

    if (report.isWhitelisted) {
      statusLabel.textContent = "Đã tin cậy";
      headerStateText.textContent = "Đã tin cậy";
    } else if (level === "danger") {
      statusLabel.textContent = `Nguy hiểm · ${report.score}%`;
      headerStateText.textContent = "Cảnh báo";
    } else if (level === "warning") {
      statusLabel.textContent = `Nghi ngờ · ${report.score}%`;
      headerStateText.textContent = "Thận trọng";
    } else {
      statusLabel.textContent = "An toàn";
      headerStateText.textContent = "Đang bảo vệ";
    }

    currentHostEl.textContent = report.hostname || "Trang cục bộ";

    // Chỉ hiển thị danh sách lý do khi có dấu hiệu rủi ro thực sự
    reasonsList.textContent = "";
    const showReasons = !report.isWhitelisted && report.reasons && report.reasons.length > 0;
    if (showReasons) {
      report.reasons.slice(0, 4).forEach((reason) => {
        const li = document.createElement("li");
        li.textContent = reason;
        reasonsList.appendChild(li);
      });
      reasonsBox.classList.add("visible");
    } else {
      reasonsBox.classList.remove("visible");
    }
  }

  function updateTrustCurrentButton() {
    if (!activeTab || !activeTab.url) {
      trustCurrentBtn.classList.add("hidden");
      return;
    }

    let hostname = "";
    try {
      const u = new URL(activeTab.url);
      if (u.protocol === "http:" || u.protocol === "https:") {
        hostname = RiskEngine.normalizeDomainInput(u.hostname);
      }
    } catch (_) {}

    if (!hostname) {
      trustCurrentBtn.classList.add("hidden");
      return;
    }

    trustCurrentBtn.classList.remove("hidden");
    const isAlreadyTrusted = RiskEngine.isHostWhitelisted(hostname, currentSettings.whitelist);
    trustCurrentBtn.textContent = isAlreadyTrusted ? "✓ Đã tin cậy" : "+ Tin cậy";
    trustCurrentBtn.classList.toggle("trusted", isAlreadyTrusted);
    trustCurrentBtn.dataset.host = hostname;
    trustCurrentBtn.dataset.trusted = isAlreadyTrusted ? "1" : "0";
  }

  function renderWhitelist() {
    whitelistContainer.textContent = "";
    const list = currentSettings.whitelist || [];
    whitelistCount.textContent = String(list.length);

    list.forEach((domain) => {
      const item = document.createElement("div");
      item.className = "wl-item";

      const span = document.createElement("span");
      span.className = "wl-domain";
      span.textContent = domain;

      const btn = document.createElement("button");
      btn.className = "wl-remove";
      btn.type = "button";
      btn.title = "Xóa";
      btn.textContent = "×";
      btn.addEventListener("click", () => removeWhitelistDomain(domain));

      item.append(span, btn);
      whitelistContainer.appendChild(item);
    });

    updateTrustCurrentButton();
  }

  async function saveWhitelist(newList) {
    const unique = [
      ...new Set(newList.map((d) => RiskEngine.normalizeDomainInput(d)).filter(Boolean))
    ];
    currentSettings.whitelist = unique;
    await chrome.storage.local.set({ whitelist: unique });
    renderWhitelist();
    await refreshActiveTabReport(true);
  }

  async function addWhitelistDomain(rawInput) {
    const normalized = RiskEngine.normalizeDomainInput(rawInput);
    if (!normalized) return;
    if (!currentSettings.whitelist.includes(normalized)) {
      await saveWhitelist([...currentSettings.whitelist, normalized]);
    }
  }

  async function removeWhitelistDomain(domain) {
    const next = currentSettings.whitelist.filter((item) => item !== domain);
    await saveWhitelist(next);
  }

  function sendMessageToTab(tabId, message) {
    return new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(response);
      });
    });
  }

  function getTabReportFromBackground(tabId) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "GET_TAB_REPORT", tabId }, (response) => {
        if (chrome.runtime.lastError || !response) {
          resolve(null);
          return;
        }
        resolve(response.report || null);
      });
    });
  }

  async function refreshActiveTabReport(forceRescan = false) {
    if (!activeTab) return;
    const url = activeTab.url || "";

    fileAccessHint.classList.remove("visible");

    const msgType = forceRescan ? "RESCAN_PAGE" : "GET_CURRENT_PAGE_REPORT";
    const fromContent = await sendMessageToTab(activeTab.id, { type: msgType });
    if (fromContent && fromContent.report) {
      renderReport(fromContent.report);
      return;
    }

    const fromBg = await getTabReportFromBackground(activeTab.id);
    if (fromBg) {
      renderReport(fromBg);
      return;
    }

    const fallback = RiskEngine.analyzeUrl(url, {
      context: "page",
      whitelist: currentSettings.whitelist
    });
    renderReport(fallback);

    if (url.startsWith("file://")) {
      fileAccessHint.textContent =
        'Bật "Allow access to file URLs" trong chi tiết extension để quét liên kết trên tệp cục bộ.';
      fileAccessHint.classList.add("visible");
    }
  }

  async function init() {
    const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
    currentSettings = {
      hoverEnabled: stored.hoverEnabled !== false,
      apiEnabled: stored.apiEnabled !== false,
      whitelist: Array.isArray(stored.whitelist) ? stored.whitelist : []
    };

    toggleHover.checked = currentSettings.hoverEnabled;
    toggleApi.checked = currentSettings.apiEnabled;
    renderWhitelist();

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tabs && tabs[0] ? tabs[0] : null;
    updateTrustCurrentButton();
    await refreshActiveTabReport();
  }

  toggleHover.addEventListener("change", async () => {
    currentSettings.hoverEnabled = toggleHover.checked;
    await chrome.storage.local.set({ hoverEnabled: currentSettings.hoverEnabled });
  });

  toggleApi.addEventListener("change", async () => {
    currentSettings.apiEnabled = toggleApi.checked;
    await chrome.storage.local.set({ apiEnabled: currentSettings.apiEnabled });
    if (activeTab) {
      await refreshActiveTabReport(true);
    }
  });

  trustCurrentBtn.addEventListener("click", async () => {
    const host = trustCurrentBtn.dataset.host;
    if (!host) return;
    if (trustCurrentBtn.dataset.trusted === "1") {
      await removeWhitelistDomain(host);
    } else {
      await addWhitelistDomain(host);
    }
  });

  whitelistForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = whitelistInput.value.trim();
    if (!val) return;
    await addWhitelistDomain(val);
    whitelistInput.value = "";
  });

  init();
})();
