import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_FACEBOOK_POST_SETTINGS,
  buildFacebookAffiliateLinkTitle,
  buildFacebookCaption,
  buildFacebookFirstComment,
  buildFacebookPostPayload,
  formatFacebookTime24,
  formatThaiFacebookDate,
  isShopeeProduct,
  normalizeFacebookHashtags,
  normalizeFacebookPostSettings
} from "../modules/facebook-post.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

test("isShopeeProduct identifies Shopee source and Shopee affiliate/short URLs", () => {
  assert.equal(isShopeeProduct({ source: "shopee" }), true);
  assert.equal(isShopeeProduct({ productUrl: "https://s.shopee.co.th/abc123" }), true);
  assert.equal(isShopeeProduct({ productUrl: "https://th.shp.ee/xyz789" }), true);
  assert.equal(isShopeeProduct({ productUrl: "https://shopee.co.th/product/123/456" }), true);
  assert.equal(isShopeeProduct({ source: "tiktok", productUrl: "https://www.tiktok.com/view/product/12345678" }), false);
});

test("normalizeFacebookHashtags removes TikTok-specific tags and falls back to Shopee tags", () => {
  assert.deepEqual(
    normalizeFacebookHashtags(["#TikTokShop", "#tiktok", "#ของดีบอกต่อ", "#รีวิว"]),
    ["#ของดีบอกต่อ", "#รีวิว"]
  );
  assert.deepEqual(
    normalizeFacebookHashtags(["#TikTokShop"]),
    DEFAULT_FACEBOOK_POST_SETTINGS.facebookHashtags
  );
});

test("buildFacebookCaption respects comment, caption, and both link placements", () => {
  const url = "https://s.shopee.co.th/test123";

  const commentOnly = buildFacebookCaption({
    caption: "แก้วเก็บความเย็นดีมาก ใช้ได้ทั้งวัน",
    hashtags: ["#Shopee", "#ของดีบอกต่อ"],
    productUrl: url,
    linkPlacement: "comment"
  });
  assert.ok(commentOnly.includes("แก้วเก็บความเย็นดีมาก"));
  assert.ok(!commentOnly.includes(url));
  assert.ok(commentOnly.includes("#Shopee #ของดีบอกต่อ"));

  const inCaption = buildFacebookCaption({
    caption: "แก้วเก็บความเย็นดีมาก",
    hashtags: ["#Shopee"],
    productUrl: url,
    linkPlacement: "caption"
  });
  assert.ok(inCaption.includes(`พิกัดสินค้า 👇\n${url}`));
  assert.ok(inCaption.includes("#Shopee"));

  const both = buildFacebookCaption({
    caption: "แก้วเก็บความเย็นดีมาก",
    hashtags: ["#Shopee"],
    productUrl: url,
    linkPlacement: "both"
  });
  assert.ok(both.includes(url));
});

test("buildFacebookFirstComment substitutes placeholders and handles missing URL", () => {
  assert.equal(
    buildFacebookFirstComment({
      productUrl: "https://s.shopee.co.th/abc",
      productName: "พัดลมพกพา",
      commentTemplate: "พิกัด {product_name} 👇\n{product_url}"
    }),
    "พิกัด พัดลมพกพา 👇\nhttps://s.shopee.co.th/abc"
  );

  assert.equal(
    buildFacebookFirstComment({
      productUrl: "https://s.shopee.co.th/abc",
      commentTemplate: "กดสั่งตรงนี้เลย"
    }),
    "กดสั่งตรงนี้เลย\nhttps://s.shopee.co.th/abc"
  );

  assert.equal(buildFacebookFirstComment({ productUrl: "" }), "");
});

