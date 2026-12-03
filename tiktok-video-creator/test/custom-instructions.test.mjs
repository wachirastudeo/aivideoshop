import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildCustomInstructionsDirection,
  buildImagePrompt,
  buildVideoPrompt,
  getDefaultSettings
} from "../modules/prompt-builder.js";
import { buildFlowStoryPrompts } from "../modules/flow-story.js";

test("empty custom instructions add nothing to image or video prompts", () => {
  const base = getDefaultSettings();
  assert.equal(buildCustomInstructionsDirection({ name: "แก้วน้ำ" }, base), "");
  assert.equal(buildCustomInstructionsDirection({ name: "แก้วน้ำ", customInstructions: "   " }, { ...base, customInstructions: "\n\t" }), "");
  assert.doesNotMatch(buildImagePrompt({ name: "แก้วน้ำ" }, base), /USER ADDITIONAL INSTRUCTIONS/);
  assert.doesNotMatch(buildVideoPrompt({ name: "แก้วน้ำ" }, base), /USER ADDITIONAL INSTRUCTIONS/);
});

test("global custom instructions reach image and video prompts across styles and providers", () => {
  const base = getDefaultSettings();
  const instruction = "ถือโชว์ใกล้กล้องมากขึ้น แสงแดดตอนเช้า soft warm sunlight";

  for (const videoStyle of ["testimonial", "still-motion", "boxed-motion", "fashion-selfie", "fashion-hanger-presenter", "hands-only"]) {
    const settings = { ...base, videoStyle, customInstructions: instruction };
    const imagePrompt = buildImagePrompt({ name: "เสื้อยืดผ้าฝ้าย" }, settings);
    const videoPrompt = buildVideoPrompt({ name: "เสื้อยืดผ้าฝ้าย" }, settings);
    assert.match(imagePrompt, /USER ADDITIONAL INSTRUCTIONS \(HIGH PRIORITY\): ถือโชว์ใกล้กล้องมากขึ้น แสงแดดตอนเช้า soft warm sunlight/);
    assert.match(videoPrompt, /USER ADDITIONAL INSTRUCTIONS \(HIGH PRIORITY\): ถือโชว์ใกล้กล้องมากขึ้น แสงแดดตอนเช้า soft warm sunlight/);
  }

  const metaFilmVideo = buildVideoPrompt(
    { name: "ฟิล์มหน้าจอ iPhone" },
    { ...base, generationProvider: "meta-ai", videoDuration: 10, customInstructions: "เน้นมุมมือติดฟิล์มช้าๆ" }
  );
  assert.match(metaFilmVideo, /USER ADDITIONAL INSTRUCTIONS \(HIGH PRIORITY\): เน้นมุมมือติดฟิล์มช้าๆ/);
});

test("per-product and global custom instructions combine and deduplicate", () => {
  const base = getDefaultSettings();
  const combined = buildVideoPrompt(
    { name: "กระเป๋าผ้า", customInstructions: "เปิดซิปโชว์ด้านใน" },
    { ...base, customInstructions: "ฉากโต๊ะไม้คลีนๆ" }
  );
  assert.match(combined, /USER ADDITIONAL INSTRUCTIONS \(HIGH PRIORITY\): ฉากโต๊ะไม้คลีนๆ \| เปิดซิปโชว์ด้านใน/);

  const deduped = buildCustomInstructionsDirection(
    { name: "กระเป๋าผ้า", customInstructions: "เน้นลายผ้าชัดๆ" },
    { ...base, customInstructions: "เน้นลายผ้าชัดๆ" }
  );
  assert.equal(deduped.match(/เน้นลายผ้าชัดๆ/g)?.length, 1);
});

test("multi-part Google Flow story prompts preserve user custom instructions", () => {
  const videoPrompt = buildVideoPrompt(
    { name: "แก้วเก็บความเย็น" },
    { ...getDefaultSettings(), customInstructions: "ห้ามหมุนแก้วเร็วเกินไป" }
  );
  const parts = buildFlowStoryPrompts(videoPrompt, 2, 8);
  assert.equal(parts.length, 2);
  for (const part of parts) {
    assert.match(part, /USER ADDITIONAL INSTRUCTIONS \(HIGH PRIORITY\): ห้ามหมุนแก้วเร็วเกินไป/);
  }
});

test("video tab exposes global and per-product custom instruction inputs", () => {
  const html = readFileSync(new URL("../tabs/tab-video.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../tabs/tab-video.js", import.meta.url), "utf8");
  assert.match(html, /id="custom-instructions"/);
  assert.match(js, /"custom-instructions"/);
  assert.match(js, /batch-custom-instructions/);
});
