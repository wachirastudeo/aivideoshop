import { appendTikTokCaptionSignature, buildCaption, buildPostHashtags, normalizeHashtags, resolveProductUrl } from "./prompt-builder.js";
import { generatePostCopy } from "./image-analyzer.js";
import { ensureFacebookOffer, buildFacebookPostPayload } from "./facebook-post.js";

/**
 * @description ดาวน์โหลดวิดีโอผ่าน background service worker
 * @param {string} url - URL วิดีโอ
 * @param {object} productInfo - ข้อมูลสินค้า
 * @returns {Promise<object>} ผลลัพธ์ download
 */
export async function downloadVideo(url, productInfo) {
  let targetUrl = url || "";
  if (targetUrl.startsWith("//")) {
    targetUrl = "https:" + targetUrl;
  }

  if (!targetUrl || !/^(https:|blob:|data:)/.test(targetUrl)) {
    throw new Error("กรุณาใส่ URL วิดีโอแบบ HTTPS, blob หรือ data");
  }

  const { settings = {} } = await chrome.storage.sync.get("settings");
  const postDefaults = settings.postDefaults || {};

  const isShopee = productInfo.source === "shopee" || (productInfo.productUrl && /shopee\.co\.th/i.test(productInfo.productUrl));

  let filename = "";
  const ext = productInfo.isImage ? "png" : "mp4";
  if (isShopee) {
    const folder = (postDefaults.shopeeCsvFolder || "shopee_exports").trim();
    const baseFilename = buildShopeeVideoFilename(productInfo).replace(/\.mp4$/, `.${ext}`);
    filename = folder ? `${folder}/${baseFilename}` : baseFilename;
  } else {
    filename = buildTikTokVideoFilename(productInfo).replace(/\.mp4$/, `.${ext}`);
  }

  const response = await chrome.runtime.sendMessage({
    type: "DOWNLOAD_VIDEO",
    payload: {
      url: targetUrl,
      filename,
      ...(productInfo.mediaLabel ? { mediaLabel: productInfo.mediaLabel } : {})
    }
  });

  if (!response?.ok) throw new Error(response?.error || "ดาวน์โหลดวิดีโอไม่สำเร็จ");
  if (response.downloadError || response.downloadId == null) {
    throw new Error(response.downloadError || "Chrome did not start the video download");
  }
  if (response.videoUrl) {
    productInfo.preparedVideoUrl = response.videoUrl;
    productInfo.preparedVideoMimeType = response.mimeType || "";
  }
  response.filename = filename.split("/").pop();
  return response;
}

/**
 * @description สร้าง payload สำหรับโพสต์ TikTok และส่งให้ module API
 * @param {string} videoUrl - URL วิดีโอ
 * @param {object} productInfo - ข้อมูลสินค้า
 * @returns {Promise<object>} ผลลัพธ์การโพสต์
 */
export async function publishVideo(videoUrl, productInfo) {
  return sendVideoToTikTokStudio(videoUrl, productInfo, "post");
}

export async function scheduleVideo(videoUrl, productInfo, minutesOffset = 0) {
  return sendVideoToTikTokStudio(videoUrl, productInfo, "schedule", minutesOffset);
}

export async function publishVideoToFacebook(videoUrl, productInfo, { scheduleTime = "" } = {}) {
  const { settings = {} } = await chrome.storage.sync.get("settings");
  const postDefaults = settings.postDefaults || {};

  // ไม่ให้ตัวเลือก "ไม่ปักตะกร้าสินค้า" ของ TikTok มาตัดลิงก์ Shopee ของ Facebook Reels
  await ensureFacebookOffer(productInfo);
  const fbPayload = await buildFacebookPostPayload(
    productInfo,
    postDefaults,
    { generatePostCopy, scheduleTime }
  );

  const jobId = crypto.randomUUID();
  const storageKey = `facebookJob:${jobId}`;
  await chrome.storage.local.remove(storageKey);

  const donePromise = waitForFacebookDone(jobId, 420000);

  const response = await chrome.runtime.sendMessage({
    type: "FACEBOOK_SEND_REEL",
    payload: {
      jobId,
      videoUrl,
      filename: buildShopeeVideoFilename(productInfo),
      caption: fbPayload.caption,
      hashtags: fbPayload.hashtags,
      productUrl: fbPayload.productUrl,
      productName: fbPayload.productLinkTitle || String(productInfo.originalName || productInfo.name || "").trim().slice(0, 60),
      linkPlacement: fbPayload.linkPlacement,
      firstComment: fbPayload.firstComment,
      scheduleTime: fbPayload.scheduleTime || ""
    }
  });

  if (!response?.ok) {
    donePromise.cancel?.();
    await chrome.storage.local.remove(storageKey);
    throw new Error(response?.error || "ส่งไป Facebook Reels ไม่สำเร็จ");
  }

  const done = await donePromise;
  await chrome.storage.local.remove(storageKey);
  if (!done?.success) {
    throw new Error(done?.error || "อัปโหลด/โพสต์ Facebook Reels ไม่สำเร็จ");
  }
  return { ok: true, ...done };
}

