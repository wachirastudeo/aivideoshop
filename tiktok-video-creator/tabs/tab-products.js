
import { formatPrice, resolveProductUrl } from "../modules/prompt-builder.js";
import { ensureFacebookOffer, restoreFacebookOffers } from "../modules/facebook-post.js";
import { extractShopeeLinks, parseCsvRecords, parseShopeeUrl, extractShopeeIds } from "../modules/shopee-links.js";

let tiktokProducts = [];
let shopeeProducts = [];
let activeSource = "tiktok";
let nextPageToken = "";
let helpers = {};
let selectedIds = new Set();
let currentPage = 1;
const ITEMS_PER_PAGE = 10;

/**
 * @description เริ่ม logic ของแท็บสินค้า
 * @param {object} injectedHelpers - helper จาก sidepanel
 */
export async function initProductsTab(injectedHelpers) {
  helpers = injectedHelpers;
  bindSourceSwitch();
  bindShopeeEvents();
  bindManualEvents();
  bindProductEvents();

  const stored = await chrome.storage.local.get(["pullSource", "tiktokProductsCache"]);
  // Keep the last successful TikTok pull so switching tabs does not blank the catalog.
  const cache = stored.tiktokProductsCache;
  if (tiktokProducts.length === 0 && Array.isArray(cache?.products)) {
    tiktokProducts = cache.products.filter((product) => product.source !== "shopee");
    nextPageToken = cache.nextPageToken || "";
  }
  applySource(["shopee", "manual"].includes(stored.pullSource) ? stored.pullSource : "tiktok");
  const loadMore = document.querySelector("#load-more-products");
  const loadAll = document.querySelector("#load-all-products");
  if (loadMore) loadMore.hidden = !nextPageToken;
  if (loadAll) loadAll.hidden = !nextPageToken;
  if (activeSource === "tiktok" && tiktokProducts.length === 0) {
    await loadProducts({ reset: true, silent: true });
  }
}

/**
 * @description สลับแหล่งดึงสินค้า TikTok / Shopee / Manual
 */
function bindSourceSwitch() {
  document.querySelectorAll(".source-switch__button").forEach((btn) => {
    btn.addEventListener("click", () => {
      applySource(btn.dataset.source);
      chrome.storage.local.set({ pullSource: btn.dataset.source });
    });
  });
}

function applySource(source) {
  if (source !== activeSource) {
    selectedIds.clear();
    currentPage = 1;
  }
  activeSource = source;
  document.querySelectorAll(".source-switch__button").forEach((btn) => {
    btn.classList.toggle("source-switch__button--active", btn.dataset.source === source);
  });
  const tiktokPanel = document.querySelector("#source-tiktok");
  const shopeePanel = document.querySelector("#source-shopee");
  const manualPanel = document.querySelector("#source-manual");
  if (tiktokPanel) tiktokPanel.hidden = source !== "tiktok";
  if (shopeePanel) shopeePanel.hidden = source !== "shopee";
  if (manualPanel) manualPanel.hidden = source !== "manual";
  const refresh = document.querySelector("#refresh-products");
  if (refresh) refresh.hidden = source !== "tiktok";
  renderProducts();
}

function getSourceProducts() {
  if (activeSource === "shopee") return shopeeProducts;
  if (activeSource === "tiktok") return tiktokProducts;
  return [];
}

/**
 * @description ผูก event ฝั่ง Shopee: ปุ่ม "ดึงเข้าแอป" (collect) และ "Export CSV" (export)
 */
function bindShopeeEvents() {
  const linkForm = document.querySelector("#shopee-link-form");
  linkForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    importShopeeLink(linkForm);
  });
  document.querySelector("#shopee-pull")?.addEventListener("click", () => runShopeePull());

  const csvBtn = document.querySelector("#shopee-csv-btn");
  const csvInput = document.querySelector("#shopee-csv");
  csvBtn?.addEventListener("click", () => csvInput?.click());
  csvInput?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // reset เพื่อเลือกไฟล์เดิมซ้ำได้
    if (file) await importShopeeCsv(file);
  });
}

function setShopeeLinkStatus(text, type) {
  const el = document.querySelector("#shopee-link-status");
  if (!el) return;
  el.style.color = type === "error" ? "#e23" : type === "success" ? "#1a7" : "";
  if (type !== "error" && type !== "success" && text) {
    el.innerHTML = `
      <div class="spinner-container">
        <span class="spinner" aria-hidden="true"></span>
        <span>${escapeHtml(text)}</span>
      </div>
    `;
  } else {
    el.textContent = text;
  }
}

function runShopeeLinkExportJob(items, { timeoutMs, onStage, isCancelled }) {
  const jobId = crypto.randomUUID();
  const key = `shopeeLinkJob:${jobId}`;
  let timer;
  let onStorageChanged;
  let onTabRemoved;
  let targetTabId = null;
  let settled = false;

  const cleanup = () => {
    clearTimeout(timer);
    if (onStorageChanged) chrome.storage.onChanged.removeListener(onStorageChanged);
    if (onTabRemoved) chrome.tabs.onRemoved.removeListener(onTabRemoved);
    chrome.storage.local.remove(key).catch(() => {});
  };

  return new Promise(async (resolve, reject) => {
    const finishOk = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    onStorageChanged = (changes, area) => {
      if (area !== "local" || !changes[key]) return;
      const data = changes[key].newValue;
      if (!data) return;
      if (data.stage && typeof onStage === "function") {
        onStage(data.stage);
      }
      if (data.done && data.result) {
        if (data.result.ok) finishOk(data.result);
        else finishErr(new Error(data.result.error || "Export CSV จาก Shopee Affiliate ไม่สำเร็จ"));
      }
    };

    onTabRemoved = (removedTabId) => {
      if (targetTabId != null && removedTabId === targetTabId) {
        finishErr(new Error("แท็บ Shopee Affiliate ถูกปิดก่อน Export CSV เสร็จ"));
      }
    };

    chrome.storage.onChanged.addListener(onStorageChanged);
    chrome.tabs.onRemoved.addListener(onTabRemoved);
    timer = setTimeout(() => {
      finishErr(new Error("ค้นหาและ Export CSV บน Shopee Affiliate นานเกินกำหนด — ลองรีเฟรชแท็บ affiliate.shopee.co.th แล้วลองใหม่"));
    }, timeoutMs);

    try {
      const startRes = await sendRuntimeMessageWithTimeout(
        { type: "SHOPEE_EXPORT_LINKS", payload: { jobId, items } },
        25000,
        "ไม่สามารถเชื่อมต่อแท็บ Shopee Affiliate ได้ — ลองรีเฟรชหน้า affiliate.shopee.co.th แล้วลองใหม่"
      );
      if (isCancelled?.()) {
        finishErr(new Error("ยกเลิกการดึงสินค้าจากลิงก์แล้ว"));
        return;
      }
      if (!startRes?.ok || !startRes?.started) {
        finishErr(new Error(startRes?.error || "เริ่ม Export CSV บน Shopee Affiliate ไม่สำเร็จ"));
        return;
      }
      targetTabId = startRes.tabId ?? null;

      // เช็คเผื่อ job เสร็จเร็วมากก่อน startRes จะกลับมา
      const existing = await chrome.storage.local.get(key);
      const saved = existing[key];
      if (saved?.done && saved.result) {
        if (saved.result.ok) finishOk(saved.result);
        else finishErr(new Error(saved.result.error || "Export CSV จาก Shopee Affiliate ไม่สำเร็จ"));
      }
    } catch (err) {
      finishErr(err);
    }
  });
}

function sendRuntimeMessageWithTimeout(message, timeoutMs, timeoutLabel = "หมดเวลารอการตอบกลับ") {
  let timer;
  return Promise.race([
    chrome.runtime.sendMessage(message).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(timeoutLabel)), timeoutMs);
    })
  ]);
}

