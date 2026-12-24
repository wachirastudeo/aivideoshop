import { buildCaption, buildPostHashtags, normalizeHashtags, resolveProductUrl } from "./prompt-builder.js";

export const FACEBOOK_REELS_CREATE_URL = "https://www.facebook.com/reels/create";

export const DEFAULT_FACEBOOK_POST_SETTINGS = {
  facebookLinkPlacement: "both", // "both" | "caption" | "comment"
  facebookCommentTemplate: "พิกัดสินค้า 👇\n{product_url}",
  facebookHashtags: ["#Shopee", "#ของดีบอกต่อ", "#รีวิวสินค้า"]
};

export const THAI_MONTHS_SHORT = [
  "ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.",
  "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."
];

export function formatThaiFacebookDate(dateInput) {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return "";
  const day = dt.getDate();
  const month = THAI_MONTHS_SHORT[dt.getMonth()];
  const year = dt.getFullYear();
  return `${day} ${month} ${year}`;
}

export function formatFacebookTime24(dateInput) {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return "";
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

const VALID_LINK_PLACEMENTS = new Set(["comment", "caption", "both"]);

export function isShopeeProduct(productInfo = {}) {
  if (!productInfo || typeof productInfo !== "object") return false;
  if (productInfo.source === "shopee") return true;
  const candidateUrls = [
    productInfo.productUrl,
    productInfo.product_url,
    productInfo.url,
    productInfo.affiliateUrl,
    productInfo.affiliate_url
  ];
  return candidateUrls.some((url) => /(?:shopee\.co\.th|shp\.ee)/i.test(String(url || "")));
}

export function facebookOfferKey(product) {
  const id = String(product.productId || product.product_id || "").trim();
  return isShopeeProduct(product) && /^\d+$/.test(id) ? 'shopeeOffer:' + id : null;
}

export function isShopeeOffer(url) {
  return /^https:\/\/(?:[\w-]+\.)*(?:shopee\.co\.th|shp\.ee)\/\S+$/i.test(url);
}

export async function restoreFacebookOffers(queue, storage) {
  const keys = queue.map(facebookOfferKey).filter(Boolean);
  if (!keys.length) return;
  const saved = await storage.get(keys);
  const updates = {};
  for (const product of queue) {
    const key = facebookOfferKey(product);
    if (!key) continue;
    const incoming = product.offerUrl || product.affiliateUrl || product.affiliate_url ||
      (/^https:\/\/(s\.shopee\.co\.th|(?:th\.)?shp\.ee)\//i.test(product.productUrl) ? product.productUrl : "");
    if (/^https:\/\/s\.shopee\.co\.th\/[\w-]+$/i.test(incoming)) {
      product.offerUrl = incoming;
      if (saved[key] !== incoming) updates[key] = incoming;
    } else if (!incoming && /^https:\/\/s\.shopee\.co\.th\/[\w-]+$/i.test(saved[key])) {
      product.offerUrl = saved[key];
    }
  }
  if (Object.keys(updates).length) await storage.set(updates);
}

export async function ensureFacebookOffer(product, api = chrome) {
  if (!isShopeeProduct(product)) return;
  const key = facebookOfferKey(product);
  const candidate = product.offerUrl || product.affiliateUrl || product.affiliate_url || resolveProductUrl(product);
  const short = /^https:\/\/s\.shopee\.co\.th\/[\w-]+$/i;
  let offerUrl = candidate;
  if (!short.test(candidate)) {
    const source = /^https:\/\/(?:(?:www|m)\.)?shopee\.co\.th\//i.test(candidate) ? candidate : product.canonicalUrl || product.productUrl;
    const response = await api.runtime.sendMessage({ type: "SHOPEE_CUSTOM_LINK", payload: { url: source } });
    if (!response?.ok || !short.test(response.offerUrl)) throw new Error(response?.error || "ไม่ได้รับลิงก์ Affiliate จาก Shopee");
    offerUrl = response.offerUrl;
  }
  product.offerUrl = offerUrl;
  if (key) await api.storage.local.set({ [key]: offerUrl });
  return offerUrl;
}

export function normalizeFacebookLinkPlacement(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return VALID_LINK_PLACEMENTS.has(normalized)
    ? normalized
    : DEFAULT_FACEBOOK_POST_SETTINGS.facebookLinkPlacement;
}

export function normalizeFacebookHashtags(value, fallback = DEFAULT_FACEBOOK_POST_SETTINGS.facebookHashtags, maxTags = 5) {
  const rawList = Array.isArray(value)
    ? value.flatMap((tag) => String(tag || "").split(/[\s,]+/))
    : String(value || "").split(/[\s,]+/);

  const cleaned = [];
  const seen = new Set();
  for (const rawTag of rawList) {
    const body = String(rawTag || "")
      .trim()
      .replace(/\s+/g, "")
      .replace(/^#+/, "");
    if (!body) continue;
    // กรองแท็กเฉพาะ TikTok ออกเมื่อโพสต์ไป Facebook
    if (/^tiktok(?:shop|shp)?$/i.test(body)) continue;
    const tag = `#${body}`;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(tag);
    if (cleaned.length >= maxTags) break;
  }

  if (cleaned.length > 0) return cleaned;
  return normalizeHashtags(fallback, maxTags).filter((tag) => !/^#tiktok(?:shop|shp)?$/i.test(tag));
}

export function normalizeFacebookPostSettings(raw = {}) {
  const placement = normalizeFacebookLinkPlacement(raw?.facebookLinkPlacement);
  const templateRaw = String(raw?.facebookCommentTemplate ?? "").trim();
  const hashtags = normalizeFacebookHashtags(
    raw?.facebookHashtags,
    DEFAULT_FACEBOOK_POST_SETTINGS.facebookHashtags,
    5
  );
  return {
    facebookLinkPlacement: placement,
    facebookCommentTemplate: templateRaw || DEFAULT_FACEBOOK_POST_SETTINGS.facebookCommentTemplate,
    facebookHashtags: hashtags
  };
}

export function sanitizeFacebookCaption(value) {
  return String(value || "")
    .replace(/#{2,}/g, " ")
    .replace(/#+[\p{L}\p{M}\p{N}_]+/gu, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function buildFacebookCaption({
  caption = "",
  hashtags = [],
  productUrl = "",
  linkPlacement = "both",
  linkPrefix = "พิกัดสินค้า 👇"
} = {}) {
  const cleanCaption = sanitizeFacebookCaption(caption);
  const cleanUrl = String(productUrl || "").trim();
  const placement = normalizeFacebookLinkPlacement(linkPlacement);
  const tags = normalizeFacebookHashtags(hashtags, DEFAULT_FACEBOOK_POST_SETTINGS.facebookHashtags, 5);

  const parts = [];
  if (cleanCaption) parts.push(cleanCaption);

  if (cleanUrl && (placement === "caption" || placement === "both")) {
    const prefix = String(linkPrefix || "พิกัดสินค้า 👇").trim();
    parts.push(prefix ? `${prefix}\n${cleanUrl}` : cleanUrl);
  }

  if (tags.length > 0) {
    parts.push(tags.join(" "));
  }

  return parts.join("\n\n").trim();
}

export function buildFacebookFirstComment({
  productUrl = "",
  productName = "",
  commentTemplate = DEFAULT_FACEBOOK_POST_SETTINGS.facebookCommentTemplate
} = {}) {
  const cleanUrl = String(productUrl || "").trim();
  if (!cleanUrl) return "";

  const cleanName = String(productName || "").trim();
  const template = String(commentTemplate || DEFAULT_FACEBOOK_POST_SETTINGS.facebookCommentTemplate).trim();

  if (template.includes("{product_url}") || template.includes("{product_name}")) {
    return template
      .replaceAll("{product_url}", cleanUrl)
      .replaceAll("{product_name}", cleanName)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  return `${template}\n${cleanUrl}`.trim();
}

export function buildFacebookAffiliateLinkTitle(productInfo = {}, postDefaults = {}) {
  const customTitle = String(postDefaults?.postCustomProductName || "").trim();
  if (customTitle) return customTitle.slice(0, 60);

  const raw = String(
    productInfo.originalName ||
    productInfo.name ||
    productInfo.rawProduct?.title ||
    productInfo.rawProduct?.product_name ||
    ""
  ).trim();
  if (!raw) return "พิกัดสินค้าในคลิป";

  // ล้างวงเล็บโปรโมต, สัญลักษณ์รก และคำโฆษณาซ้ำ ๆ จากชื่อสินค้า Shopee
  let cleaned = raw
    .replace(/\[[^\]]*]/g, " ")
    .replace(/【[^】]*】/g, " ")
    .replace(/[（(]([^）)]*)[）)]/g, " $1 ")
    .replace(/(?:พร้อมส่ง|ส่งฟรี|ส่งไว|เก็บเงินปลายทาง|ราคาถูก|ลดราคา|ของแท้\s*100%|โค้ดลด|จัดส่งด่วน|มีประกัน|🔥|⭐|✨|💥|✅|❗|‼️)/gi, " ")
    .replace(/[|/\\•·]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) cleaned = raw.replace(/\s+/g, " ").trim();

  const maxBodyLen = 42;
  if (cleaned.length > maxBodyLen) {
    const sliced = cleaned.slice(0, maxBodyLen);
    const lastSpace = sliced.lastIndexOf(" ");
    cleaned = (lastSpace >= 16 ? sliced.slice(0, lastSpace) : sliced).trim();
  }

  return cleaned ? `พิกัด ${cleaned}` : "พิกัดสินค้าในคลิป";
}

export async function buildFacebookPostPayload(productInfo = {}, postDefaults = {}, { generatePostCopy, scheduleTime = "" } = {}) {
  const fbSettings = normalizeFacebookPostSettings(postDefaults);
  const offer = [productInfo.offerUrl, productInfo.affiliateUrl, productInfo.affiliate_url]
    .map(value => String(value || "").trim())
    .find(Boolean);
  if (offer && !isShopeeOffer(offer)) {
    throw new Error("ตรวจสอบลิงก์ Shopee Affiliate ในคิวสินค้า ต้องเป็น URL แบบ https ของ Shopee");
  }
  const productUrl = offer || resolveProductUrl(productInfo);
  if (!productUrl && isShopeeProduct(productInfo)) throw new Error("ไม่พบ URL สินค้า Shopee สำหรับโพสต์ Facebook");
  const defaultHashtags = fbSettings.facebookHashtags;
  const isScheduled = Boolean(String(scheduleTime || "").trim());

  const postCopy = (productInfo.caption !== undefined && productInfo.caption !== null && String(productInfo.caption).trim() !== "")
    ? {
        caption: productInfo.caption,
        hashtags: buildPostHashtags(productInfo, { ...postDefaults, hashtags: productInfo.hashtags || defaultHashtags })
      }
    : (typeof generatePostCopy === "function"
        ? await generatePostCopy(productInfo, { ...postDefaults, hashtags: defaultHashtags })
        : {
            caption: buildCaption(productInfo, postDefaults),
            hashtags: buildPostHashtags(productInfo, { ...postDefaults, hashtags: defaultHashtags })
          });

  const rawCaption = (postCopy?.caption !== undefined && postCopy?.caption !== null && String(postCopy.caption).trim() !== "")
    ? postCopy.caption
    : buildCaption(productInfo, postDefaults);

  const hashtags = normalizeFacebookHashtags(
    postCopy?.hashtags?.length ? postCopy.hashtags : buildPostHashtags(productInfo, { ...postDefaults, hashtags: defaultHashtags }),
    defaultHashtags,
    5
  );

  // ถ้าตั้งเวลาโพสต์ล่วงหน้า คลิปจะยังไม่เผยแพร่ทันที จึงยังคอมเมนต์ไม่ได้ → แปะลิงก์ในแคปชั่นให้เสมอ
  const effectiveLinkPlacement = isScheduled && fbSettings.facebookLinkPlacement === "comment"
    ? "caption"
    : fbSettings.facebookLinkPlacement;

  const caption = buildFacebookCaption({
    caption: rawCaption,
    hashtags,
    productUrl,
    linkPlacement: effectiveLinkPlacement
  });

  const shouldPostFirstComment = !isScheduled && Boolean(productUrl) && (
    effectiveLinkPlacement === "comment" || effectiveLinkPlacement === "both"
  );

  const firstComment = shouldPostFirstComment
    ? buildFacebookFirstComment({
        productUrl,
        productName: productInfo.originalName || productInfo.name || "",
        commentTemplate: fbSettings.facebookCommentTemplate
      })
    : "";

  return {
    caption,
    hashtags,
    productUrl,
    productLinkTitle: buildFacebookAffiliateLinkTitle(productInfo, postDefaults),
    linkPlacement: effectiveLinkPlacement,
    firstComment,
    scheduleTime: isScheduled ? String(scheduleTime).trim() : ""
  };
}
