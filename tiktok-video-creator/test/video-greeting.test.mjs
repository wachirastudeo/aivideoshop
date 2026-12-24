import { test } from "node:test";
import assert from "node:assert/strict";
import { buildVideoPrompt, VIDEO_STYLES, VIDEO_PRODUCT_MATCH_FIRST, getDefaultSettings } from "../modules/prompt-builder.js";

for (const style of VIDEO_STYLES) {
  test(`spoken greeting ban reaches ${style.id} video prompt`, () => {
    const prompt = buildVideoPrompt(
      { name: "เสื้อยืด", category: "fashion", hooks: ["สวัสดีค่ะ แนะนำสินค้านี้"] },
      { ...getDefaultSettings(), videoStyle: style.id }
    );
    assert.equal(prompt.split("\n")[1], VIDEO_PRODUCT_MATCH_FIRST);
    assert.ok(prompt.split("\n")[2].startsWith("SPOKEN DIALOGUE RULE:"));
    assert.ok(prompt.includes("ห้ามทักทาย"));
    assert.doesNotMatch(prompt, /สวัสดี|หวัดดี|สวัดดี|ดีจ้า/);
    assert.ok(prompt.includes("anywhere in dialogue or voiceover"));
    assert.ok(prompt.includes("Start directly with the product hook"));
  });
}
for (const generationProvider of ["meta-ai", "flow"]) {
  test(generationProvider + " targets one concrete use case and keeps music-only silent", () => {
    const settings = { ...getDefaultSettings(), generationProvider, audioMode: "voiceover" };
    for (const [name, audience] of [
      ["ซิมรายปี AIS", "ไม่อยากต่อแพ็กบ่อย"],
      ["กระเป๋าสะพายข้าง", "เดินตลาด"],
      ["กระเป๋าสะพายข้าง ใส่แท็บเล็ต", "พกแท็บเล็ตไปทำงาน"],
      ["ถุงเท้ากันทาก", "เดินป่าช่วงหน้าฝน"],
      ["ของใช้ในครัว", "เลือกจากชนิดสินค้า"]
    ]) {
      const prompt = buildVideoPrompt({ name }, settings);
      assert.ok(prompt.includes("REVIEW AUDIENCE: ") && prompt.includes(audience), name);
      assert.doesNotMatch(prompt, /สวัสดี|หวัดดี/);
      assert.doesNotMatch(buildVideoPrompt({ name }, { ...settings, audioMode: "music_only" }), /REVIEW AUDIENCE:/);
    }
  });
}