async function importShopeeLink(form) {
  const input = form.elements.namedItem("productUrl");
  const button = form.querySelector("button[type=submit]");
  if (button.disabled) return;

  const rawText = input.value.trim();
  const { links, invalidLines } = extractShopeeLinks(rawText);
  if (!links.length) {
    setShopeeLinkStatus("ใส่ลิงก์สินค้า Shopee อย่างน้อย 1 ลิงก์ (เช่น https://shopee.co.th/product/... หรือ https://s.shopee.co.th/...)", "error");
    return;
  }

  const MAX_LINKS = 100;
  const targetLinks = links.slice(0, MAX_LINKS);
  const capped = links.length > MAX_LINKS;

  let cancelled = false;
  const onCancel = () => {
    cancelled = true;
    hideLoadingOverlay();
    input.readOnly = false;
    button.disabled = false;
    setShopeeLinkStatus("ยกเลิกการดึงสินค้าจากลิงก์แล้ว", "error");
  };

  button.disabled = true;
  input.readOnly = true;
  setShopeeLinkStatus(`กำลังตรวจสอบการล็อกอิน Shopee Affiliate (${targetLinks.length} ลิงก์)…`);
  showLoadingOverlay(`กำลังตรวจสอบการล็อกอิน Shopee Affiliate (${targetLinks.length} ลิงก์)…`, { onCancel });
  helpers.logActivity?.(`ดึงสินค้า Shopee จากลิงก์: ${targetLinks.length} ลิงก์`);

  try {
    // 1) เช็คการล็อกอิน Shopee Affiliate ก่อนเริ่มดึงรูป จะได้รู้ทันทีถ้ายังไม่ได้ล็อกอิน
    const loginCheck = await sendRuntimeMessageWithTimeout(
      { type: "SHOPEE_CHECK_AFFILIATE_LOGIN" },
      25000,
      "เปิดหน้า Shopee Affiliate ช้าเกินกำหนด — ลองเช็คอินเทอร์เน็ตหรือเปิด affiliate.shopee.co.th แล้วลองใหม่"
    );
    if (cancelled) return;
    if (!loginCheck?.ok) {
      throw new Error(loginCheck?.error || "ยังไม่ได้ล็อกอิน Shopee Affiliate — ล็อกอินในแท็บที่เปิดแล้วลองใหม่");
    }

    // 2) เปิดหน้าสินค้า Shopee ทีละลิงก์ เพื่อแตก short link + ดึงชื่อ/ราคา/รูปแกลเลอรีจริง
    const scrapedItems = [];
    const seenProductIds = new Set();
    let blockedCount = 0;

    for (let i = 0; i < targetLinks.length; i++) {
      if (cancelled) return;
      const link = targetLinks[i];
      const progressText = `กำลังดึงข้อมูลและรูปสินค้า ${i + 1}/${targetLinks.length}…`;
      setShopeeLinkStatus(progressText);
      showLoadingOverlay(progressText, { onCancel });

      let response = null;
      try {
        response = await sendRuntimeMessageWithTimeout(
          { type: "SHOPEE_IMPORT_PRODUCT", payload: { productUrl: link.normalizedUrl } },
          25000,
          `ดึงข้อมูลสินค้าลิงก์ที่ ${i + 1} หมดเวลา`
        );
        let captchaAttempts = 0;
        while (!cancelled && response?.ok && response.blocked && captchaAttempts < 2) {
          captchaAttempts++;
          await showCaptchaPrompt(
            `⚠️ ตรวจพบหน้ายืนยันตัวตน (Captcha/Login) ของ Shopee (${i + 1}/${targetLinks.length})!\n` +
            `กรุณาไปที่แท็บหน้าต่าง Shopee ที่เด้งขึ้นมา แล้วกดยืนยันตัวตนให้ผ่าน\n` +
            `จากนั้นกลับมากดปุ่มด้านล่างเพื่อดึงสินค้านี้ต่อ`,
            { onCancel }
          );
          if (cancelled) return;
          response = await sendRuntimeMessageWithTimeout(
            { type: "SHOPEE_IMPORT_PRODUCT", payload: { productUrl: link.normalizedUrl, retryTabId: response.retryTabId } },
            25000,
            `ดึงข้อมูลสินค้าลิงก์ที่ ${i + 1} หลังยืนยันตัวตนหมดเวลา`
          );
        }
      } catch (err) {
        response = { ok: false, error: err?.message || String(err) };
      }

      if (cancelled) return;
      if (response?.ok && response.product) {
        const prod = response.product;
        const pid = String(prod.productId || link.productId || "");
        if (pid && seenProductIds.has(pid)) continue;
        if (pid) seenProductIds.add(pid);
        scrapedItems.push({
          ...prod,
          productId: pid,
          product_id: pid,
          canonicalUrl: prod.canonicalUrl || link.canonicalUrl || prod.productUrl || link.normalizedUrl,
          productUrl: prod.productUrl || link.canonicalUrl || link.normalizedUrl,
          offerUrl: prod.offerUrl || (link.isShort ? link.rawUrl : "")
        });
      } else {
        if (response?.blocked) blockedCount++;
        const fallbackPid = String(response?.resolvedProductId || link.productId || "");
        const fallbackCanonical = response?.resolvedCanonicalUrl || link.canonicalUrl || "";
        // ถ้าดึงหน้าสินค้าไม่ได้ (เช่น โดน captcha/timeout) แต่มี productId/canonicalUrl อยู่แล้ว
        // ยังส่งไปให้ Shopee Affiliate ค้นหา + Export CSV ต่อได้
        if (fallbackPid || fallbackCanonical) {
          if (fallbackPid && seenProductIds.has(fallbackPid)) continue;
          if (fallbackPid) seenProductIds.add(fallbackPid);
          scrapedItems.push({
            productId: fallbackPid,
            product_id: fallbackPid,
            name: "",
            price: null,
            currency: "THB",
            displayImageUrl: "",
            imageUrls: [],
            canonicalUrl: fallbackCanonical || link.normalizedUrl,
            productUrl: fallbackCanonical || link.normalizedUrl,
            offerUrl: link.isShort ? link.rawUrl : "",
            stockCount: "99",
            source: "shopee"
          });
        }
      }
    }

    if (cancelled) return;
    if (!scrapedItems.length) {
      throw new Error("ไม่สามารถดึงข้อมูลจากลิงก์ Shopee ที่ระบุได้ กรุณาตรวจสอบลิงก์หรือลองใหม่อีกครั้ง");
    }

    // 3) ค้นหาและ Export CSV ผ่าน Shopee Affiliate (affiliate.shopee.co.th)
    const affText = `กำลังค้นหาและ Export CSV บน Shopee Affiliate (${scrapedItems.length} รายการ)…`;
    setShopeeLinkStatus(affText);
    showLoadingOverlay(affText, { onCancel });
    helpers.logActivity?.(`Shopee Affiliate: กำลัง Export CSV จาก ${scrapedItems.length} ลิงก์`);

    const exportTimeoutMs = Math.max(60000, scrapedItems.length * 25000);
    const exportRes = await runShopeeLinkExportJob(
      scrapedItems.map((item) => ({
        productId: item.productId,
        canonicalUrl: item.canonicalUrl || item.productUrl,
        productUrl: item.productUrl,
        name: item.name
      })),
      {
        timeoutMs: exportTimeoutMs,
        isCancelled: () => cancelled,
        onStage: (stage) => {
          if (cancelled) return;
          setShopeeLinkStatus(stage);
          showLoadingOverlay(stage, { onCancel });
        }
      }
    );
    if (cancelled) return;
    if (!exportRes?.ok) {
      throw new Error(exportRes?.error || "Export CSV จาก Shopee Affiliate ไม่สำเร็จ");
    }

    // 4) ผสานข้อมูลจาก Affiliate card (ค่าคอมฯ, ยอดขาย, รูป/ชื่อ fallback) เข้ากับรูปแกลเลอรีที่ดึงมา
    const affById = new Map();
    for (const affProduct of (exportRes.products || [])) {
      if (affProduct?.productId) {
        affById.set(String(affProduct.productId), affProduct);
      }
    }

    const builtProducts = scrapedItems.map((item) => {
      const aff = affById.get(String(item.productId || "")) || null;
      const images = (item.imageUrls && item.imageUrls.length > 0)
        ? item.imageUrls
        : (aff?.imageUrls || []);
      const name = item.name || aff?.name || `Shopee #${item.productId}`;
      const price = item.price != null && item.price !== "" ? item.price : (aff?.price ?? null);
      return {
        ...aff,
        ...item,
        productId: String(item.productId || aff?.productId || ""),
        product_id: String(item.productId || aff?.productId || ""),
        name,
        originalName: name,
        price,
        currency: item.currency || aff?.currency || "THB",
        displayImageUrl: images[0] || aff?.displayImageUrl || "",
        flowImageUrl: images[0] || aff?.displayImageUrl || "",
        imageUrls: images,
        productUrl: item.canonicalUrl || item.productUrl || aff?.productUrl || "",
        offerUrl: item.offerUrl || aff?.offerUrl || "",
        commission: item.commission || aff?.commission || "",
        commissionRate: aff?.commissionRate || item.commissionRate || "",
        salesCount: aff?.salesCount || item.salesCount || "",
        stockCount: item.stockCount ?? "99",
        source: "shopee"
      };
    }).filter((p) => p.productId || p.name);

    await collectAffiliateLinks(builtProducts, () => cancelled);
    if (cancelled) return;
    const newIds = new Set(builtProducts.map((p) => p.productId).filter(Boolean));
    const mergedList = [
      ...builtProducts.map((product) => {
        const previous = shopeeProducts.find((item) => item.productId && item.productId === product.productId);
        return previous ? { ...previous, ...product } : product;
      }),
      ...shopeeProducts.filter((item) => !newIds.has(item.productId))
    ];
    shopeeProducts = mergedList;

    if (activeSource === "shopee") {
      currentPage = 1;
      const searchEl = document.querySelector("#product-search");
      const sortEl = document.querySelector("#product-sort");
      if (searchEl) searchEl.value = "";
      if (sortEl) sortEl.value = "newest";
      renderProducts();
      document.querySelector("#product-list-section")?.scrollIntoView({ block: "start" });
    }

    form.reset();

    const exportedCount = exportRes.ticked || 0;
    const notFoundCount = (exportRes.notFound || []).length;
    const notes = [];
    if (exportRes.csvDownloaded) {
      notes.push(exportRes.csvFilename
        ? `Export CSV รวมแล้ว (${exportRes.csvFilename})`
        : `Export CSV แล้ว ${exportedCount} รายการ`);
    } else if (exportedCount === 0) {
      notes.push("ไม่พบสินค้าใน Shopee Affiliate จึงไม่ได้ดาวน์โหลด CSV");
    }
    if (notFoundCount > 0 && exportedCount > 0) {
      notes.push(`ไม่พบใน Affiliate ${notFoundCount} ลิงก์`);
    }
    if (blockedCount > 0) {
      notes.push(`ติด Captcha ดึงรูปไม่ได้ ${blockedCount} ลิงก์`);
    }
    if (invalidLines.length > 0) {
      notes.push(`ข้ามข้อความที่ไม่ใช่ลิงก์ ${invalidLines.length} บรรทัด`);
    }
    if (capped) {
      notes.push("จำกัดสูงสุด 100 ลิงก์/ครั้ง");
    }

    const summary = `เพิ่มสินค้า ${builtProducts.length} รายการแล้ว` + (notes.length ? ` — ${notes.join(" · ")}` : "");
    setShopeeLinkStatus(summary, exportRes.csvDownloaded ? "success" : "error");
    helpers.logActivity?.(`Shopee ลิงก์: ${summary}`, exportRes.csvDownloaded ? "success" : "warn");
  } catch (error) {
    if (!cancelled) {
      setShopeeLinkStatus(error.message, "error");
      helpers.logActivity?.(`ดึง Shopee จากลิงก์ไม่สำเร็จ: ${error.message}`, "error");
    }
  } finally {
    input.readOnly = false;
    button.disabled = false;
    hideLoadingOverlay();
  }
}

