/**
 * ShieldGuard - Lớp 1: Heuristic Risk Engine & Hybrid Score Combiner
 * Hoạt động độc lập ở mọi ngữ cảnh (Service Worker, Content Script, Popup, Node.js).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.RiskEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SHORTENER_DOMAINS = new Set([
    "bit.ly",
    "tinyurl.com",
    "t.co",
    "goo.gl",
    "ow.ly",
    "is.gd",
    "buff.ly",
    "rb.gy",
    "cutt.ly",
    "shorturl.at",
    "rebrand.ly",
    "lnkd.in",
    "s.id",
    "v.gd",
    "tiny.cc",
    "bl.ink",
    "t.ly",
    "adf.ly",
    "short.io",
    "clck.ru"
  ]);

  const HIGH_RISK_TLDS = new Set([
    "xyz",
    "top",
    "tk",
    "ml",
    "ga",
    "cf",
    "gq",
    "cc",
    "pw",
    "club",
    "buzz",
    "work",
    "click",
    "loan",
    "win",
    "icu",
    "vip",
    "cyou",
    "monster",
    "rest",
    "cfd",
    "sbs",
    "xin",
    "surf"
  ]);

  const DANGEROUS_EXTENSIONS = new Set([
    "exe",
    "scr",
    "bat",
    "cmd",
    "vbs",
    "vbe",
    "ps1",
    "msi",
    "apk",
    "hta",
    "iso",
    "jar",
    "dll",
    "com",
    "pif"
  ]);

  const SENSITIVE_KEYWORDS = [
    "login",
    "signin",
    "sign-in",
    "verify",
    "verification",
    "bank",
    "banking",
    "update",
    "security",
    "secure",
    "account",
    "password",
    "passwd",
    "confirm",
    "wallet",
    "otp",
    "kyc",
    "suspend",
    "locked",
    "urgent",
    "recover",
    "unlock",
    "dang-nhap",
    "xac-minh",
    "xac-thuc",
    "tai-khoan",
    "mat-khau",
    "bao-mat"
  ];

  // Thương hiệu phổ biến và tên miền chính thức tương ứng
  const BRAND_DEFINITIONS = [
    { name: "Vietcombank", tokens: ["vietcombank", "vcb"], domains: ["vietcombank.com.vn"], shortToken: true },
    { name: "Techcombank", tokens: ["techcombank", "tcb"], domains: ["techcombank.com", "techcombank.com.vn"], shortToken: true },
    { name: "BIDV", tokens: ["bidv"], domains: ["bidv.com.vn"], shortToken: true },
    { name: "VietinBank", tokens: ["vietinbank"], domains: ["vietinbank.vn"], shortToken: false },
    { name: "MB Bank", tokens: ["mbbank"], domains: ["mbbank.com.vn"], shortToken: false },
    { name: "VPBank", tokens: ["vpbank"], domains: ["vpbank.com.vn"], shortToken: false },
    { name: "ACB", tokens: ["acb"], domains: ["acb.com.vn"], shortToken: true },
    { name: "Sacombank", tokens: ["sacombank"], domains: ["sacombank.com.vn"], shortToken: false },
    { name: "TPBank", tokens: ["tpbank"], domains: ["tpbank.vn"], shortToken: false },
    { name: "Agribank", tokens: ["agribank"], domains: ["agribank.com.vn"], shortToken: false },
    { name: "MoMo", tokens: ["momo"], domains: ["momo.vn"], shortToken: true },
    { name: "ZaloPay", tokens: ["zalopay"], domains: ["zalopay.vn"], shortToken: false },
    { name: "VNPay", tokens: ["vnpay"], domains: ["vnpay.vn"], shortToken: false },
    { name: "PayPal", tokens: ["paypal"], domains: ["paypal.com"], shortToken: false },
    { name: "Google", tokens: ["google"], domains: ["google.com", "google.com.vn", "googleapis.com", "gstatic.com", "youtube.com"], shortToken: false },
    { name: "Microsoft", tokens: ["microsoft", "outlook", "office365"], domains: ["microsoft.com", "live.com", "outlook.com", "office.com", "microsoftonline.com"], shortToken: false },
    { name: "Apple", tokens: ["apple", "icloud"], domains: ["apple.com", "icloud.com"], shortToken: true },
    { name: "Facebook", tokens: ["facebook"], domains: ["facebook.com", "fb.com", "messenger.com"], shortToken: false },
    { name: "Amazon", tokens: ["amazon"], domains: ["amazon.com", "amazon.co.uk", "amazon.jp", "amazon.sg"], shortToken: false },
    { name: "Netflix", tokens: ["netflix"], domains: ["netflix.com"], shortToken: false },
    { name: "Binance", tokens: ["binance"], domains: ["binance.com"], shortToken: false },
    { name: "Shopee", tokens: ["shopee"], domains: ["shopee.vn", "shopee.com"], shortToken: false }
  ];

  // Tên miền chính chủ phổ biến để tránh cảnh báo nhầm khi URL OAuth/Login hợp lệ dài hoặc chứa từ khóa "login"
  const TRUSTED_ROOT_DOMAINS = new Set([
    "google.com",
    "google.com.vn",
    "googleapis.com",
    "youtube.com",
    "github.com",
    "githubusercontent.com",
    "microsoft.com",
    "microsoftonline.com",
    "live.com",
    "office.com",
    "apple.com",
    "icloud.com",
    "facebook.com",
    "fb.com",
    "messenger.com",
    "amazon.com",
    "paypal.com",
    "netflix.com",
    "binance.com",
    "cloudflare.com",
    "mozilla.org",
    "wikipedia.org",
    "stackoverflow.com",
    "vietcombank.com.vn",
    "techcombank.com",
    "techcombank.com.vn",
    "bidv.com.vn",
    "vietinbank.vn",
    "mbbank.com.vn",
    "vpbank.com.vn",
    "acb.com.vn",
    "sacombank.com.vn",
    "tpbank.vn",
    "agribank.com.vn",
    "momo.vn",
    "zalopay.vn",
    "vnpay.vn",
    "shopee.vn",
    "shopee.com",
    "tiki.vn",
    "lazada.vn"
  ]);

  const MULTI_PART_SUFFIXES = new Set([
    "com.vn", "net.vn", "org.vn", "edu.vn", "gov.vn", "info.vn", "biz.vn", "int.vn", "ac.vn",
    "co.uk", "org.uk", "ac.uk", "gov.uk", "net.uk",
    "co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
    "com.au", "net.au", "org.au", "edu.au",
    "co.kr", "com.sg", "com.tw", "com.hk", "com.br", "com.mx", "co.in", "co.id", "co.th"
  ]);

  const THREAT_TYPE_LABELS = {
    MALWARE: "Bị Google Safe Browsing cảnh báo: Chứa mã độc (Malware)",
    SOCIAL_ENGINEERING: "Bị Google Safe Browsing cảnh báo: Trang giả mạo / lừa đảo (Phishing)",
    UNWANTED_SOFTWARE: "Bị Google Safe Browsing cảnh báo: Phần mềm không mong muốn",
    POTENTIALLY_HARMFUL_APPLICATION: "Bị Google Safe Browsing cảnh báo: Ứng dụng có nguy cơ gây hại"
  };

  function isIpv4(hostname) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return false;
    return hostname.split(".").every((part) => {
      const n = Number(part);
      return n >= 0 && n <= 255;
    });
  }

  function isIpv6(hostname) {
    const clean = hostname.replace(/^\[|\]$/g, "");
    return clean.includes(":") && /^[0-9a-fA-F:]+$/.test(clean);
  }

  function isPrivateOrLocalHost(hostname) {
    if (!hostname) return false;
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "localhost" || host === "::1" || host.endsWith(".local")) {
      return true;
    }
    if (isIpv4(host)) {
      const [a, b] = host.split(".").map(Number);
      if (a === 127 || a === 10 || a === 0) return true;
      if (a === 192 && b === 168) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 169 && b === 254) return true;
    }
    return false;
  }

  function getDomainParts(hostname) {
    const clean = (hostname || "").toLowerCase().replace(/\.$/, "");
    if (!clean || isIpv4(clean) || isIpv6(clean)) {
      return {
        hostname: clean,
        registrableDomain: clean,
        subdomainCount: 0,
        tld: ""
      };
    }

    const labels = clean.split(".").filter(Boolean);
    if (labels.length <= 1) {
      return {
        hostname: clean,
        registrableDomain: clean,
        subdomainCount: 0,
        tld: labels[0] || ""
      };
    }

    const tld = labels[labels.length - 1];
    const lastTwo = labels.slice(-2).join(".");
    let rootLabelCount = 2;
    if (labels.length >= 3 && MULTI_PART_SUFFIXES.has(lastTwo)) {
      rootLabelCount = 3;
    }

    const registrableDomain = labels.slice(-rootLabelCount).join(".");
    const subLabels = labels.slice(0, labels.length - rootLabelCount);
    const effectiveSubs = subLabels[0] === "www" ? subLabels.slice(1) : subLabels;

    return {
      hostname: clean,
      registrableDomain,
      subdomainCount: effectiveSubs.length,
      tld
    };
  }

  function matchesTrustedList(registrableDomain, officialList) {
    if (!registrableDomain) return false;
    return officialList.some(
      (official) => registrableDomain === official || registrableDomain.endsWith("." + official)
    );
  }

  function normalizeLookalike(text) {
    return text
      .toLowerCase()
      .replace(/0/g, "o")
      .replace(/1/g, "l")
      .replace(/3/g, "e")
      .replace(/4/g, "a")
      .replace(/5/g, "s")
      .replace(/7/g, "t");
  }

  function normalizeLookalikeI(text) {
    return text
      .toLowerCase()
      .replace(/0/g, "o")
      .replace(/1/g, "i")
      .replace(/3/g, "e")
      .replace(/4/g, "a")
      .replace(/5/g, "s")
      .replace(/7/g, "t");
  }

  function detectBrandImpersonation(text, registrableDomain, isStrictTokenMode) {
    if (!text) return null;
    const rawLower = text.toLowerCase();
    const normL = normalizeLookalike(rawLower);
    const normI = normalizeLookalikeI(rawLower);
    const tokenSplit = /[^a-z0-9]+/;
    const rawTokens = new Set([
      ...rawLower.split(tokenSplit).filter(Boolean),
      ...normL.split(tokenSplit).filter(Boolean),
      ...normI.split(tokenSplit).filter(Boolean)
    ]);

    for (const brand of BRAND_DEFINITIONS) {
      if (matchesTrustedList(registrableDomain, brand.domains)) {
        continue;
      }
      for (const token of brand.tokens) {
        const useStrict = isStrictTokenMode || brand.shortToken || token.length <= 4;
        if (useStrict) {
          if (rawTokens.has(token)) {
            return brand.name;
          }
        } else {
          if (rawLower.includes(token) || normL.includes(token) || normI.includes(token)) {
            return brand.name;
          }
        }
      }
    }
    return null;
  }

  function getRiskMeta(score) {
    const clamped = Math.max(0, Math.min(100, Math.round(score)));
    if (clamped >= 70) {
      return { score: clamped, level: "danger", label: "Nguy hiểm", safetyScore: 100 - clamped };
    }
    if (clamped >= 30) {
      return { score: clamped, level: "warning", label: "Nghi ngờ", safetyScore: 100 - clamped };
    }
    return { score: clamped, level: "safe", label: "An toàn", safetyScore: 100 - clamped };
  }

  function addReason(reasons, reason) {
    if (reason && !reasons.includes(reason)) {
      reasons.push(reason);
    }
  }

  /**
   * Chuẩn hóa chuỗi người dùng nhập cho Whitelist (VD: https://www.Example.com/login -> example.com)
   */
  function normalizeDomainInput(input) {
    if (!input || typeof input !== "string") return "";
    let raw = input.trim().toLowerCase();
    if (!raw) return "";
    try {
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
        raw = "https://" + raw;
      }
      const parsed = new URL(raw);
      return parsed.hostname.replace(/^www\./, "").replace(/\.$/, "");
    } catch (_) {
      return raw.replace(/^www\./, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
    }
  }

  function isHostWhitelisted(hostname, whitelist) {
    if (!hostname || !Array.isArray(whitelist) || whitelist.length === 0) return false;
    const cleanHost = hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    return whitelist.some((entry) => {
      const norm = normalizeDomainInput(entry);
      if (!norm) return false;
      return cleanHost === norm || cleanHost.endsWith("." + norm);
    });
  }

  function isPublicHttpUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") return false;
      return !isPrivateOrLocalHost(u.hostname);
    } catch (_) {
      return false;
    }
  }

  /**
   * Phân tích URL bằng các quy tắc Heuristic Lớp 1
   * @param {string} rawUrl
   * @param {{ context?: 'link' | 'page', whitelist?: string[] }} options
   */
  function analyzeUrl(rawUrl, options = {}) {
    const context = options.context || "link";
    const whitelist = Array.isArray(options.whitelist) ? options.whitelist : [];
    const reasons = [];
    let score = 0;

    if (!rawUrl || typeof rawUrl !== "string") {
      return {
        url: "",
        hostname: "",
        registrableDomain: "",
        protocol: "",
        isShortened: false,
        isWhitelisted: false,
        isScannable: false,
        reasons: [],
        ...getRiskMeta(0)
      };
    }

    const trimmed = rawUrl.trim();
    const lowerTrimmed = trimmed.toLowerCase();

    // Bỏ qua liên kết neo/nội bộ hoặc scheme liên lạc vô hại
    if (
      lowerTrimmed.startsWith("#") ||
      lowerTrimmed.startsWith("mailto:") ||
      lowerTrimmed.startsWith("tel:") ||
      lowerTrimmed.startsWith("sms:") ||
      lowerTrimmed === "about:blank" ||
      lowerTrimmed === "javascript:void(0)" ||
      lowerTrimmed === "javascript:void(0);" ||
      lowerTrimmed === "javascript:;"
    ) {
      return {
        url: trimmed,
        hostname: "",
        registrableDomain: "",
        protocol: lowerTrimmed.split(":")[0] + ":",
        isShortened: false,
        isWhitelisted: false,
        isScannable: false,
        reasons: [],
        ...getRiskMeta(0)
      };
    }

    if (lowerTrimmed.startsWith("javascript:") || lowerTrimmed.startsWith("data:")) {
      const isDataHtml = lowerTrimmed.startsWith("data:text/html");
      score = isDataHtml ? 85 : 55;
      addReason(
        reasons,
        isDataHtml
          ? "Liên kết chứa mã HTML nhúng (data URL) dễ dùng để giả mạo"
          : "Liên kết thực thi mã JavaScript trực tiếp"
      );
      return {
        url: trimmed,
        hostname: lowerTrimmed.startsWith("data:") ? "data:" : "javascript:",
        registrableDomain: "",
        protocol: lowerTrimmed.startsWith("data:") ? "data:" : "javascript:",
        isShortened: false,
        isWhitelisted: false,
        isScannable: false,
        reasons,
        ...getRiskMeta(score)
      };
    }

    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_) {
      return {
        url: trimmed,
        hostname: trimmed,
        registrableDomain: "",
        protocol: "",
        isShortened: false,
        isWhitelisted: false,
        isScannable: false,
        reasons: ["Định dạng liên kết không hợp lệ"],
        ...getRiskMeta(35)
      };
    }

    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();

    // Trang mở từ file nội bộ (file://) trên máy không báo lỗi HTTP giả
    if (protocol === "file:" || protocol === "chrome:" || protocol === "edge:" || protocol === "about:") {
      return {
        url: parsed.href,
        hostname: protocol === "file:" ? "Tệp nội bộ (Local File)" : hostname || protocol,
        registrableDomain: "",
        protocol,
        isShortened: false,
        isWhitelisted: false,
        isScannable: false,
        reasons: [],
        ...getRiskMeta(0)
      };
    }

    const domainInfo = getDomainParts(hostname);
    const registrable = domainInfo.registrableDomain;

    if (isHostWhitelisted(hostname, whitelist)) {
      return {
        url: parsed.href,
        hostname,
        registrableDomain: registrable,
        protocol,
        isShortened: false,
        isWhitelisted: true,
        isScannable: isPublicHttpUrl(parsed.href),
        reasons: ["Tên miền nằm trong danh sách trắng (Whitelist)"],
        ...getRiskMeta(0)
      };
    }

    const isLocalPage = context === "page" && isPrivateOrLocalHost(hostname);
    const isTrustedSite = TRUSTED_ROOT_DOMAINS.has(registrable);

    // 1. Giao thức HTTP không mã hóa
    if (protocol === "http:" && !isLocalPage) {
      score += 30;
      addReason(reasons, "Không có HTTPS (kết nối không mã hóa)");
    }

    // 2. Dùng địa chỉ IP thô thay vì tên miền
    const rawIp = isIpv4(hostname) || isIpv6(hostname);
    if (rawIp && !isLocalPage) {
      const isPrivate = isPrivateOrLocalHost(hostname);
      score += isPrivate ? 35 : 45;
      addReason(reasons, "Sử dụng địa chỉ IP thô thay vì tên miền");
    }

    // 3. Ký tự '@' đánh lừa tên miền đích (user@evil.com hoặc domain.com@evil.com)
    if (parsed.username || parsed.password) {
      const looksLikeDomainSpoof = parsed.username && parsed.username.includes(".");
      score += looksLikeDomainSpoof ? 70 : 45;
      addReason(reasons, "URL chứa ký tự '@' đánh lừa tên miền đích");
    }

    // 4. Dịch vụ rút gọn link
    const hostWithoutWww = hostname.replace(/^www\./, "");
    const isShortened = SHORTENER_DOMAINS.has(hostWithoutWww) || SHORTENER_DOMAINS.has(registrable);
    if (isShortened) {
      score += 35;
      addReason(reasons, "Link rút gọn ẩn tên miền đích thực tế");
    }

    // 5. Quá nhiều subdomain lồng nhau
    if (!rawIp && domainInfo.subdomainCount >= 3) {
      score += domainInfo.subdomainCount >= 4 ? 35 : 20;
      addReason(reasons, "Quá nhiều subdomain lồng nhau bất thường");
    }

    // 6. Punycode / ký tự lạ / quá nhiều dấu gạch ngang
    if (hostname.includes("xn--") || /[^\x00-\x7f]/.test(hostname)) {
      score += 40;
      addReason(reasons, "Tên miền chứa ký tự lạ hoặc mã Punycode giả mạo");
    }
    const hostWithoutPunyPrefix = hostname.replace(/(^|\.)xn--/g, "$1");
    const hyphenCount = (hostWithoutPunyPrefix.match(/-/g) || []).length;
    if (hyphenCount >= 3 && !isTrustedSite) {
      score += 20;
      addReason(reasons, "Tên miền chứa nhiều dấu gạch ngang bất thường");
    }

    // 7. Đuôi tên miền (TLD) rủi ro cao
    if (domainInfo.tld && HIGH_RISK_TLDS.has(domainInfo.tld)) {
      score += 25;
      addReason(reasons, `Đuôi tên miền rủi ro cao (.${domainInfo.tld})`);
    }

    // 8. URL dài bất thường (tránh báo nhầm URL sản phẩm/tin tức thông thường)
    if (!isTrustedSite && parsed.href.length > 160) {
      score += parsed.href.length > 260 ? 20 : 10;
      if (score >= 30 || parsed.href.length > 260) {
        addReason(reasons, "URL dài bất thường");
      }
    }

    // 9. Giả mạo thương hiệu nổi tiếng / ngân hàng
    const impersonatedBrand =
      detectBrandImpersonation(hostname, registrable, false) ||
      detectBrandImpersonation(parsed.pathname + parsed.search, registrable, true);

    if (impersonatedBrand && !isShortened && !isTrustedSite) {
      score += 55;
      addReason(reasons, `Nghi ngờ giả mạo thương hiệu ${impersonatedBrand} trên tên miền lạ`);
    }

    // 10. Từ khóa nhạy cảm trên domain không tin cậy
    if (!isTrustedSite && !isLocalPage) {
      const hostTarget = hostname;
      const fullTarget = (parsed.hostname + parsed.pathname + parsed.search).toLowerCase();
      const matchedInHost = SENSITIVE_KEYWORDS.filter((kw) => hostTarget.includes(kw));
      const matchedInAll = SENSITIVE_KEYWORDS.filter((kw) => fullTarget.includes(kw));

      if (matchedInHost.length > 0) {
        score += 25;
        addReason(reasons, `Tên miền chứa từ khóa nhạy cảm (${matchedInHost.slice(0, 2).join(", ")})`);
      } else if (matchedInAll.length > 0) {
        score += 10;
        if (score >= 30 || matchedInAll.length >= 2) {
          addReason(reasons, `URL chứa từ khóa nhạy cảm (${matchedInAll.slice(0, 2).join(", ")})`);
        }
      }

      if (matchedInAll.length >= 2) {
        score += 15;
      }
    }

    // 11. Tệp thực thi nguy hiểm
    const cleanPath = parsed.pathname.toLowerCase().split("/").pop() || "";
    const extMatch = cleanPath.match(/\.([a-z0-9]+)$/);
    if (extMatch && DANGEROUS_EXTENSIONS.has(extMatch[1])) {
      score += 35;
      addReason(reasons, `Liên kết trỏ tới tệp thực thi nguy hiểm (.${extMatch[1]})`);
    }

    return {
      url: parsed.href,
      hostname,
      registrableDomain: registrable,
      protocol,
      isShortened,
      isWhitelisted: false,
      isScannable: isPublicHttpUrl(parsed.href),
      reasons,
      ...getRiskMeta(score)
    };
  }

  /**
   * Phân tích toàn bộ trang hiện tại (kết hợp URL + tín hiệu DOM)
   * @param {string} rawUrl
   * @param {{
   *   hasPasswordInput?: boolean,
   *   insecureFormAction?: boolean,
   *   externalFormDomains?: string[],
   *   hasMetaRefreshExternal?: boolean,
   *   hiddenIframeDomains?: string[],
   *   pageText?: string
   * }} domSignals
   * @param {{ whitelist?: string[] }} options
   */
  function analyzePage(rawUrl, domSignals = {}, options = {}) {
    const base = analyzeUrl(rawUrl, { context: "page", whitelist: options.whitelist || [] });
    if (base.isWhitelisted) {
      return base;
    }

    const reasons = [...base.reasons];
    let score = base.score;
    const isTrustedSite = TRUSTED_ROOT_DOMAINS.has(base.registrableDomain);
    const isLocalFile = base.protocol === "file:" || isPrivateOrLocalHost(base.hostname);

    if (domSignals.insecureFormAction) {
      score += 45;
      addReason(reasons, "Form đăng nhập gửi mật khẩu qua kết nối HTTP không mã hóa");
    }

    if (Array.isArray(domSignals.externalFormDomains) && domSignals.externalFormDomains.length > 0) {
      score += 40;
      addReason(
        reasons,
        `Form nhạy cảm gửi dữ liệu tới tên miền khác (${domSignals.externalFormDomains[0]})`
      );
    }

    if (domSignals.hasPasswordInput && !isTrustedSite && !isLocalFile && base.score >= 25) {
      score += 20;
      addReason(reasons, "Phát hiện form yêu cầu mật khẩu trên trang có dấu hiệu đáng ngờ");
    }

    if (domSignals.hasMetaRefreshExternal) {
      score += 35;
      addReason(reasons, "Phát hiện chuyển hướng ẩn (Meta Refresh) tới tên miền khác");
    }

    if (Array.isArray(domSignals.hiddenIframeDomains) && domSignals.hiddenIframeDomains.length > 0) {
      score += 30;
      addReason(
        reasons,
        `Phát hiện iframe ẩn tải nội dung từ bên ngoài (${domSignals.hiddenIframeDomains[0]})`
      );
    }

    // Kiểm tra giả mạo thương hiệu trong tiêu đề trang khi có form đăng nhập
    if (domSignals.hasPasswordInput && domSignals.pageText && !isTrustedSite) {
      const brandInDom = detectBrandImpersonation(domSignals.pageText, base.registrableDomain, true);
      if (brandInDom) {
        score += 50;
        addReason(reasons, `Giao diện đăng nhập nghi giả mạo thương hiệu ${brandInDom}`);
      }
    }

    return {
      ...base,
      reasons,
      ...getRiskMeta(score)
    };
  }

  /**
   * Tổng hợp kết quả Lớp 1 (Heuristic) và Lớp 2 (Google Safe Browsing API v4)
   */
  function mergeWithSafeBrowsing(localResult, apiResult) {
    if (!localResult) return null;
    if (localResult.isWhitelisted) {
      return {
        ...localResult,
        apiStatus: "skipped",
        apiThreatTypes: []
      };
    }

    const status = (apiResult && apiResult.apiStatus) || "skipped";
    const threats = Array.isArray(apiResult && apiResult.threatTypes) ? apiResult.threatTypes : [];

    if (apiResult && apiResult.isThreat && threats.length > 0) {
      const apiReasons = threats.map(
        (t) => THREAT_TYPE_LABELS[t] || `Bị Google Safe Browsing cảnh báo (${t})`
      );
      const mergedReasons = [];
      apiReasons.forEach((r) => addReason(mergedReasons, r));
      (localResult.reasons || []).forEach((r) => addReason(mergedReasons, r));

      return {
        ...localResult,
        reasons: mergedReasons,
        apiStatus: "threat",
        apiThreatTypes: threats,
        ...getRiskMeta(100)
      };
    }

    return {
      ...localResult,
      apiStatus: status,
      apiThreatTypes: []
    };
  }

  return {
    analyzeUrl,
    analyzePage,
    mergeWithSafeBrowsing,
    getDomainParts,
    getRiskMeta,
    normalizeDomainInput,
    isHostWhitelisted,
    isPublicHttpUrl,
    isPrivateOrLocalHost
  };
});
