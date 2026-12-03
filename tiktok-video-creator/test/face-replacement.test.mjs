import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDistinctPresenterFaceLock,
  buildImagePrompt,
  buildVideoPrompt,
  getDefaultSettings
} from "../modules/prompt-builder.js";
import { buildFlowStoryPrompts } from "../modules/flow-story.js";

test("visible presenter prompts enforce a completely different person and concrete target face across product categories", () => {
  const base = getDefaultSettings();
  const products = [
    { name: "เซรั่มบำรุงผิวหน้า", category: "สกินแคร์" },
    { name: "กระเป๋าสะพายข้างผู้หญิง", category: "กระเป๋า" },
    { name: "เสื้อยืดผ้าฝ้ายผู้หญิง", category: "เสื้อผ้าผู้หญิง" },
    { name: "เสื้อเชิ้ตผู้ชายแขนยาว", category: "เสื้อผ้าผู้ชาย" }
  ];

  for (const product of products) {
    const img = buildImagePrompt(product, base);
    const vid = buildVideoPrompt(product, base);
    assert.match(img, /DIFFERENT PERSON LOCK \(หน้าตาต้องต่างจากภาพต้นฉบับโดยสิ้นเชิง ห้ามคล้ายเด็ดขาด\)/);
    assert.match(vid, /DIFFERENT PERSON LOCK \(หน้าตาต้องต่างจากภาพต้นฉบับโดยสิ้นเชิง ห้ามคล้ายเด็ดขาด\)/);
    assert.match(img, /never keep source faces\/people/i);
  }
});

test("fashion hanger presenter leads with distinct face lock in both image and video prompts", () => {
  const settings = { ...getDefaultSettings(), videoStyle: "fashion-hanger-presenter", presenter: "woman" };
  const product = { name: "เสื้อครอปไหมพรม", category: "เสื้อผ้าผู้หญิง" };
  const img = buildImagePrompt(product, settings);
  const vid = buildVideoPrompt(product, settings);
  assert.match(img, /DIFFERENT PERSON LOCK[\s\S]*unrelated Thai woman/);
  assert.match(vid, /DIFFERENT PERSON LOCK[\s\S]*unrelated Thai woman/);
});

test("fashion selfie enforces a different person without contradicting phone-over-face coverage", () => {
  const settings = { ...getDefaultSettings(), videoStyle: "fashion-selfie", presenter: "woman" };
  const product = { name: "เดรสยาวสีขาว", category: "เสื้อผ้าผู้หญิง" };
  const img = buildImagePrompt(product, settings);
  const vid = buildVideoPrompt(product, settings);
  assert.match(img, /DIFFERENT PERSON LOCK \(คนละคนกับภาพต้นฉบับโดยสิ้นเชิง\)[\s\S]*phone fully covering the face/);
  assert.match(vid, /DIFFERENT PERSON LOCK \(คนละคนกับภาพต้นฉบับโดยสิ้นเชิง\)[\s\S]*phone fully covering the face/);
});

test("non-face modes do not receive a presenter face lock", () => {
  const base = getDefaultSettings();
  assert.equal(buildDistinctPresenterFaceLock({ name: "แก้วน้ำ" }, { ...base, presenter: "none" }), "");
  assert.equal(buildDistinctPresenterFaceLock({ name: "แก้วน้ำ" }, { ...base, videoStyle: "hands-only" }), "");
  assert.equal(buildDistinctPresenterFaceLock({ name: "แก้วน้ำ" }, { ...base, videoStyle: "still-motion" }), "");
  assert.equal(buildDistinctPresenterFaceLock({ name: "แก้วน้ำ" }, { ...base, videoStyle: "boxed-motion" }), "");
  assert.equal(buildDistinctPresenterFaceLock({ name: "กางเกงยีนส์" }, { ...base, cameraFraming: "lower_body" }), "");
});

test("uploaded model reference excludes product listing face while keeping uploaded model", () => {
  const lock = buildDistinctPresenterFaceLock(
    { name: "เสื้อยืดผู้หญิง" },
    { ...getDefaultSettings(), presenter: "woman", modelRefImage: "data:image/png;base64,abc" }
  );
  assert.match(lock, /SOURCE PRODUCT FACE EXCLUSION[\s\S]*uploaded model reference face/);
});

test("combined product-only still explicitly strips source people", () => {
  const img = buildImagePrompt(
    { name: "เซรั่มบำรุงผิวหน้า", category: "สกินแคร์" },
    { ...getDefaultSettings(), flowGenMode: "combined", presenter: "woman" }
  );
  assert.match(img, /Remove any source person or face; show product only/);
});

test("multi-part story prompts preserve the different-person face lock across every part", () => {
  const videoPrompt = buildVideoPrompt(
    { name: "ครีมกันแดดทาหน้า", category: "สกินแคร์" },
    { ...getDefaultSettings(), presenter: "woman" }
  );
  const parts = buildFlowStoryPrompts(videoPrompt, 2, 8);
  assert.equal(parts.length, 2);
  for (const part of parts) {
    assert.match(part, /DIFFERENT PERSON LOCK \(หน้าตาต้องต่างจากภาพต้นฉบับโดยสิ้นเชิง ห้ามคล้ายเด็ดขาด\)/);
  }
});