export async function scheduleVideoToFacebook(videoUrl, productInfo, minutesOffset = 0) {
  const { settings = {} } = await chrome.storage.sync.get("settings");
  const { creatorState = {} } = await chrome.storage.local.get("creatorState");
  const localSettings = creatorState.settings || {};
  const postDefaults = settings.postDefaults || {};
  let scheduleTime = localSettings.postScheduleTime || postDefaults.scheduleTime || "";

  if (!scheduleTime) {
    throw new Error("กรุณาเลือกวันและเวลาสำหรับการตั้งเวลาโพสต์ Facebook Reels");
  }

  const requestedDate = parseFlexibleDate(scheduleTime);
  if (!requestedDate || Number.isNaN(requestedDate.getTime())) {
    throw new Error(`เวลาตั้งโพสต์ไม่ถูกต้อง: ${scheduleTime}`);
  }
  if (requestedDate.getTime() <= Date.now()) {
    throw new Error("เวลาตั้งโพสต์ Facebook Reels ต้องเป็นเวลาในอนาคต");
  }

  const dt = new Date(requestedDate.getTime());
  if (minutesOffset > 0) {
    dt.setMinutes(dt.getMinutes() + minutesOffset);
  }
  // Facebook Reels ต้องตั้งเวลาล่วงหน้าอย่างน้อย ~20 นาที และใช้ช่วงละ 5 นาที
  const minAllowed = Date.now() + 20 * 60 * 1000;
  if (dt.getTime() < minAllowed) {
    dt.setTime(minAllowed);
  }
  const roundedMin = Math.ceil(dt.getMinutes() / 5) * 5;
  dt.setMinutes(roundedMin, 0, 0);

  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  scheduleTime = `${y}-${m}-${d}T${hh}:${mm}`;

  return publishVideoToFacebook(videoUrl, productInfo, { scheduleTime });
}

function waitForFacebookDone(jobId, timeoutMs = 420000) {
  let timer = null;
  let handler = null;
  let storageHandler = null;
  const storageKey = `facebookJob:${jobId}`;
  const cleanup = () => {
    if (timer) clearTimeout(timer);
    if (handler) chrome.runtime.onMessage.removeListener(handler);
    if (storageHandler) chrome.storage.onChanged.removeListener(storageHandler);
  };
  const promise = new Promise((resolve) => {
    handler = (msg) => {
      if (msg?.type === "FACEBOOK_DONE" && msg.payload?.jobId === jobId) {
        cleanup();
        resolve(msg.payload || { success: false, error: "ไม่ทราบผลโพสต์ Facebook Reels" });
      }
    };
    chrome.runtime.onMessage.addListener(handler);

    storageHandler = (changes, areaName) => {
      if (areaName !== "local") return;
      const payload = changes[storageKey]?.newValue;
      if (!payload || payload.jobId !== jobId) return;
      cleanup();
      resolve(payload);
    };
    chrome.storage.onChanged.addListener(storageHandler);

    timer = setTimeout(() => {
      cleanup();
      resolve({ success: false, error: "หมดเวลารอผลโพสต์ Facebook Reels (7 นาที)" });
    }, timeoutMs);

    chrome.storage.local.get(storageKey).then((stored) => {
      const payload = stored[storageKey];
      if (!payload || payload.jobId !== jobId) return;
      cleanup();
      resolve(payload);
    });
  });
  promise.cancel = cleanup;
  return promise;
}