/**
 * @description อ่านไฟล์ CSV → ตัดคำ → ไล่เปิดลิงก์สินค้าดึงรูปจริง → ทำรายการ → หน้าวิดีโอ
 */
async function importShopeeCsv(file) {
  const btn = document.querySelector("#shopee-csv-btn");
  const setProg = (t, type) => {
    const el = document.querySelector("#shopee-csv-progress");
    if (!el) return;
    el.style.color = type === "error" ? "#e23" : type === "success" ? "#1a7" : "";
    if (type !== "error" && type !== "success" && t) {
      el.innerHTML = `
        <div class="spinner-container">
          <span class="spinner" aria-hidden="true"></span>
          <span>${escapeHtml(t)}</span>
        </div>
      `;
      showLoadingOverlay(t);
    } else {
      el.textContent = t;
      if (type === "success" || type === "error") {
        hideLoadingOverlay();
      }
    }
  };

  try {
    if (btn) btn.disabled = true;
    const text = await file.text();
    const rows = parseShopeeCsv(text);
    if (!rows.length) throw new Error("ไฟล์ว่างหรืออ่านไม่ออก");

    setProg(`พบ ${rows.length} สินค้า — เริ่มดึงรูป...`);
    helpers.logActivity?.(`อ่าน CSV: ${rows.length} สินค้า`);

    const built = [];
    let blocked = 0;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      setProg(`กำลังดึงรูป ${i + 1}/${rows.length}: ${row.name.slice(0, 24)}...`);
      let images = [];
      if (row.productUrl) {
        let res = await chrome.runtime.sendMessage({ type: "SHOPEE_FETCH_IMAGES", payload: { productUrl: row.productUrl } });
        if (res?.ok && res.blocked) {
          await showCaptchaPrompt(`⚠️ ตรวจพบหน้ายืนยันตัวตน (Captcha) ของ Shopee!\nกรุณาไปที่แท็บหน้าต่าง Shopee ที่เด้งขึ้นมา แล้วกดยืนยันตัวตนให้ผ่าน\nจากนั้นกลับมากดปุ่มด้านล่างเพื่อดึงรูปภาพของสินค้านี้ใหม่อีกครั้ง`);
          res = await chrome.runtime.sendMessage({ type: "SHOPEE_FETCH_IMAGES", payload: { productUrl: row.productUrl } });
        }
        if (res?.ok) {
          images = res.images || [];
          if (res.blocked) blocked++;
        }
      }
      built.push({
        productId: row.productId,
        name: row.name,
        price: row.price,
        currency: "THB",
        displayImageUrl: images[0] || "",
        imageUrls: images,                 // หลายรูป → image picker ใช้งานได้
        productUrl: row.productUrl || row.offerUrl,
        offerUrl: row.offerUrl || "",
        shopName: row.shopName,
        commission: row.commission,
        commissionRate: "",
        salesCount: row.salesCount,
        stockCount: "99",
        source: "shopee"
      });
    }
    await chrome.runtime.sendMessage({ type: "SHOPEE_CLOSE_SCRAPE_TAB" });

    // แสดงเป็นรายการ (เหมือน TikTok) — เลือกรูป/เลือกสินค้า แล้วกดสร้างวิดีโอเอง
    await collectAffiliateLinks(built);
    replaceShopeeProducts(built);
    const blockNote = blocked ? ` (${blocked} ชิ้นโดน Shopee กัน captcha ดึงรูปไม่ได้)` : "";
    setProg(`ทำรายการ ${built.length} ชิ้นแล้ว — เลือกรูป/สินค้าแล้วกดสร้างวิดีโอ${blockNote}`, "success");
    helpers.logActivity?.(`CSV → รายการ ${built.length} ชิ้น${blockNote}`, "success");
  } catch (error) {
    setProg(error.message, "error");
    helpers.logActivity?.(`อ่าน CSV ไม่สำเร็จ: ${error.message}`, "error");
  } finally {
    if (btn) btn.disabled = false;
    hideLoadingOverlay();
  }
}

/**
 * @description ตัดคำ CSV ของ Shopee (รองรับ field มี comma ในเครื่องหมายคำพูด)
 * คอลัมน์: รหัสสินค้า,ชื่อสินค้า,ราคา,ขาย,ชื่อร้านค้า,อัตราค่าคอมมิชชัน,คอมมิชชัน,ลิงก์สินค้า,ลิงก์ข้อเสนอ
 */
function parseShopeeCsv(text) {
  const [fields, ...lines] = parseCsvRecords(text);
  if (!fields) return [];
  const header = fields.map(h => h.trim());
  const idx = (name) => header.findIndex((h) => h.includes(name));
  const col = {
    id: idx("รหัสสินค้า"),
    name: idx("ชื่อสินค้า") >= 0 ? idx("ชื่อสินค้า") : idx("caption"),
    price: idx("ราคา"),
    shop: idx("ชื่อร้าน"),
    comm: idx("คอมมิชชัน"),
    link: idx("ลิงก์สินค้า") >= 0 ? idx("ลิงก์สินค้า") : idx("product_links"),
    offer: idx("ลิงก์ข้อเสนอ") >= 0 ? idx("ลิงก์ข้อเสนอ") : idx("affiliate_link"),
    sales: idx("ขาย")
  };

  return lines.map((c) => {
    const get = (i) => (i >= 0 ? (c[i] || "").trim() : "");
    return {
      productId: get(col.id) || extractShopeeIds(parseShopeeUrl(get(col.link))).productId,
      name: get(col.name),
      price: get(col.price).replace(/[^\d.]/g, ""),
      shopName: get(col.shop),
      commission: get(col.comm),
      productUrl: get(col.link),
      offerUrl: get(col.offer),
      salesCount: get(col.sales)
    };
  }).filter((r) => r.productUrl || r.productId);
}

