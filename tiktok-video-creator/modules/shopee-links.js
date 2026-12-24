export const SHOPEE_OFFER_URL = "https://affiliate.shopee.co.th/offer/product_offer";
export const SHOPEE_PRODUCT_HOSTS = new Set(["shopee.co.th", "www.shopee.co.th", "m.shopee.co.th"]);
export const SHOPEE_SHORT_HOSTS = new Set(["s.shopee.co.th", "th.shp.ee", "shp.ee"]);
const SHOPEE_ALLOWED_HOSTS = new Set([
  ...SHOPEE_PRODUCT_HOSTS,
  ...SHOPEE_SHORT_HOSTS,
  "affiliate.shopee.co.th"
]);

function stripTrailingPunctuation(raw) {
  return String(raw || "").trim().replace(/[),.;!?\]}>'"`]+$/g, "");
}

export function parseShopeeUrl(value) {
  if (typeof value !== "string") return null;
  let cleaned = stripTrailingPunctuation(value);
  if (!cleaned) return null;
  if (/^(?:(?:www|m|s|affiliate)\.)?shopee\.co\.th\/|^(?:th\.)?shp\.ee\//i.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  } else if (/^http:\/\//i.test(cleaned)) {
    const probe = cleaned.replace(/^http:\/\//i, "https://");
    if (URL.canParse(probe) && SHOPEE_ALLOWED_HOSTS.has(new URL(probe).hostname.toLowerCase())) {
      cleaned = probe;
    }
  }
  if (!URL.canParse(cleaned)) return null;
  const url = new URL(cleaned);
  return url.protocol === "https:" && !url.port && !url.username && !url.password ? url : null;
}

export function extractShopeeIds(url) {
  if (!url) {
    return { shopId: "", productId: "", canonicalUrl: "", isOffer: false, isShort: false };
  }
  const host = url.hostname.toLowerCase();
  if (SHOPEE_PRODUCT_HOSTS.has(host)) {
    const direct = url.pathname.match(/^\/product\/(\d+)\/(\d+)\/?$/i);
    if (direct) {
      return {
        shopId: direct[1],
        productId: direct[2],
        canonicalUrl: `https://shopee.co.th/product/${direct[1]}/${direct[2]}`,
        isOffer: false,
        isShort: false
      };
    }
    const slug = url.pathname.match(/-i\.(\d+)\.(\d+)\/?$/i);
    if (slug) {
      return {
        shopId: slug[1],
        productId: slug[2],
        canonicalUrl: `https://shopee.co.th/product/${slug[1]}/${slug[2]}`,
        isOffer: false,
        isShort: false
      };
    }
    return { shopId: "", productId: "", canonicalUrl: "", isOffer: false, isShort: false };
  }

  if (host === "affiliate.shopee.co.th") {
    const offerMatch = url.pathname.match(/^\/offer\/product_offer\/(\d+)\/?$/i);
    if (offerMatch) {
      return {
        shopId: "",
        productId: offerMatch[1],
        canonicalUrl: "",
        isOffer: true,
        isShort: false
      };
    }
    return { shopId: "", productId: "", canonicalUrl: "", isOffer: false, isShort: false };
  }

  if (SHOPEE_SHORT_HOSTS.has(host) && url.pathname.length > 1) {
    return {
      shopId: "",
      productId: "",
      canonicalUrl: "",
      isOffer: false,
      isShort: true
    };
  }

  return { shopId: "", productId: "", canonicalUrl: "", isOffer: false, isShort: false };
}

export function shopeeProductId(url) {
  const { productId, isOffer } = extractShopeeIds(url);
  return isOffer ? "" : productId;
}

export function extractShopeeLinks(rawText) {
  const text = String(rawText || "");
  const lines = text.split(/\r?\n/);
  const links = [];
  const invalidLines = [];
  const seenKeys = new Set();

  const urlRegex = /(?:https?:\/\/|(?:(?:www|m|s|affiliate)\.)?shopee\.co\.th\/|(?:th\.)?shp\.ee\/)[^\s"'<>]+/gi;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const matches = line.match(urlRegex) || [];
    let matchedAnyValid = false;

    for (const token of matches) {
      const parsed = parseShopeeUrl(token);
      if (!parsed) continue;
      const ids = extractShopeeIds(parsed);
      if (!ids.productId && !ids.isOffer && !ids.isShort) continue;

      matchedAnyValid = true;
      const normalizedUrl = ids.canonicalUrl || parsed.href;
      const dedupeKey = ids.productId ? `id:${ids.productId}` : `url:${normalizedUrl.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      links.push({
        rawUrl: stripTrailingPunctuation(token),
        normalizedUrl,
        shopId: ids.shopId,
        productId: ids.productId,
        canonicalUrl: ids.canonicalUrl,
        isOffer: ids.isOffer,
        isShort: ids.isShort
      });
    }

    if (!matchedAnyValid) {
      invalidLines.push(line);
    }
  }

  return { links, invalidLines };
}

/**
 * Parse CSV text into an array of raw row records while preserving quoted newlines/commas.
 */
export function applyShopeeOfferCsv(products, texts) {
  const offers = new Map();
  for (const text of texts || []) {
    const [header, ...rows] = parseCsvRecords(text);
    if (!header) continue;
    const index = names => header.findIndex(h => names.includes(h.trim().toLowerCase()));
    const id = index(["รหัสสินค้า", "product_id", "item id"]);
    const link = index(["ลิงก์สินค้า", "product_links", "product link"]);
    const offer = index(["ลิงก์ข้อเสนอ", "affiliate_link", "offer link"]);
    if (offer < 0) continue;
    for (const row of rows) {
      const ids = extractShopeeIds(parseShopeeUrl(row[link]));
      const key = row[id]?.trim() || ids.productId;
      const url = parseShopeeUrl(row[offer]);
      if (!key || (ids.productId && key !== ids.productId) || !url || !SHOPEE_SHORT_HOSTS.has(url.hostname) || url.pathname === "/") continue;
      offers.set(key, { offerUrl: url.href, canonicalUrl: ids.canonicalUrl });
    }
  }
  return products.map(product => {
    const match = offers.get(String(product.productId));
    return match ? { ...product, ...match, productUrl: match.canonicalUrl || product.productUrl } : product;
  });
}

export function parseCsvRecords(csvText) {
  const clean = String(csvText || "").replace(/^\uFEFF/, "");
  const records = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"') {
      if (inQuotes && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      row.push(cell);
      cell = "";
    } else if ((ch === "\n" || ch === "\r") && !inQuotes) {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((value) => value.trim() !== "")) {
        records.push(row);
      }
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  row.push(cell);
  if (row.some((value) => value.trim() !== "")) {
    records.push(row);
  }

  return records;
}

function escapeCsvCell(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Merge multiple Shopee Affiliate CSV exports into a single UTF-8 (with BOM) CSV string.
 * Keeps one header row and deduplicates product rows by the first column (Item Id / รหัสสินค้า).
 */
export function mergeShopeeCsvTexts(csvTexts) {
  if (!Array.isArray(csvTexts) || csvTexts.length === 0) return "";

  let header = null;
  const rows = [];
  const seenRowKeys = new Set();

  for (const text of csvTexts) {
    const records = parseCsvRecords(text);
    if (records.length < 2) continue;
    if (!header) {
      header = records[0];
    }
    for (let i = 1; i < records.length; i++) {
      const record = records[i];
      const firstCol = String(record[0] || "").trim();
      const rowKey = firstCol || record.join("\u0000");
      if (seenRowKeys.has(rowKey)) continue;
      seenRowKeys.add(rowKey);
      rows.push(record);
    }
  }

  if (!header || rows.length === 0) return "";

  const lines = [header, ...rows].map((record) => record.map(escapeCsvCell).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
