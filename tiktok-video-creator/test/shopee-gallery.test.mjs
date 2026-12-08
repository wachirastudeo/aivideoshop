import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bgSource = readFileSync(new URL("../background.js", import.meta.url), "utf8");

function loadScrapeShopeeGallery(env) {
  const start = bgSource.indexOf("function scrapeShopeeGallery(");
  const end = bgSource.indexOf("\nasync function pullShopeeProducts(", start);
  const body = bgSource.slice(start, end);
  return new Function(...Object.keys(env), `${body}; return scrapeShopeeGallery;`)(...Object.values(env));
}

test("scrapeShopeeGallery extracts multiple gallery images from picture source srcset, embedded JSON, and background-image without duplicating webp/jpg variants", () => {
  const mkEl = (tag, { attrs = {}, src = "", currentSrc = "", complete = true, naturalWidth = 500, naturalHeight = 500, top = 120, computedBg = "" } = {}) => ({
    tagName: tag.toUpperCase(),
    src,
    currentSrc,
    complete,
    naturalWidth,
    naturalHeight,
    getAttribute: (name) => attrs[name] ?? null,
    getBoundingClientRect: () => ({ top, width: naturalWidth, height: naturalHeight }),
    _computedBg: computedBg,
  });

  const elements = {
    'script[type="application/ld+json"]': [
      {
        textContent: JSON.stringify({
          "@type": "Product",
          name: "กระเป๋าสะพายแฟชั่น | Shopee Thailand",
          image: "https://down-th.img.susercontent.com/file/th-11134207-7ras8-img01@resize_w450_nl.webp",
          offers: { price: "299" }
        })
      }
    ],
    script: [
      {
        textContent: '{"itemid":99887766,"images":["th-11134207-7ras8-img01","th-11134207-7ras8-img02","th-11134207-7ras8-img03"]}'
      }
    ],
    "picture source[srcset], img": [
      // Lazy background-tab thumbnail: currentSrc is empty, URL only in source srcset
      mkEl("SOURCE", { attrs: { srcset: "https://down-th.img.susercontent.com/file/th-11134207-7ras8-img04_tn@resize_w200_nl.webp 1x, https://down-th.img.susercontent.com/file/th-11134207-7ras8-img04@resize_w450_nl.webp 2x" }, top: 300 }),
      // Same image 01 as .jpg — should dedupe with img01, preferring non-webp
      mkEl("IMG", { src: "https://down-th.img.susercontent.com/file/th-11134207-7ras8-img01.jpg", top: 100 }),
      // Tiny badge icon — should be skipped
      mkEl("IMG", { src: "https://down-th.img.susercontent.com/file/th-11134207-7ras8-tinyicon.png", naturalWidth: 20, naturalHeight: 20, top: 100 }),
      // Unrelated similar product far below the gallery — should be skipped when top gallery already has multiple images
      mkEl("IMG", { src: "https://down-th.img.susercontent.com/file/th-11134207-7ras8-similar99.jpg", top: 2400 }),
    ],
    '[style*="susercontent"], [style*="cf.shopee"], [class*="gallery" i] div, [class*="thumb" i] div, [class*="slider" i] div, [class*="carousel" i] div': [
      mkEl("DIV", { attrs: { style: 'background-image: url("https://down-th.img.susercontent.com/file/th-11134207-7ras8-img05_tn")' }, top: 420 }),
      mkEl("DIV", { computedBg: 'url("https://cf.shopee.co.th/file/th-11134207-7ras8-img06_tn")', top: 440 }),
    ],
  };

  const scrape = loadScrapeShopeeGallery({
    location: { href: "https://shopee.co.th/product/12345/99887766", hostname: "shopee.co.th", pathname: "/product/12345/99887766" },
    window: { scrollTo() {} },
    getComputedStyle: (el) => ({ backgroundImage: el._computedBg || "" }),
    document: {
      querySelectorAll: (sel) => elements[sel] || [],
      querySelector: (sel) => {
        if (sel === 'meta[property="og:image"]') return { content: "https://down-th.img.susercontent.com/file/th-11134207-7ras8-img01" };
        return null;
      },
    },
  });

  const res = scrape(true, false);
  assert.equal(res.product.name, "กระเป๋าสะพายแฟชั่น");
  assert.equal(res.product.price, 299);
  assert.deepEqual(res.images, [
    "https://down-th.img.susercontent.com/file/th-11134207-7ras8-img01",
    "https://down-th.img.susercontent.com/file/th-11134207-7ras8-img02",
    "https://down-th.img.susercontent.com/file/th-11134207-7ras8-img03",
    "https://down-th.img.susercontent.com/file/th-11134207-7ras8-img04",
    "https://down-th.img.susercontent.com/file/th-11134207-7ras8-img05",
    "https://cf.shopee.co.th/file/th-11134207-7ras8-img06",
  ]);
});

test("readShopeeProductPage waits for gallery growth after first image instead of breaking early on redirect elapsed time", () => {
  assert.match(bgSource, /let firstImageSeenAt = 0;/);
  assert.match(bgSource, /let lastGrowthAt = 0;/);
  assert.match(bgSource, /images\.length === 1 && \(now - firstImageSeenAt >= 4500\)/);
  assert.match(bgSource, /images\.length >= 2 && \(now - lastGrowthAt >= 1500\)/);
});