async function runShopeePull() {
  const keyword = document.querySelector("#shopee-keyword")?.value.trim() || "";
  const count = parseInt(document.querySelector("#shopee-count")?.value, 10);
  const minCommRaw = document.querySelector("#shopee-min-comm")?.value.trim() || "";
  const minCommission = minCommRaw === "" ? 0 : Math.max(0, parseFloat(minCommRaw) || 0);
  const minSalesRaw = document.querySelector("#shopee-min-sales")?.value.trim() || "";
  const minSales = minSalesRaw === "" ? 0 : Math.max(0, parseInt(minSalesRaw, 10) || 0);
  const sortBy = document.querySelector("#shopee-sort")?.value || "ความเกี่ยวข้อง";
  const pullBtn = document.querySelector("#shopee-pull");

  if (!keyword) return setShopeeStatus("กรอกคำค้นหาก่อน", "error");
  if (!Number.isInteger(count) || count < 1) return setShopeeStatus("จำนวนต้องเป็นเลขจำนวนเต็มมากกว่า 0", "error");

  if (pullBtn) pullBtn.disabled = true;
  const commNote = minCommission > 0 ? ` คอม ≥${minCommission}%` : "";
  const salesNote = minSales > 0 ? ` ขาย ≥${minSales}ชิ้น` : "";
  setShopeeStatus(`กำลังเปิด Shopee และดึง ${count} ชิ้น...${commNote}${salesNote}`);
  showLoadingOverlay(`กำลังเปิด Shopee และดึง ${count} ชิ้น...${commNote}${salesNote}`);
  helpers.logActivity?.(`ดึง Shopee: "${keyword}" จำนวน ${count}${commNote}${salesNote} เรียงลำดับ: ${sortBy}`);

  try {
    // mode "both": ติ๊ก → Export CSV (trusted click) + คืนข้อมูลสินค้ามาทำวิดีโอ
    const response = await chrome.runtime.sendMessage({
      type: "PULL_SHOPEE_PRODUCTS",
      payload: { keyword, count, mode: "both", minCommission, minSales, sortBy }
    });
    if (!response?.ok) throw new Error(response?.error || "ดึงสินค้า Shopee ไม่สำเร็จ");
    let capNote = response.capped ? " (Shopee จำกัด 100 ชิ้น/ครั้ง)" : "";
    const filterNotes = [];
    if (minCommission > 0) filterNotes.push(`คอม ≥${minCommission}%`);
    if (minSales > 0) filterNotes.push(`ขาย ≥${minSales} ชิ้น`);
    if (filterNotes.length > 0 && (response.ticked ?? 0) < count) {
      capNote += ` (${filterNotes.join(" และ ")} มีแค่ ${response.ticked ?? 0} ชิ้น)`;
    }

    const items = (response.products || []).filter((p) => p.productId || p.name);
    if (!items.length) {
      setShopeeStatus(`ไม่พบข้อมูลสินค้าที่ดึงมาได้${capNote}`, "error");
      return;
    }

    setShopeeStatus(`พบ ${items.length} สินค้า — เริ่มดึงรูปภาพของแต่ละสินค้า...`);
    showLoadingOverlay(`พบ ${items.length} สินค้า — เริ่มดึงรูปภาพของแต่ละสินค้า...`);
    helpers.logActivity?.(`ดึง Shopee: พบ ${items.length} สินค้า — กำลังดึงรูปภาพเข้าระบบ`);

    const built = [];
    let blocked = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      setShopeeStatus(`กำลังดึงรูป ${i + 1}/${items.length}: ${item.name.slice(0, 24)}...`);
      showLoadingOverlay(`กำลังดึงรูป ${i + 1}/${items.length}:\n${item.name.slice(0, 32)}...`);
      
      let images = [];
      let consumerUrl = item.productUrl;
      if (item.productUrl) {
        let res = await chrome.runtime.sendMessage({
          type: "SHOPEE_FETCH_IMAGES",
          payload: { productUrl: item.productUrl }
        });
        if (res?.ok && res.blocked) {
          await showCaptchaPrompt(`⚠️ ตรวจพบหน้ายืนยันตัวตน (Captcha) ของ Shopee!\nกรุณาไปที่แท็บหน้าต่าง Shopee ที่เด้งขึ้นมา แล้วกดยืนยันตัวตนให้ผ่าน\nจากนั้นกลับมากดปุ่มด้านล่างเพื่อดึงรูปภาพของสินค้านี้ใหม่อีกครั้ง`);
          res = await chrome.runtime.sendMessage({
            type: "SHOPEE_FETCH_IMAGES",
            payload: { productUrl: item.productUrl }
          });
        }
        if (res?.ok) {
          images = res.images || [];
          if (res.consumerUrl) {
            consumerUrl = res.consumerUrl;
          }
          if (res.blocked) blocked++;
        }
      }
      
      const finalImages = images.length > 0 ? images : (item.imageUrls || []);
      built.push({
        ...item,
        displayImageUrl: finalImages[0] || item.displayImageUrl || "",
        imageUrls: finalImages,
        productUrl: consumerUrl // เก็บลิงก์สินค้าจริง (ฝั่งผู้บริโภค)
      });
    }

    await chrome.runtime.sendMessage({ type: "SHOPEE_CLOSE_SCRAPE_TAB" });

    await collectAffiliateLinks(built);
    replaceShopeeProducts(built);

    const blockNote = blocked ? ` (${blocked} ชิ้นโดน captcha ดึงรูปไม่ได้)` : "";
    setShopeeStatus(`ดึงสินค้า ${built.length} ชิ้นเข้ามาในรายการแล้ว — เลือกรูป/สินค้าแล้วกดสร้างวิดีโอ${blockNote}${capNote}`, "success");
    helpers.logActivity?.(`Shopee: ดึงสินค้า ${built.length} ชิ้นเข้ารายการสำเร็จ${blockNote}`, "success");
  } catch (error) {
    setShopeeStatus(error.message, "error");
    helpers.logActivity?.(`Shopee ไม่สำเร็จ: ${error.message}`, "error");
  } finally {
    if (pullBtn) pullBtn.disabled = false;
    hideLoadingOverlay();
  }
}

async function collectAffiliateLinks(items, cancelled = () => false) {
  await restoreFacebookOffers(items, chrome.storage.local);
  for (const product of items) {
    if (cancelled()) return;
    if (/^https:\/\/s\.shopee\.co\.th\/[\w-]+$/i.test(product.offerUrl) || !product.productId) continue;
    try {
      await ensureFacebookOffer(product);
    } catch (error) {
      helpers.logActivity?.("Shopee " + product.productId + ": " + error.message, "warn");
      if (error.message.includes("ล็อกอิน")) break;
    }
  }
}

function replaceShopeeProducts(items) {
  shopeeProducts = items;
  if (activeSource !== "shopee") return;
  selectedIds.clear();
  currentPage = 1;
  renderProducts();
}

function showLoadingOverlay(text, { onCancel } = {}) {
  const overlay = document.querySelector("#loading-overlay");
  const txtEl = document.querySelector("#loading-overlay-text");
  const spinner = document.querySelector("#loading-overlay-spinner");
  const btn = document.querySelector("#loading-overlay-btn");
  const cancelBtn = document.querySelector("#loading-overlay-cancel");
  if (overlay) {
    if (txtEl) txtEl.textContent = text || "กำลังดำเนินการ...";
    if (spinner) spinner.style.display = "";
    if (btn) btn.style.display = "none";
    if (cancelBtn) {
      if (typeof onCancel === "function") {
        cancelBtn.style.display = "block";
        cancelBtn.onclick = () => onCancel();
      } else {
        cancelBtn.style.display = "none";
        cancelBtn.onclick = null;
      }
    }
    overlay.hidden = false;
  }
}

function hideLoadingOverlay() {
  const overlay = document.querySelector("#loading-overlay");
  const btn = document.querySelector("#loading-overlay-btn");
  const cancelBtn = document.querySelector("#loading-overlay-cancel");
  const spinner = document.querySelector("#loading-overlay-spinner");
  if (overlay) overlay.hidden = true;
  if (btn) btn.style.display = "none";
  if (cancelBtn) {
    cancelBtn.style.display = "none";
    cancelBtn.onclick = null;
  }
  if (spinner) spinner.style.display = "";
}

function showCaptchaPrompt(message, { onCancel } = {}) {
  return new Promise((resolve) => {
    const overlay = document.querySelector("#loading-overlay");
    const txtEl = document.querySelector("#loading-overlay-text");
    const spinner = document.querySelector("#loading-overlay-spinner");
    const btn = document.querySelector("#loading-overlay-btn");
    const cancelBtn = document.querySelector("#loading-overlay-cancel");
    
    if (overlay) overlay.hidden = false;
    if (txtEl) txtEl.textContent = message;
    if (spinner) spinner.style.display = "none";
    
    if (cancelBtn) {
      if (typeof onCancel === "function") {
        cancelBtn.style.display = "block";
        cancelBtn.onclick = () => {
          onCancel();
          resolve();
        };
      } else {
        cancelBtn.style.display = "none";
        cancelBtn.onclick = null;
      }
    }

    if (btn) {
      btn.style.display = "block";
      btn.onclick = () => {
        btn.style.display = "none";
        if (spinner) spinner.style.display = "";
        resolve();
      };
    } else {
      setTimeout(resolve, 5000);
    }
  });
}

function setShopeeStatus(text, type) {
  const el = document.querySelector("#shopee-status");
  if (!el) return;
  el.style.color = type === "error" ? "#e23" : type === "success" ? "#1a7" : "";
  if (type !== "error" && type !== "success" && text) {
    el.innerHTML = `
      <div class="spinner-container">
        <span class="spinner" aria-hidden="true"></span>
        <span>${escapeHtml(text)}</span>
      </div>
    `;
  } else {
    el.textContent = text;
  }
}