function parseFlexibleDate(str) {
  if (!str) return null;
  if (str instanceof Date) return isNaN(str.getTime()) ? null : str;
  const s = String(str).trim();

  // 1) YYYY-MM-DD or YYYY/MM/DD
  let match = s.match(/^(\d{4})[-\/\.](\d{1,2})[-\/\.](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (match) {
    const y = parseInt(match[1], 10);
    const m = parseInt(match[2], 10) - 1;
    const d = parseInt(match[3], 10);
    const hh = parseInt(match[4] || "0", 10);
    const mm = parseInt(match[5] || "0", 10);
    const ss = parseInt(match[6] || "0", 10);
    const dt = new Date(y, m, d, hh, mm, ss);
    return isNaN(dt.getTime()) ? null : dt;
  }

  // 2) DD/MM/YYYY or DD-MM-YYYY (e.g. 04/08/2026)
  match = s.match(/^(\d{1,2})[-\/\.](\d{1,2})[-\/\.](\d{4})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (match) {
    const d = parseInt(match[1], 10);
    const m = parseInt(match[2], 10) - 1;
    const y = parseInt(match[3], 10);
    const hh = parseInt(match[4] || "0", 10);
    const mm = parseInt(match[5] || "0", 10);
    const ss = parseInt(match[6] || "0", 10);
    const dt = new Date(y, m, d, hh, mm, ss);
    return isNaN(dt.getTime()) ? null : dt;
  }

  const fallback = new Date(s);
  return isNaN(fallback.getTime()) ? null : fallback;
}

export async function sendVideoToTikTokStudio(videoUrl, productInfo, mode = "post", minutesOffset = 0) {
  const { settings = {} } = await chrome.storage.sync.get("settings");
  const { creatorState = {} } = await chrome.storage.local.get("creatorState");
  const localSettings = creatorState.settings || {};
  const postDefaults = settings.postDefaults || {};
  const postMode = (mode === "draft") ? "draft" : "post";
  const postType = (mode === "draft")
    ? "draft"
    : (mode === "schedule" ? "schedule" : "now");
  let scheduleTime = (mode === "schedule")
    ? (localSettings.postScheduleTime || postDefaults.scheduleTime || "")
    : "";

  if (mode === "schedule") {
    if (!scheduleTime) throw new Error("กรุณาเลือกวันและเวลาสำหรับการตั้งเวลาโพสต์");
    const requestedDate = parseFlexibleDate(scheduleTime);
    if (!requestedDate || Number.isNaN(requestedDate.getTime())) {
      throw new Error(`เวลาตั้งโพสต์ไม่ถูกต้อง: ${scheduleTime}`);
    }
    if (requestedDate.getTime() <= Date.now()) {
      throw new Error("เวลาตั้งโพสต์ต้องเป็นเวลาในอนาคต");
    }
  }

  if (scheduleTime) {
    let dt = parseFlexibleDate(scheduleTime);
    if (dt && !Number.isNaN(dt.getTime())) {
      if (minutesOffset > 0) {
        dt.setMinutes(dt.getMinutes() + minutesOffset);
      }
      // ปรับเวลาปัดเศษให้เป็นหน่วย 5 นาทีเพื่อให้สอดคล้องกับตัวเลือกใน TikTok Studio
      const minVal = dt.getMinutes();
      const roundedMin = Math.round(minVal / 5) * 5;
      dt.setMinutes(roundedMin);
      dt.setSeconds(0);
      dt.setMilliseconds(0);

      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, "0");
      const d = String(dt.getDate()).padStart(2, "0");
      const hh = String(dt.getHours()).padStart(2, "0");
      const mm = String(dt.getMinutes()).padStart(2, "0");
      scheduleTime = `${y}-${m}-${d}T${hh}:${mm}`;
    }
  }
  const productUrl = localSettings.postNoLink ? "" : resolveProductUrl(productInfo);
  productInfo.productUrl = productUrl;
  const postCopy = (productInfo.caption !== undefined && productInfo.caption !== null)
    ? {
        caption: productInfo.caption,
        hashtags: buildPostHashtags(productInfo, { ...postDefaults, hashtags: productInfo.hashtags || postDefaults.hashtags })
      }
    : await generatePostCopy(productInfo, postDefaults);
  const caption = appendTikTokCaptionSignature(sanitizeTikTokCaption(
    (postCopy.caption !== undefined && postCopy.caption !== null && String(postCopy.caption).trim() !== "")
      ? postCopy.caption
      : buildCaption(productInfo, postDefaults)
  ));
  const hashtags = normalizeHashtags(postCopy.hashtags || buildPostHashtags(productInfo, { ...postDefaults, hashtags: productInfo.hashtags || postDefaults.hashtags }), 5);
  if (postMode === "post") {
    assertPostMetadata({ productInfo, caption, hashtags });
  }

  const jobId = crypto.randomUUID();
  const storageKey = `tiktokJob:${jobId}`;
  await chrome.storage.local.remove(storageKey);

  // เริ่มรอผลจริงก่อนส่ง เพื่อไม่พลาด event หรือ redirect หลังคลิก Post
  const donePromise = waitForTikTokDone(jobId, 360000);

  const response = await chrome.runtime.sendMessage({
    type: "TIKTOK_SEND_DRAFT",
    payload: {
      videoUrl,
      productId: (localSettings.postNoLink || String(productInfo.productId || "").startsWith("manual_")) ? "" : productInfo.productId,
      productUrl,
      productName: resolveProductLinkTitle(productInfo, localSettings),
      isCustomProductName: Boolean(localSettings.postCustomProductName),
      filename: buildTikTokVideoFilename(productInfo),
      caption,
      hashtags,
      mode: postMode,
      postType,
      scheduleTime,
      location: postDefaults.location || "",
      privacy: postDefaults.privacy || "Public",
      aiGenerated: true,
      allowComment: postDefaults.allowComment !== false,
      allowReuse: postDefaults.allowReuse !== false,
      jobId
    }
  });

  if (!response?.ok) {
    donePromise.cancel?.();
    await chrome.storage.local.remove(storageKey);
    throw new Error(response?.error || "ส่งไป TikTok Studio ไม่สำเร็จ");
  }

  // content รัน pipeline เบื้องหลัง — รอผลจริงจาก TIKTOK_DONE (ไม่ใช่แค่ started)
  const done = await donePromise;
  await chrome.storage.local.remove(storageKey);
  if (!done?.success) {
    throw new Error(done?.error || "อัปโหลด/โพสต์ TikTok ไม่สำเร็จ");
  }
  return { ok: true, ...done };
}

function sanitizeTikTokCaption(value) {
  return String(value || "")
    .replace(/#{2,}/g, " ")
    .replace(/#+[\p{L}\p{M}\p{N}_]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * รอ event TIKTOK_DONE จาก content pipeline (ผ่าน listener แยก ไม่ค้าง message channel)
 * @param {string} jobId
 * @param {number} timeoutMs
 * @returns {Promise<{success:boolean,error?:string,posted?:boolean,drafted?:boolean}> & {cancel:Function}}
 */
function waitForTikTokDone(jobId, timeoutMs = 360000) {
  let timer = null;
  let handler = null;
  let storageHandler = null;
  const storageKey = `tiktokJob:${jobId}`;
  const cleanup = () => {
    if (timer) clearTimeout(timer);
    if (handler) chrome.runtime.onMessage.removeListener(handler);
    if (storageHandler) chrome.storage.onChanged.removeListener(storageHandler);
  };
  const promise = new Promise((resolve) => {
    handler = (msg) => {
      if (msg?.type === "TIKTOK_DONE" && msg.payload?.jobId === jobId) {
        cleanup();
        resolve(msg.payload || { success: false, error: "ไม่ทราบผลอัปโหลด" });
      }
    };
    chrome.runtime.onMessage.addListener(handler);

    storageHandler = (changes, areaName) => {
      if (areaName !== "local") return;
      const payload = changes[storageKey]?.newValue;
      if (!payload || payload.jobId !== jobId) return;
      cleanup();
      resolve(payload);
    };
    chrome.storage.onChanged.addListener(storageHandler);

    timer = setTimeout(() => {
      cleanup();
      resolve({ success: false, error: "หมดเวลารอผลอัปโหลด TikTok (6 นาที)" });
    }, timeoutMs);

    chrome.storage.local.get(storageKey).then((stored) => {
      const payload = stored[storageKey];
      if (!payload || payload.jobId !== jobId) return;
      cleanup();
      resolve(payload);
    });
  });
  promise.cancel = cleanup;
  return promise;
}

export function buildTikTokVideoFilename(productInfo = {}) {
  const rawId = productInfo.productId || productInfo.id || productInfo.name || "product";
  const safeId = String(rawId).replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "product";
  const date = new Date().toISOString().slice(0, 10);
  return `${safeId}_${date}_tiktok.mp4`;
}

export function buildShopeeVideoFilename(productInfo = {}) {
  const rawId = productInfo.productId || productInfo.id || productInfo.name || "shopee_product";
  const safeId = String(rawId).replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "shopee_product";
  const date = new Date().toISOString().slice(0, 10);
  return `${safeId}_${date}_shopee.mp4`;
}

export function resolveProductLinkTitle(productInfo = {}, localSettings = {}) {
  if (localSettings.postCustomProductName) {
    return localSettings.postCustomProductName.trim();
  }
  const fullTitle = String(
    productInfo.productLinkTitle ||
    productInfo.originalName ||
    productInfo.rawProduct?.title ||
    productInfo.rawProduct?.product_name ||
    productInfo.rawProduct?.name ||
    productInfo.name ||
    ""
  ).trim();
  // ดึงเฉพาะคำแรกก่อนหน้าช่องว่างใดๆ เพื่อให้ชื่อสั้นกระชับ
  return fullTitle.split(/\s+/)[0] || "";
}

export function assertPostMetadata({ productInfo = {}, caption = "", hashtags = [] } = {}) {
  const missing = [];
  if (!resolveProductUrl(productInfo)) missing.push("productUrl");

  if (missing.length) {
    throw new Error(`ห้ามโพสต์: ข้อมูลโพสต์ไม่ครบ (${missing.join(", ")})`);
  }
}