test("buildFacebookPostPayload generates TikTok-style AI caption and first comment for Shopee product", async () => {
  const product = {
    source: "shopee",
    name: "พัดลมพกพาแรงลมสูง",
    productUrl: "https://s.shopee.co.th/fan999"
  };

  const payloadComment = await buildFacebookPostPayload(
    product,
    { facebookLinkPlacement: "comment" },
    {
      generatePostCopy: async () => ({
        caption: "ร้อนนี้ต้องมี! พัดลมพกพาแรงลมสูง ลมแรงเย็นฉ่ำ #TikTokShop",
        hashtags: ["#TikTokShop", "#พัดลมพกพา", "#ของดีบอกต่อ"]
      })
    }
  );

  assert.ok(payloadComment.caption.includes("ร้อนนี้ต้องมี! พัดลมพกพาแรงลมสูง"));
  assert.ok(!payloadComment.caption.includes("#TikTokShop"));
  assert.ok(!payloadComment.caption.includes("https://s.shopee.co.th/fan999"));
  assert.equal(payloadComment.firstComment, "พิกัดสินค้า 👇\nhttps://s.shopee.co.th/fan999");

  const payloadCaption = await buildFacebookPostPayload(
    product,
    { facebookLinkPlacement: "caption" },
    {
      generatePostCopy: async () => ({
        caption: "พัดลมพกพาเย็นมาก",
        hashtags: ["#Shopee"]
      })
    }
  );

  assert.ok(payloadCaption.caption.includes("พิกัดสินค้า 👇\nhttps://s.shopee.co.th/fan999"));
  assert.equal(payloadCaption.firstComment, "");
});

test("buildFacebookAffiliateLinkTitle cleans messy Shopee titles and respects custom title", () => {
  const cleaned = buildFacebookAffiliateLinkTitle({
    name: "[พร้อมส่ง/ส่งฟรี] กระเป๋าสะพายข้างผ้าแคนวาส ใบใหญ่ จุของได้เยอะ (ลดราคา) ของแท้ 100%"
  });
  assert.ok(cleaned.startsWith("พิกัด "));
  assert.ok(cleaned.includes("กระเป๋าสะพายข้างผ้าแคนวาส"));
  assert.ok(!cleaned.includes("พร้อมส่ง"));
  assert.ok(!cleaned.includes("ส่งฟรี"));
  assert.ok(cleaned.length <= 50);

  assert.equal(
    buildFacebookAffiliateLinkTitle({ name: "อะไรก็ได้" }, { postCustomProductName: "กระเป๋าผ้าแคนวาสใบโปรด" }),
    "กระเป๋าผ้าแคนวาสใบโปรด"
  );
});

test("formatThaiFacebookDate and formatFacebookTime24 match Facebook Reels Thai schedule picker", () => {
  const dt = new Date(2026, 11, 23, 20, 55, 0);
  assert.equal(formatThaiFacebookDate(dt), "23 ธ.ค. 2026");
  assert.equal(formatFacebookTime24(dt), "20:55");
});

test("buildFacebookPostPayload puts link in caption and skips first comment when scheduled", async () => {
  const product = {
    source: "shopee",
    name: "กระเป๋าผ้าแคนวาส",
    productUrl: "https://s.shopee.co.th/bag123"
  };

  const payload = await buildFacebookPostPayload(
    product,
    { facebookLinkPlacement: "comment" },
    {
      generatePostCopy: async () => ({
        caption: "กระเป๋าผ้าแคนวาสจุของได้เยอะมาก",
        hashtags: ["#Shopee"]
      }),
      scheduleTime: "2026-12-23T20:55"
    }
  );

  assert.equal(payload.scheduleTime, "2026-12-23T20:55");
  assert.ok(payload.caption.includes("https://s.shopee.co.th/bag123"));
  assert.equal(payload.firstComment, "");
});

test("Facebook keeps the Shopee offer URL when a canonical product URL is also present", async () => {
  const offerUrl = "https://s.shopee.co.th/bag123";
  const payload = await buildFacebookPostPayload({
    source: "shopee", caption: "กระเป๋า", productUrl: "https://shopee.co.th/product/123/456", offerUrl
  });
  assert.equal(payload.productUrl, offerUrl);
  assert.ok(payload.caption.includes(offerUrl));
  await assert.rejects(buildFacebookPostPayload({ source: "shopee", caption: "กระเป๋า" }), /URL สินค้า/);
});