/**
 * @description ผูก event ของ toolbar และปุ่ม auth
 */
function bindProductEvents() {
  const connectBtn = document.querySelector("#connect-tiktok");
  if (connectBtn) {
    connectBtn.addEventListener("click", async () => {
      try {
        helpers.showStatus("กำลังดึงสินค้าจาก TikTok Studio...", "success");
        await loadProducts({ reset: true });
      } catch (error) {
        helpers.showStatus(error.message, "error");
      }
    });
  }

  document.querySelector("#refresh-products")?.addEventListener("click", () => loadProducts({ reset: true }));
  document.querySelector("#load-more-products")?.addEventListener("click", () => loadProducts({ reset: false }));
  document.querySelector("#load-all-products")?.addEventListener("click", () => loadAllProducts());
  document.querySelector("#product-search")?.addEventListener("input", () => { currentPage = 1; renderProducts(); });
  document.querySelector("#product-sort")?.addEventListener("change", () => { currentPage = 1; renderProducts(); });

  document.querySelector("#select-page-products")?.addEventListener("change", (e) => {
    const isChecked = e.target.checked;
    const query = document.querySelector("#product-search")?.value.trim().toLowerCase() || "";
    const sortBy = document.querySelector("#product-sort")?.value || "newest";
    const filtered = getSourceProducts()
      .filter((p) => p.name.toLowerCase().includes(query))
      .sort((a, b) => sortProducts(a, b, sortBy));
    
    const startIdx = (currentPage - 1) * ITEMS_PER_PAGE;
    const paginated = filtered.slice(startIdx, startIdx + ITEMS_PER_PAGE);

    if (isChecked) {
      paginated.forEach(p => selectedIds.add(p.productId));
    } else {
      paginated.forEach(p => selectedIds.delete(p.productId));
    }
    renderProducts();
  });

  document.querySelector("#select-all-products")?.addEventListener("change", (e) => {
    const isChecked = e.target.checked;
    const query = document.querySelector("#product-search")?.value.trim().toLowerCase() || "";
    const visibleProducts = getSourceProducts().filter((p) => p.name.toLowerCase().includes(query));
    
    if (isChecked) {
      visibleProducts.forEach(p => selectedIds.add(p.productId));
    } else {
      visibleProducts.forEach(p => selectedIds.delete(p.productId));
    }
    renderProducts();
  });

  document.querySelector("#clear-all-products")?.addEventListener("click", () => {
    selectedIds.clear();
    const selectAll = document.querySelector("#select-all-products");
    if (selectAll) selectAll.checked = false;
    const selectPage = document.querySelector("#select-page-products");
    if (selectPage) selectPage.checked = false;
    renderProducts();
  });

  document.querySelector("#download-batch-images")?.addEventListener("click", async () => {
    if (selectedIds.size === 0) return;
    const selectedProducts = getSourceProducts().filter(p => selectedIds.has(p.productId));
    
    helpers.showStatus(`เริ่มดาวน์โหลดรูปภาพสำหรับ ${selectedProducts.length} สินค้า...`, "success");
    helpers.logActivity?.(`เริ่มดาวน์โหลดรูปภาพสำหรับ ${selectedProducts.length} สินค้า`, "info");
    
    const dateTimeStr = getFormattedDateTime();
    let totalImages = 0;
    let successProducts = 0;
    for (const product of selectedProducts) {
      let urlsToDownload = [];
      if (Array.isArray(product.selectedImageUrls) && product.selectedImageUrls.length > 0) {
        urlsToDownload = product.selectedImageUrls;
      } else if (Array.isArray(product.imageUrls) && product.imageUrls.length > 0) {
        urlsToDownload = product.imageUrls;
      } else if (product.displayImageUrl) {
        urlsToDownload = [product.displayImageUrl];
      }
      urlsToDownload = [...new Set(urlsToDownload.filter(Boolean))].map(url => url.startsWith("//") ? "https:" + url : url);
      
      const sanitizedName = sanitizeFolderName(product.name || product.productId);
      let successCount = 0;
      for (let i = 0; i < urlsToDownload.length; i++) {
        const url = urlsToDownload[i];
        const ext = getExtensionFromUrl(url);
        const filename = `aivideoshop/download_${dateTimeStr}/${sanitizedName}_${i + 1}${ext}`;
        
        const res = await chrome.runtime.sendMessage({
          type: "DOWNLOAD_FILE",
          payload: {
            url: url,
            filename: filename,
            conflictAction: "uniquify"
          }
        });
        if (res?.ok) {
          successCount++;
          totalImages++;
        }
        await new Promise(r => setTimeout(r, 50));
      }
      if (successCount > 0) {
        successProducts++;
      }
    }
    
    helpers.showStatus(`ดาวน์โหลดรูปภาพสำเร็จ ${totalImages} รูป ของ ${successProducts}/${selectedProducts.length} สินค้า`, "success");
    helpers.logActivity?.(`ดาวน์โหลดรูปภาพสำเร็จรวม ${totalImages} รูปภาพ ของสินค้า ${successProducts} รายการ`, "success");
  });

  document.querySelector("#create-batch-videos")?.addEventListener("click", async () => {
    if (selectedIds.size === 0) return;
    const selectedArray = getSourceProducts()
      .filter(p => selectedIds.has(p.productId))
      .map(buildSelectedProductPayload);
    const stored = await chrome.storage.local.get("creatorState");
    const creatorState = stored.creatorState || {};
    await chrome.storage.local.set({
      selectedProduct: selectedArray[0],
      productQueue: selectedArray,
      activeTab: "video",
      creatorState
    });
    helpers.logActivity?.(`เลือกสินค้าเพื่อสร้างวิดีโอ ${selectedArray.length} รายการ`, "success");
    helpers.showStatus("ส่งสินค้าไปหน้า สร้างวิดีโอ แล้ว", "success");
    await helpers.switchTab("video");
  });
}

/**
 * @description ดึงสินค้า TikTok ผ่าน background/module และแสดง error ที่เป็นมิตร
 * @param {object} options - reset/silent
 */
async function loadProducts({ reset = false, silent = false } = {}) {
  if (activeSource !== "tiktok") return;
  const list = document.querySelector("#product-list");
  const loadMore = document.querySelector("#load-more-products");
  const loadAll = document.querySelector("#load-all-products");

  if (reset) {
    tiktokProducts = [];
    nextPageToken = "";
    currentPage = 1;
    selectedIds.clear();
    updateBatchUI();
  }

  if (list) list.innerHTML = skeletonMarkup();
  if (loadMore) loadMore.hidden = true;
  if (loadAll) loadAll.hidden = true;
  if (!silent) {
    helpers.logActivity?.(reset ? "เริ่มดึงสินค้า TikTok ใหม่" : "กำลังโหลดสินค้าเพิ่ม");
  }

  try {
    const response = await chrome.runtime.sendMessage({
      type: "FETCH_PRODUCTS",
      payload: { pageToken: nextPageToken, pageSize: 100 }
    });
    if (!response?.ok) throw new Error(response?.error || "ไม่สามารถดึงสินค้าได้");
    const result = response;
    tiktokProducts = reset ? result.products : [...tiktokProducts, ...result.products];
    nextPageToken = result.nextPageToken;
    await persistTikTokProductsCache();
    if (activeSource === "tiktok") renderProducts();
    if (loadMore) loadMore.hidden = !nextPageToken;
    if (loadAll) loadAll.hidden = !nextPageToken;

    if (result.products.length === 0) {
      const rawStr = JSON.stringify(result.rawData || {}).substring(0, 150);
      helpers.showStatus("ได้ 0 รายการ", "error");
      helpers.logActivity?.("Raw Data: " + rawStr, "error");
    } else {
      helpers.logActivity?.(`ดึงสินค้าได้ ${result.products.length} รายการ รวมทั้งหมด ${tiktokProducts.length} รายการ`, "success");
    }
  } catch (error) {
    if (!silent) helpers.showStatus(error.message, "error");
    helpers.logActivity?.(`ดึงสินค้าไม่สำเร็จ: ${error.message}`, "error");
    if (list && activeSource === "tiktok") list.innerHTML = `<div class="empty-state">ยังไม่มีสินค้าให้แสดง<br>เชื่อมต่อ TikTok หรือเพิ่ม Access Token ใน Options</div>`;
  }
}

