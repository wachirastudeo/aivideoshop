import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseShopeeUrl,
  extractShopeeIds,
  extractShopeeLinks,
  mergeShopeeCsvTexts
} from "../modules/shopee-links.js";

test("extractShopeeLinks parses multiple Shopee URL formats, share text, and deduplicates by productId", () => {
  const input = [
    "https://shopee.co.th/product/1307125575/28906364060",
    "เสื้อยืดน่ารัก https://www.shopee.co.th/เสื้อ-i.1307125575.28906364060?sp_atk=abc123,",
    "https://m.shopee.co.th/กระเป๋า-i.16622710.27511746557?xptdk=1",
    "http://s.shopee.co.th/6pzKd9B4PG",
    "th.shp.ee/abc123)",
    "https://affiliate.shopee.co.th/offer/product_offer/99887766",
    "https://example.com/not-shopee",
    "บรรทัดข้อความเฉยๆ"
  ].join("\n");

  const { links, invalidLines } = extractShopeeLinks(input);
  assert.equal(links.length, 5);
  assert.deepEqual(links[0], {
    rawUrl: "https://shopee.co.th/product/1307125575/28906364060",
    normalizedUrl: "https://shopee.co.th/product/1307125575/28906364060",
    shopId: "1307125575",
    productId: "28906364060",
    canonicalUrl: "https://shopee.co.th/product/1307125575/28906364060",
    isOffer: false,
    isShort: false
  });
  assert.equal(links[1].canonicalUrl, "https://shopee.co.th/product/16622710/27511746557");
  assert.equal(links[1].productId, "27511746557");
  assert.equal(links[2].normalizedUrl, "https://s.shopee.co.th/6pzKd9B4PG");
  assert.equal(links[2].isShort, true);
  assert.equal(links[3].normalizedUrl, "https://th.shp.ee/abc123");
  assert.equal(links[3].isShort, true);
  assert.equal(links[4].productId, "99887766");
  assert.equal(links[4].isOffer, true);

  assert.deepEqual(invalidLines, [
    "https://example.com/not-shopee",
    "บรรทัดข้อความเฉยๆ"
  ]);
});

test("parseShopeeUrl and extractShopeeIds reject non-product Shopee paths", () => {
  const home = parseShopeeUrl("https://shopee.co.th/");
  assert.ok(home);
  assert.equal(extractShopeeIds(home).productId, "");
  assert.equal(extractShopeeIds(home).isShort, false);
  assert.equal(extractShopeeLinks("https://shopee.co.th/flash_sale").links.length, 0);
});

test("mergeShopeeCsvTexts merges multiple Affiliate CSVs with one header, UTF-8 BOM, quoted commas, and deduplication", () => {
  const csv1 = "\uFEFFรหัสสินค้า,ชื่อสินค้า,ราคา,ขาย,ชื่อร้านค้า,อัตราค่าคอมมิชชัน,คอมมิชชัน,ลิงก์สินค้า,ลิงก์ข้อเสนอ\r\n" +
    '28906364060,"ปุ๋ยน้ำ, สูตร 21-3-3",2300,59,ร้าน A,13%,฿304.20,https://shopee.co.th/product/1307125575/28906364060,https://s.shopee.co.th/aaa\r\n';
  const csv2 = "รหัสสินค้า,ชื่อสินค้า,ราคา,ขาย,ชื่อร้านค้า,อัตราค่าคอมมิชชัน,คอมมิชชัน,ลิงก์สินค้า,ลิงก์ข้อเสนอ\n" +
    "27511746557,ปุ๋ยแคลเซียม,900,89,ร้าน B,15%,฿135.00,https://shopee.co.th/product/16622710/27511746557,https://s.shopee.co.th/bbb\n";
  const csvDuplicate = "รหัสสินค้า,ชื่อสินค้า,ราคา,ขาย,ชื่อร้านค้า,อัตราค่าคอมมิชชัน,คอมมิชชัน,ลิงก์สินค้า,ลิงก์ข้อเสนอ\n" +
    '28906364060,"ปุ๋ยน้ำ, สูตร 21-3-3",2300,59,ร้าน A,13%,฿304.20,https://shopee.co.th/product/1307125575/28906364060,https://s.shopee.co.th/aaa\n';

  const merged = mergeShopeeCsvTexts([csv1, csv2, csvDuplicate]);
  assert.ok(merged.startsWith("\uFEFF"), "merged CSV must start with UTF-8 BOM");
  const lines = merged.replace(/^\uFEFF/, "").trim().split("\r\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[0], "รหัสสินค้า,ชื่อสินค้า,ราคา,ขาย,ชื่อร้านค้า,อัตราค่าคอมมิชชัน,คอมมิชชัน,ลิงก์สินค้า,ลิงก์ข้อเสนอ");
  assert.ok(lines[1].startsWith('28906364060,"ปุ๋ยน้ำ, สูตร 21-3-3"'));
  assert.ok(lines[2].startsWith("27511746557,ปุ๋ยแคลเซียม"));
});

test("Shopee multi-link Affiliate CSV export is wired across HTML, tab-products, background, and content script", () => {
  const html = readFileSync(new URL("../tabs/tab-products.html", import.meta.url), "utf8");
  const tabJs = readFileSync(new URL("../tabs/tab-products.js", import.meta.url), "utf8");
  const bgJs = readFileSync(new URL("../background.js", import.meta.url), "utf8");
  const contentJs = readFileSync(new URL("../content/shopee-affiliate.js", import.meta.url), "utf8");

  assert.match(html, /<textarea[^>]+id="shopee-product-url"/);
  assert.match(html, /Export CSV/);
  assert.match(tabJs, /extractShopeeLinks/);
  assert.match(tabJs, /SHOPEE_CHECK_AFFILIATE_LOGIN/);
  assert.match(tabJs, /SHOPEE_EXPORT_LINKS/);
  assert.match(tabJs, /runShopeeLinkExportJob/);
  assert.match(bgJs, /case "SHOPEE_CHECK_AFFILIATE_LOGIN":/);
  assert.match(bgJs, /case "SHOPEE_EXPORT_LINKS":/);
  assert.match(bgJs, /case "SHOPEE_LINK_JOB_FINISH":/);
  assert.match(bgJs, /case "SHOPEE_CSV_CAPTURE_START":/);
  assert.match(bgJs, /mergeShopeeCsvTexts/);
  assert.match(contentJs, /SHOPEE_RUN_LINKS/);
  assert.match(contentJs, /SHOPEE_LINK_JOB_FINISH/);
  assert.match(contentJs, /async function runByLinks\(/);
});
