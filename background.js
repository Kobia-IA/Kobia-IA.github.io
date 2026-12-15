importScripts("config.js", "riskEngine.js");

const SAFE_BROWSING_ENDPOINT = "https://safebrowsing.googleapis.com/v4/threatMatches:find";
const DEFAULT_SETTINGS = {
  hoverEnabled: true,
  apiEnabled: true,
  whitelist: []
};
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000; // 10 phút
const API_TIMEOUT_MS = 4500;

const memoryUrlCache = new Map();
const inFlightChecks = new Map();
const tabScanReports = new Map();

function getConfiguredApiKey() {
  if (typeof SAFE_BROWSING_API_KEY === "string") {
    return SAFE_BROWSING_API_KEY.trim();
  }
  return "";
}

async function getSettings() {
  try {
    const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
    return {
      hoverEnabled: stored.hoverEnabled !== false,
      apiEnabled: stored.apiEnabled !== false,
      whitelist: Array.isArray(stored.whitelist) ? stored.whitelist : []
    };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}

async function getCachedUrlResult(url) {
  const now = Date.now();
  const memEntry = memoryUrlCache.get(url);
  if (memEntry) {
    if (memEntry.expiresAt > now) {
      return memEntry.result;
    }
    memoryUrlCache.delete(url);
  }

  if (chrome.storage && chrome.storage.session) {
    try {
      const key = "sb_url_" + url;
      const data = await chrome.storage.session.get(key);
      const entry = data[key];
      if (entry && entry.expiresAt > now) {
        memoryUrlCache.set(url, entry);
        return entry.result;
      }
      if (entry) {
        await chrome.storage.session.remove(key);
      }
    } catch (_) {
      // Bỏ qua nếu storage.session không khả dụng
    }
  }
  return null;
}

async function setCachedUrlResult(url, result, ttlMs) {
  const entry = {
    result,
    expiresAt: Date.now() + ttlMs
  };
  memoryUrlCache.set(url, entry);

  // Giới hạn kích thước bộ nhớ đệm trong RAM
  if (memoryUrlCache.size > 500) {
    const oldestKey = memoryUrlCache.keys().next().value;
    if (oldestKey) memoryUrlCache.delete(oldestKey);
  }

  if (chrome.storage && chrome.storage.session) {
    try {
      await chrome.storage.session.set({ ["sb_url_" + url]: entry });
    } catch (_) {
      // Tránh lỗi vượt hạn mức session storage
    }
  }
}

function parseCacheDurationMs(cacheDurationStr) {
  if (!cacheDurationStr || typeof cacheDurationStr !== "string") {
    return DEFAULT_CACHE_TTL_MS;
  }
  const match = cacheDurationStr.match(/^(\d+(?:\.\d+)?)s$/);
  if (!match) return DEFAULT_CACHE_TTL_MS;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(Math.max(seconds * 1000, 30000), 3600000)
    : DEFAULT_CACHE_TTL_MS;
}

async function checkSafeBrowsingApi(rawUrl) {
  if (!rawUrl || !RiskEngine.isPublicHttpUrl(rawUrl)) {
    return { isThreat: false, threatTypes: [], apiStatus: "skipped" };
  }

  const settings = await getSettings();
  if (!settings.apiEnabled) {
    return { isThreat: false, threatTypes: [], apiStatus: "disabled" };
  }

  const apiKey = getConfiguredApiKey();
  if (!apiKey) {
    return { isThreat: false, threatTypes: [], apiStatus: "no_key" };
  }

  const cached = await getCachedUrlResult(rawUrl);
  if (cached) {
    return { ...cached, cached: true };
  }

  if (inFlightChecks.has(rawUrl)) {
    return inFlightChecks.get(rawUrl);
  }

  const requestPromise = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);

    try {
      const response = await fetch(
        `${SAFE_BROWSING_ENDPOINT}?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            client: {
              clientId: "shieldguard-extension",
              clientVersion: "1.0.0"
            },
            threatInfo: {
              threatTypes: [
                "MALWARE",
                "SOCIAL_ENGINEERING",
                "UNWANTED_SOFTWARE",
                "POTENTIALLY_HARMFUL_APPLICATION"
              ],
              platformTypes: ["ANY_PLATFORM"],
              threatEntryTypes: ["URL"],
              threatEntries: [{ url: rawUrl }]
            }
          })
        }
      );

      if (!response.ok) {
        console.warn(`[ShieldGuard] Safe Browsing API trả về mã ${response.status}`);
        return { isThreat: false, threatTypes: [], apiStatus: "error" };
      }

      const data = await response.json();
      const matches = Array.isArray(data && data.matches) ? data.matches : [];

      if (matches.length > 0) {
        const threatTypes = [...new Set(matches.map((m) => m.threatType).filter(Boolean))];
        const ttl = parseCacheDurationMs(matches[0].cacheDuration);
        const result = { isThreat: true, threatTypes, apiStatus: "threat" };
        await setCachedUrlResult(rawUrl, result, ttl);
        return result;
      }

      const cleanResult = { isThreat: false, threatTypes: [], apiStatus: "clean" };
      await setCachedUrlResult(rawUrl, cleanResult, DEFAULT_CACHE_TTL_MS);
      return cleanResult;
    } catch (err) {
      console.warn("[ShieldGuard] Không thể kết nối Safe Browsing API, dùng Lớp 1:", err && err.message);
      return { isThreat: false, threatTypes: [], apiStatus: "error" };
    } finally {
      clearTimeout(timer);
      inFlightChecks.delete(rawUrl);
    }
  })();

  inFlightChecks.set(rawUrl, requestPromise);
  return requestPromise;
}

async function updateTabBadge(tabId, report) {
  if (typeof tabId !== "number" || tabId < 0 || !report) return;
  try {
    if (report.isWhitelisted || report.level === "safe") {
      // Silent Mode: giữ biểu tượng gọn sạch, không làm phiền trên trang an toàn
      await chrome.action.setBadgeText({ tabId, text: "" });
    } else if (report.level === "warning") {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#d97706" });
      await chrome.action.setBadgeText({ tabId, text: "!" });
    } else {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#dc2626" });
      await chrome.action.setBadgeText({ tabId, text: "!" });
    }
  } catch (_) {
    // Bỏ qua nếu tab đã đóng
  }
}

async function saveTabReport(tabId, report) {
  if (typeof tabId !== "number" || tabId < 0 || !report) return;
  tabScanReports.set(tabId, report);
  if (chrome.storage && chrome.storage.session) {
    try {
      await chrome.storage.session.set({ ["tab_report_" + tabId]: report });
    } catch (_) {}
  }
  await updateTabBadge(tabId, report);
}

async function getTabReport(tabId) {
  if (typeof tabId !== "number" || tabId < 0) return null;
  if (tabScanReports.has(tabId)) {
    return tabScanReports.get(tabId);
  }
  if (chrome.storage && chrome.storage.session) {
    try {
      const key = "tab_report_" + tabId;
      const data = await chrome.storage.session.get(key);
      if (data[key]) {
        tabScanReports.set(tabId, data[key]);
        return data[key];
      }
    } catch (_) {}
  }
  return null;
}

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(null);
  const patch = {};
  if (typeof current.hoverEnabled !== "boolean") patch.hoverEnabled = true;
  if (typeof current.apiEnabled !== "boolean") patch.apiEnabled = true;
  if (!Array.isArray(current.whitelist)) patch.whitelist = [];
  if (Object.keys(patch).length > 0) {
    await chrome.storage.local.set(patch);
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  tabScanReports.delete(tabId);
  if (chrome.storage && chrome.storage.session) {
    try {
      await chrome.storage.session.remove("tab_report_" + tabId);
    } catch (_) {}
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;

  if (message.type === "CHECK_SAFE_BROWSING") {
    checkSafeBrowsingApi(message.url)
      .then((result) => sendResponse({ ok: true, result }))
      .catch(() =>
        sendResponse({ ok: false, result: { isThreat: false, threatTypes: [], apiStatus: "error" } })
      );
    return true;
  }

  if (message.type === "REPORT_PAGE_RESULT") {
    const tabId = sender && sender.tab ? sender.tab.id : message.tabId;
    saveTabReport(tabId, message.report)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "GET_TAB_REPORT") {
    getTabReport(message.tabId)
      .then((report) => sendResponse({ ok: true, report, hasApiKey: Boolean(getConfiguredApiKey()) }))
      .catch(() => sendResponse({ ok: false, report: null, hasApiKey: Boolean(getConfiguredApiKey()) }));
    return true;
  }

  if (message.type === "GET_API_STATUS") {
    sendResponse({ hasApiKey: Boolean(getConfiguredApiKey()) });
    return false;
  }

  if (message.type === "LEAVE_PAGE_SAFELY") {
    const tabId = sender && sender.tab ? sender.tab.id : null;
    if (typeof tabId === "number") {
      const safeTarget = navigator.userAgent.includes("Edg/") ? "edge://newtab" : "chrome://newtab";
      chrome.tabs
        .update(tabId, { url: safeTarget })
        .catch(() => chrome.tabs.update(tabId, { url: "about:blank" }))
        .finally(() => sendResponse({ ok: true }));
      return true;
    }
    sendResponse({ ok: false });
    return false;
  }

  return false;
});