async function loadAllProducts() {
  if (activeSource !== "tiktok") return;
  const loadMore = document.querySelector("#load-more-products");
  const loadAll = document.querySelector("#load-all-products");

  if (loadMore) loadMore.hidden = true;
  if (loadAll) loadAll.hidden = true;

  helpers.logActivity?.("เริ่มดึงสินค้าทั้งหมดจาก TikTok...");

  let pageCount = 0;
  try {
    while (nextPageToken) {
      pageCount++;
      helpers.showStatus(`กำลังดึงสินค้า TikTok หน้าที่ ${pageCount}... (ได้แล้ว ${tiktokProducts.length} ชิ้น)`, "info");
      const response = await chrome.runtime.sendMessage({
        type: "FETCH_PRODUCTS",
        payload: { pageToken: nextPageToken, pageSize: 100 }
      });
      if (!response?.ok) throw new Error(response?.error || "ไม่สามารถดึงสินค้าได้");
      tiktokProducts = [...tiktokProducts, ...response.products];
      nextPageToken = response.nextPageToken;
      await persistTikTokProductsCache();
      if (activeSource === "tiktok") renderProducts();
    }
    helpers.showStatus(`ดึงสินค้าเสร็จสิ้นทั้งหมด ${tiktokProducts.length} ชิ้น!`, "success");
    helpers.logActivity?.(`ดึงสินค้าทั้งหมดเรียบร้อยแล้ว: รวม ${tiktokProducts.length} รายการ`, "success");
  } catch (error) {
    helpers.showStatus(error.message, "error");
    helpers.logActivity?.(`ดึงสินค้าทั้งหมดไม่สำเร็จระหว่างทาง: ${error.message}`, "error");
  } finally {
    if (loadMore) loadMore.hidden = !nextPageToken;
    if (loadAll) loadAll.hidden = !nextPageToken;
  }
}

async function persistTikTokProductsCache() {
  await chrome.storage.local.set({
    tiktokProductsCache: {
      products: tiktokProducts,
      nextPageToken,
      savedAt: Date.now()
    }
  });
}

/**
 * @description render รายการสินค้าแบบ list พร้อม search/sort
 */
function renderProducts() {
  const list = document.querySelector("#product-list");
  if (!list) return;
  
  const query = document.querySelector("#product-search")?.value.trim().toLowerCase() || "";
  const sortBy = document.querySelector("#product-sort")?.value || "newest";

  const filtered = getSourceProducts()
    .filter((product) => product.name.toLowerCase().includes(query))
    .sort((a, b) => sortProducts(a, b, sortBy));

  const totalPages = Math.ceil(filtered.length / ITEMS_PER_PAGE);
  if (currentPage > totalPages) currentPage = Math.max(1, totalPages);

  const startIdx = (currentPage - 1) * ITEMS_PER_PAGE;
  const paginated = filtered.slice(startIdx, startIdx + ITEMS_PER_PAGE);

  if (!paginated.length) {
    list.innerHTML = `<div class="empty-state">ไม่พบสินค้า</div>`;
    updateBatchUI();
    renderPagination(0);
    return;
  }

  list.innerHTML = paginated.map(productMarkup).join("");
  
  list.querySelectorAll(".product-checkbox").forEach((cb) => {
    cb.addEventListener("change", (e) => {
      if (e.target.checked) selectedIds.add(e.target.dataset.id);
      else selectedIds.delete(e.target.dataset.id);
      
      const card = e.target.closest(".product-card");
      card?.classList.toggle("product-card--selected", e.target.checked);
      updateBatchUI();
    });
  });

  list.querySelectorAll("[data-pick-images]").forEach((img) => {
    img.addEventListener("click", (e) => {
      e.stopPropagation();
      const product = paginated.find((item) => item.productId === img.dataset.pickImages);
      if (product) openImagePicker(product);
    });
  });

  list.querySelectorAll("[data-download-images]").forEach((button) => {
    button.addEventListener("click", async (e) => {
      e.stopPropagation();
      const product = paginated.find((item) => item.productId === button.dataset.downloadImages);
      if (product) {
        await downloadProductImages(product);
      }
    });
  });

  list.querySelectorAll("[data-create-video]").forEach((button) => {
    button.addEventListener("click", async () => {
      const product = paginated.find((item) => item.productId === button.dataset.createVideo);
      await selectProduct(product);
    });
  });

  list.querySelectorAll("[data-go-post]").forEach((button) => {
    button.addEventListener("click", async (e) => {
      e.stopPropagation();
      const product = paginated.find((item) => item.productId === button.dataset.goPost);
      if (product) {
        await sendProductToPostTab(product);
      }
    });
  });

  list.querySelectorAll(".product-card__id").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = el.dataset.copyId;
      if (id) {
        navigator.clipboard.writeText(id).then(() => {
          helpers.showStatus(`คัดลอก ID: ${id} แล้ว`, "success");
        }).catch(() => {
          helpers.showStatus("คัดลอกล้มเหลว", "error");
        });
      }
    });
  });
  
  updateBatchUI();
  renderPagination(totalPages);
}

function renderPagination(totalPages) {
  const container = document.querySelector("#pagination-controls");
  if (!container) return;
  
  if (totalPages <= 1) {
    container.innerHTML = "";
    return;
  }
  
  let html = `<button class="pagination-button" data-page="${currentPage - 1}" ${currentPage === 1 ? 'disabled' : ''}>◀</button>`;
  const startPage = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
  const endPage = Math.min(totalPages, startPage + 4);

  if (startPage > 1) {
    html += `<button class="pagination-button" data-page="1">1</button>`;
    if (startPage > 2) html += `<span class="pagination-ellipsis">...</span>`;
  }
  
  for (let i = startPage; i <= endPage; i++) {
    html += `<button class="pagination-button ${i === currentPage ? 'pagination-button--active' : ''}" data-page="${i}">${i}</button>`;
  }

  if (endPage < totalPages) {
    if (endPage < totalPages - 1) html += `<span class="pagination-ellipsis">...</span>`;
    html += `<button class="pagination-button" data-page="${totalPages}">${totalPages}</button>`;
  }
  
  html += `<button class="pagination-button" data-page="${currentPage + 1}" ${currentPage === totalPages ? 'disabled' : ''}>▶</button>`;
  
  container.innerHTML = html;
  
  container.querySelectorAll(".pagination-button").forEach(btn => {
    btn.addEventListener("click", () => {
      const page = parseInt(btn.dataset.page);
      if (page >= 1 && page <= totalPages && page !== currentPage) {
        currentPage = page;
        renderProducts();
        document.querySelector("#tab-root").scrollTo({ top: 0 });
      }
    });
  });
}

function updateBatchUI() {
  const query = document.querySelector("#product-search")?.value.trim().toLowerCase() || "";
  const sortBy = document.querySelector("#product-sort")?.value || "newest";
  const filtered = getSourceProducts()
    .filter((p) => p.name.toLowerCase().includes(query))
    .sort((a, b) => sortProducts(a, b, sortBy));

  const startIdx = (currentPage - 1) * ITEMS_PER_PAGE;
  const paginated = filtered.slice(startIdx, startIdx + ITEMS_PER_PAGE);

  const selectPage = document.querySelector("#select-page-products");
  const selectAll = document.querySelector("#select-all-products");
  const batchBtn = document.querySelector("#create-batch-videos");
  const batchDownloadBtn = document.querySelector("#download-batch-images");
  
  if (selectPage) {
    selectPage.checked = paginated.length > 0 && paginated.every(p => selectedIds.has(p.productId));
  }
  if (selectAll) {
    selectAll.checked = filtered.length > 0 && filtered.every(p => selectedIds.has(p.productId));
  }
  if (batchBtn) {
    batchBtn.textContent = `สร้างวิดีโอ (${selectedIds.size})`;
    batchBtn.disabled = selectedIds.size === 0;
  }
  if (batchDownloadBtn) {
    batchDownloadBtn.textContent = `ดาวน์โหลดภาพ (${selectedIds.size})`;
    batchDownloadBtn.disabled = selectedIds.size === 0;
  }
}

function sortProducts(a, b, sortBy) {
  if (sortBy === "newest") return 0;
  if (sortBy === "commission") {
    const valA = Number(String(a.commission).replace(/[^\d.-]/g, '')) || 0;
    const valB = Number(String(b.commission).replace(/[^\d.-]/g, '')) || 0;
    return valB - valA;
  }
  if (sortBy === "price") return Number(a.price || 0) - Number(b.price || 0);
  if (sortBy === "stock") return Number(b.stockCount || 0) - Number(a.stockCount || 0);
  return a.name.localeCompare(b.name, "th");
}

async function selectProduct(product) {
  if (!product) return;
  const selectedProduct = buildSelectedProductPayload(product);

  const stored = await chrome.storage.local.get("creatorState");
  const creatorState = stored.storedCreatorState || stored.creatorState || {};
  await chrome.storage.local.set({
    selectedProduct,
    productQueue: [selectedProduct],
    activeTab: "video",
    creatorState
  });
  helpers.logActivity?.(`เลือกสินค้าเพื่อสร้างวิดีโอ: ${selectedProduct.originalName || selectedProduct.name}`, "success");
  helpers.showStatus("ส่งสินค้าไปหน้า สร้างวิดีโอ แล้ว", "success");
  await helpers.switchTab("video");
}