test("normalizeFacebookPostSettings returns safe defaults for invalid placement", () => {
  const normalized = normalizeFacebookPostSettings({ facebookLinkPlacement: "invalid" });
  assert.equal(normalized.facebookLinkPlacement, "both");
  assert.equal(normalized.facebookCommentTemplate, DEFAULT_FACEBOOK_POST_SETTINGS.facebookCommentTemplate);
});

test("extension manifest, background, and UI wire Facebook Reels automation", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, "manifest.json"), "utf8"));
  assert.ok(manifest.host_permissions.includes("https://www.facebook.com/*"));
  assert.ok(
    manifest.content_scripts.some((cs) => cs.js?.includes("content/facebook-reels-automation.js"))
  );

  const backgroundJs = fs.readFileSync(path.join(rootDir, "background.js"), "utf8");
  assert.ok(backgroundJs.includes('case "FACEBOOK_SEND_REEL"'));
  assert.ok(backgroundJs.includes('case "FACEBOOK_REEL_PUBLISHED"'));
  assert.ok(backgroundJs.includes('case "FACEBOOK_DONE"'));
  assert.ok(backgroundJs.includes('case "FACEBOOK_STOP"'));

  const tabVideoHtml = fs.readFileSync(path.join(rootDir, "tabs/tab-video.html"), "utf8");
  assert.ok(tabVideoHtml.includes('value="facebook_post"'));
  assert.ok(tabVideoHtml.includes('value="facebook_schedule"'));

  const tabPostHtml = fs.readFileSync(path.join(rootDir, "tabs/tab-post.html"), "utf8");
  assert.ok(tabPostHtml.includes('value="facebook_schedule"'));
  assert.ok(tabPostHtml.includes('id="post-facebook-link-placement"'));
  assert.ok(tabPostHtml.includes('id="post-facebook-comment-template"'));
  assert.ok(tabPostHtml.includes('id="post-facebook-hashtags"'));
});

test("Shopee offers survive queue replacement and stay scoped to the product ID", async () => {
  const { restoreFacebookOffers } = await import("../modules/facebook-post.js");
  const data = {};
  const storage = { get: async () => data, set: async values => Object.assign(data, values) };
  const item = { source: "shopee", productId: "123", productUrl: "https://shopee.co.th/product/1/123" };
  const offerUrl = "https://s.shopee.co.th/test123";
  await restoreFacebookOffers([{ ...item, offerUrl }], storage);
  const queue = [{ ...item }, { ...item, productId: "456" }];
  await restoreFacebookOffers(queue, storage);
  assert.equal(queue[0].offerUrl, offerUrl);
  assert.equal(queue[0].productUrl, item.productUrl);
  assert.equal(queue[1].offerUrl, undefined);
});

test("Shopee offer CSV matches by ID, preserves the affiliate URL and skips conversion", async () => {
  const { applyShopeeOfferCsv } = await import("../modules/shopee-links.js");
  const { ensureFacebookOffer } = await import("../modules/facebook-post.js");
  const items = ["222", "111"].map(productId => ({ productId, source: "shopee" }));
  const csv = 'รหัสสินค้า,ชื่อสินค้า,ลิงก์สินค้า,ลิงก์ข้อเสนอ\n111,"bag, blue",https://shopee.co.th/product/1/111,https://s.shopee.co.th/xyz';
  const [other, bag] = applyShopeeOfferCsv(items, [csv]);
  assert.equal(other.offerUrl, undefined);
  assert.equal(bag.productUrl, "https://shopee.co.th/product/1/111");
  const saved = {};
  await ensureFacebookOffer(bag, {storage:{local:{set: async v => Object.assign(saved,v)}}});
  assert.equal(saved["shopeeOffer:111"], "https://s.shopee.co.th/xyz");
  const output = 'video,caption,product_links,hashtags,affiliate_link\nclip.mp4,"a\nb",https://shopee.co.th/product/1/111,#bag,https://s.shopee.co.th/xyz';
  assert.equal(applyShopeeOfferCsv(items, [output])[1].offerUrl, bag.offerUrl);
});