function buildSelectedProductPayload(product) {
  const productUrl = resolveProductUrl(product);
  const productId = product.productId || product.product_id || product.id || "";
  const originalName = product.originalName || product.productLinkTitle || product.rawProduct?.title || product.rawProduct?.product_name || product.rawProduct?.name || product.name || "";
  let displayImageUrl = product.displayImageUrl || product.imageUrls?.[0] || "";
  let flowImageUrl = product.flowImageUrl || product.imageUrls?.[0] || "";
  if (displayImageUrl.startsWith("//")) displayImageUrl = "https:" + displayImageUrl;
  if (flowImageUrl.startsWith("//")) flowImageUrl = "https:" + flowImageUrl;
  const baseImages = Array.isArray(product.selectedImageUrls) && product.selectedImageUrls.length
    ? product.selectedImageUrls
    : (product.imageUrls || []).slice(0, 1);
  const imageUrls = baseImages.map(url => url.startsWith("//") ? "https:" + url : url);

  return {
    ...product,
    productId,
    product_id: productId,
    name: product.name || originalName,
    originalName,
    productLinkTitle: product.productLinkTitle || originalName,
    displayImageUrl,
    flowImageUrl,
    price: product.price,
    currency: product.currency,
    highlights: "",
    targetGroup: "ทั่วไป",
    cta: "สั่งได้เลย",
    imageUrls,
    productUrl,
    shopName: product.shopName || "",
    category: product.category || "",
    details: product.details || "",
    rawProduct: product.rawProduct || product
  };
}

function openImagePicker(product) {
  const images = (product.imageUrls || []).filter(Boolean);
  if (images.length <= 1) {
    return; // มีรูปเดียว ไม่ต้องเลือก
  }
  const preset = new Set(
    Array.isArray(product.selectedImageUrls) && product.selectedImageUrls.length
      ? product.selectedImageUrls
      : [images[0]]
  );

  document.querySelector("#image-picker-overlay")?.remove();

  const overlay = document.createElement("div");
  overlay.id = "image-picker-overlay";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;";

  const box = document.createElement("div");
  box.style.cssText = "background:#fff;color:#111;max-width:520px;width:100%;max-height:80vh;overflow:auto;border-radius:0;border:2px solid #111;";
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;border-bottom:1px solid #ddd;">
      <strong style="font-size:15px;">เลือกรูปสินค้า (Ingredients)</strong>
      <button type="button" data-act="close" style="border:0;background:none;font-size:20px;cursor:pointer;">×</button>
    </div>
    <div style="padding:10px;display:grid;grid-template-columns:repeat(3,1fr);gap:8px;" data-grid></div>
    <div style="display:flex;gap:8px;justify-content:space-between;padding:12px 14px;border-top:1px solid #ddd;">
      <div style="display:flex;gap:8px;">
        <button type="button" data-act="all" style="border:1px solid #111;background:#fff;padding:6px 10px;border-radius:0;cursor:pointer;">เลือกทั้งหมด</button>
        <button type="button" data-act="none" style="border:1px solid #111;background:#fff;padding:6px 10px;border-radius:0;cursor:pointer;">ล้าง</button>
      </div>
      <button type="button" data-act="confirm" style="border:0;background:#111;color:#fff;padding:6px 14px;border-radius:0;cursor:pointer;font-weight:700;">ยืนยัน (${preset.size})</button>
    </div>`;

  const grid = box.querySelector("[data-grid]");
  const renderGrid = () => {
    grid.innerHTML = images.map((url, i) => {
      const sel = preset.has(url);
      return `<div data-img="${i}" style="position:relative;cursor:pointer;border:3px solid ${sel ? "#111" : "transparent"};aspect-ratio:1;overflow:hidden;background:#f0f0f0;">
        <img src="${escapeHtml(url)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block;${sel ? "" : "opacity:.45;"}">
        ${sel ? `<span style="position:absolute;top:2px;right:2px;background:#111;color:#fff;font-size:11px;padding:1px 5px;">✓</span>` : ""}
      </div>`;
    }).join("");
    box.querySelector('[data-act="confirm"]').textContent = `ยืนยัน (${preset.size})`;
  };
  renderGrid();

  const close = () => overlay.remove();
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  box.addEventListener("click", (e) => {
    const cell = e.target.closest("[data-img]");
    if (cell) {
      const url = images[Number(cell.dataset.img)];
      if (preset.has(url)) preset.delete(url); else preset.add(url);
      renderGrid();
      return;
    }
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "close") close();
    if (act === "all") { images.forEach((u) => preset.add(u)); renderGrid(); }
    if (act === "none") { preset.clear(); renderGrid(); }
    if (act === "confirm") {
      const chosen = images.filter((u) => preset.has(u));
      product.selectedImageUrls = chosen.length ? chosen : [images[0]];
      close();
      renderProducts();
    }
  });

  overlay.appendChild(box);
  document.body.appendChild(overlay);
}

function productMarkup(product) {
  const imageUrl = product.displayImageUrl || product.imageUrls?.[0] || "assets/icon.svg";
  
  let commissionBadge = '';
  if (Number(product.commissionRate) > 0 || product.commission) {
    const commText = [product.commission, `(${product.commissionRate}%)`].filter(Boolean).join(" ");
    commissionBadge = `<span class="meta-badge meta-badge--commission">ได้ ${commText}</span>`;
  }

  const stockCount = Number(product.stockCount || 0);
  const stockBadge = product.stockCount !== null && stockCount <= 0
    ? `<span class="meta-badge meta-badge--danger">หมดสต๊อก</span>`
    : '';

  let salesBadge = '';
  if (product.salesCount) {
    salesBadge = `<span class="meta-badge meta-badge--info">ขายแล้ว ${product.salesCount}</span>`;
  }

  const isSelected = selectedIds.has(product.productId);
  const allImages = (product.imageUrls || []).filter(Boolean);
  const totalImages = allImages.length;
  const selectedImages = Array.isArray(product.selectedImageUrls) && product.selectedImageUrls.length
    ? product.selectedImageUrls
    : allImages.slice(0, 1);
  const imgBadge = totalImages > 1
    ? `<span class="image-count-badge" style="position:absolute;top:6px;left:6px;background:#000;color:#fff;font-size:11px;font-weight:700;padding:2px 6px;border-radius:0;z-index:2;">${selectedImages.length}/${totalImages} รูป</span>`
    : "";

  return `
    <article class="product-card ${isSelected ? "product-card--selected" : ""}" style="position:relative;">
      <input type="checkbox" class="product-checkbox" data-id="${escapeHtml(product.productId)}" ${isSelected ? 'checked' : ''}>
      ${imgBadge}
      <img class="product-card__image" src="${escapeHtml(imageUrl)}" alt="" data-pick-images="${escapeHtml(product.productId)}" title="คลิกเพื่อเลือกหลายรูป" style="cursor:pointer;">
      <div class="product-card__content">
        <h3 class="product-card__name" title="${escapeHtml(product.name)}">${escapeHtml(product.name)}</h3>
        <div class="product-card__id" data-copy-id="${escapeHtml(product.productId)}" style="font-size:10px;color:var(--muted);margin-top:4px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;background:var(--panel-2);padding:2px 6px;border:1px dashed var(--line);border-radius:4px;" title="คลิกเพื่อคัดลอก ID">
          <svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:10px;height:10px;" aria-hidden="true">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
          </svg>
          <span>ID: ${escapeHtml(product.productId)}</span>
        </div>
        <p class="product-card__meta">
          <strong>${escapeHtml(formatPrice(product))}</strong>
          ${commissionBadge}
          ${salesBadge}
          ${stockBadge}
        </p>
      </div>
      <button class="icon-button" type="button" data-go-post="${escapeHtml(product.productId)}" title="ส่งไปโพสต์" aria-label="ส่งไปโพสต์">${postIcon()}</button>
      <button class="icon-button" type="button" data-download-images="${escapeHtml(product.productId)}" title="ดาวน์โหลดภาพ" aria-label="ดาวน์โหลดภาพ">${downloadIcon()}</button>
      <button class="icon-button" type="button" data-create-video="${escapeHtml(product.productId)}" title="สร้างวิดีโอ" aria-label="สร้างวิดีโอ">${videoIcon()}</button>
    </article>
  `;
}

function skeletonMarkup() {
  return Array.from({ length: 4 }, (_, index) => `
    <article class="product-card skeleton-card" aria-hidden="true">
      <div class="product-card__image skeleton-block"></div>
      <div class="product-card__content">
        <div class="skeleton-line skeleton-line--wide"></div>
        <div class="skeleton-line skeleton-line--short"></div>
      </div>
    </article>
  `).join("");
}

function videoIcon() {
  return `<svg class="svg-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke-width="2.2"><path d="M23 7l-7 5 7 5V7z"></path><rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect></svg>`;
}

function downloadIcon() {
  return `<svg class="svg-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`;
}

function sanitizeFolderName(name) {
  return String(name || "").replace(/[\\/:*?"<>|]/g, "_").trim();
}

function getExtensionFromUrl(url) {
  const cleanUrl = String(url || "").split(/[?#]/)[0];
  const extMatch = cleanUrl.match(/\.(jpg|jpeg|png|webp|gif|svg)$/i);
  if (extMatch) return extMatch[0].toLowerCase();
  
  const cdnMatch = String(url || "").match(/(jpeg|jpg|png|webp|gif|svg)/i);
  if (cdnMatch) {
    const ext = cdnMatch[1].toLowerCase();
    return ext === "jpeg" ? ".jpg" : `.${ext}`;
  }
  return ".jpg";
}

async function downloadProductImages(product) {
  let urlsToDownload = [];
  if (Array.isArray(product.selectedImageUrls) && product.selectedImageUrls.length > 0) {
    urlsToDownload = product.selectedImageUrls;
  } else if (Array.isArray(product.imageUrls) && product.imageUrls.length > 0) {
    urlsToDownload = product.imageUrls;
  } else if (product.displayImageUrl) {
    urlsToDownload = [product.displayImageUrl];
  }
  
  urlsToDownload = [...new Set(urlsToDownload.filter(Boolean))].map(url => url.startsWith("//") ? "https:" + url : url);
  console.log("[DEBUG-DOWNLOAD] Product Name:", product.name);
  console.log("[DEBUG-DOWNLOAD] URLs to download:", urlsToDownload);
  
  if (urlsToDownload.length === 0) {
    helpers.showStatus("ไม่พบรูปภาพสินค้าที่จะดาวน์โหลด", "error");
    return;
  }
  
  helpers.showStatus(`กำลังดาวน์โหลดรูปภาพสำหรับ ${product.name}...`, "success");
  helpers.logActivity?.(`เริ่มดาวน์โหลดรูปภาพ ${urlsToDownload.length} รูป ของ ${product.name}`, "info");
  
  const dateTimeStr = getFormattedDateTime();
  const sanitizedName = sanitizeFolderName(product.name || product.productId);
  let successCount = 0;
  let errors = [];
  
  for (let i = 0; i < urlsToDownload.length; i++) {
    const url = urlsToDownload[i];
    const ext = getExtensionFromUrl(url);
    const filename = `aivideoshop/download_${dateTimeStr}/${sanitizedName}_${i + 1}${ext}`;
    console.log(`[DEBUG-DOWNLOAD] Requesting image ${i + 1}/${urlsToDownload.length}:`, url, "->", filename);
    
    try {
      const res = await chrome.runtime.sendMessage({
        type: "DOWNLOAD_FILE",
        payload: {
          url: url,
          filename: filename,
          conflictAction: "uniquify"
        }
      });
      console.log(`[DEBUG-DOWNLOAD] Response for image ${i + 1}:`, res);
      if (res?.ok) {
        successCount++;
      } else {
        errors.push(`รูปที่ ${i + 1}: ${res?.error || "ดาวน์โหลดไม่สำเร็จ"}`);
      }
    } catch (err) {
      console.error(`[DEBUG-DOWNLOAD] Error for image ${i + 1}:`, err);
      errors.push(`รูปที่ ${i + 1}: ${err.message || "เกิดข้อผิดพลาด"}`);
    }
  }
  
  if (errors.length > 0) {
    helpers.showStatus(`ดาวน์โหลดสำเร็จ ${successCount}/${urlsToDownload.length} รูป (ล้มเหลว: ${errors.slice(0, 2).join(", ")}${errors.length > 2 ? '...' : ''})`, "error");
    helpers.logActivity?.(`ดาวน์โหลดรูปภาพสำหรับ ${product.name} สำเร็จ ${successCount}/${urlsToDownload.length} (ล้มเหลว: ${errors.join("; ")})`, "error");
  } else {
    helpers.showStatus(`ดาวน์โหลดรูปภาพสำเร็จ ${successCount}/${urlsToDownload.length} รูป`, "success");
    helpers.logActivity?.(`ดาวน์โหลดรูปภาพสำหรับ ${product.name} สำเร็จทั้งหมด (${successCount}/${urlsToDownload.length} รูป)`, "success");
  }
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function getFormattedDateTime() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${yyyy}${mm}${dd}_${hh}${min}${ss}`;
}

function postIcon() {
  return `<svg class="svg-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13"></path><path d="M22 2l-7 20-4-9-9-4 20-7z"></path></svg>`;
}

async function sendProductToPostTab(product) {
  if (!product) return;
  const payload = buildSelectedProductPayload(product);
  await chrome.storage.local.set({
    selectedProductForPost: payload
  });
  helpers.logActivity?.(`เลือกสินค้าเพื่อส่งไปโพสต์: ${payload.originalName || payload.name}`, "success");
  helpers.showStatus("ส่งสินค้าไปหน้า โพสต์ TikTok แล้ว", "success");
  await helpers.switchTab("post");
}

function bindManualEvents() {
  const fileInput = document.querySelector("#manual-image-file");
  const fileInfo = document.querySelector("#manual-image-file-info");
  const addBtn = document.querySelector("#manual-add");
  const statusEl = document.querySelector("#manual-status");

  fileInput?.addEventListener("change", () => {
    const files = fileInput.files;
    if (files && files.length > 0) {
      fileInfo.textContent = `เลือกรูปภาพแล้ว ${files.length} รูป`;
    } else {
      fileInfo.textContent = "ยังไม่ได้เลือกรูปภาพ (กรุณาเลือกอย่างน้อย 1 รูป)";
    }
  });

  addBtn?.addEventListener("click", async () => {
    try {
      const name = document.querySelector("#manual-name")?.value.trim();
      const price = parseFloat(document.querySelector("#manual-price")?.value) || 0;
      const url = document.querySelector("#manual-url")?.value.trim();
      const files = fileInput?.files || [];

      if (!name) {
        throw new Error("กรุณากรอกชื่อสินค้า / Hook");
      }
      if (files.length === 0) {
        throw new Error("กรุณาเลือกรูปภาพอย่างน้อย 1 รูป");
      }

      addBtn.disabled = true;
      if (statusEl) statusEl.textContent = "กำลังประมวลผลรูปภาพ...";

      // อ่านไฟล์เป็น base64 data urls
      const imageUrls = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const dataUrl = await readFileAsDataUrl(file);
        imageUrls.push(dataUrl);
      }

      // สร้าง product object เพื่อเอาใส่คิว
      // สำหรับสินค้ากรอกเอง productId จะเป็น timestamp ชั่วคราว
      const manualId = "manual_" + Date.now();
      const product = {
        productId: manualId,
        product_id: manualId,
        id: manualId,
        name: name,
        originalName: name,
        productLinkTitle: name.slice(0, 25), // clean title for link
        displayImageUrl: imageUrls[0],
        flowImageUrl: imageUrls[0],
        price: price ? String(price) : "0",
        currency: "THB",
        imageUrls: imageUrls,
        selectedImageUrls: imageUrls,
        productUrl: url || "",
        shopName: "Manual Input",
        category: "General",
        details: "สินค้ากรอกข้อมูลเอง",
        source: "manual",
        status: "pending"
      };

      const payload = buildSelectedProductPayload(product);

      // โหลดคิวปัจจุบันจาก storage
      const storedQueue = await chrome.storage.local.get(["productQueue"]);
      const queue = Array.isArray(storedQueue.productQueue) ? storedQueue.productQueue : [];
      queue.push(payload);

      // บันทึกกลับลง storage
      await chrome.storage.local.set({
        productQueue: queue,
        selectedProduct: payload,
        activeTab: "video"
      });

      if (statusEl) {
        statusEl.style.color = "#1a7";
        statusEl.textContent = "เพิ่มสินค้าเข้าคิวสร้างวิดีโอแล้ว! กำลังเปลี่ยนหน้า...";
      }

      // รีเซ็ตฟอร์ม
      if (document.querySelector("#manual-name")) document.querySelector("#manual-name").value = "";
      if (document.querySelector("#manual-price")) document.querySelector("#manual-price").value = "";
      if (document.querySelector("#manual-url")) document.querySelector("#manual-url").value = "";
      if (fileInput) fileInput.value = "";
      if (fileInfo) fileInfo.textContent = "ยังไม่ได้เลือกรูปภาพ (กรุณาเลือกอย่างน้อย 1 รูป)";

      setTimeout(async () => {
        if (statusEl) statusEl.textContent = "";
        addBtn.disabled = false;
        await helpers.switchTab("video");
      }, 1000);

    } catch (err) {
      if (statusEl) {
        statusEl.style.color = "#e23";
        statusEl.textContent = err.message;
      }
      addBtn.disabled = false;
    }
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("อ่านไฟล์รูปภาพไม่สำเร็จ"));
    reader.readAsDataURL(file);
  });
}
