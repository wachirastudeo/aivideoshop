/**
 * facebook-reels-automation.js
 * Content script สำหรับ automate หน้า Facebook Reels Create (facebook.com/reels/create)
 * และการแปะลิงก์ Shopee Affiliate ในคอมเมนต์แรกหลังโพสต์
 */

let fbIsRunning = false;
let fbStopRequested = false;

const FB_CHUNKS = new Map();
const FB_COMPLETED_CHUNKS = new Map();

const FB_BUTTON_LABELS = {
  next: ["next", "ถัดไป"],
  publish: ["publish", "share", "share reel", "post", "schedule", "เผยแพร่", "แชร์", "แชร์คลิป reels", "โพสต์", "กำหนดเวลา"],
  addProduct: ["เพิ่มสินค้า", "เพิ่มสินค้าแอฟฟิลิเอต", "แท็กสินค้า", "add products", "add product", "tag products", "add affiliate products", "add affiliate link"],
  scheduleRow: ["ตัวเลือกการกำหนดเวลา", "scheduling options", "schedule options"],
  scheduleLater: ["กำหนดเวลาเป็นภายหลัง", "schedule for later", "schedule later"],
  save: ["บันทึก", "save", "เสร็จสิ้น", "done"],
  done: ["เสร็จสิ้น", "done", "บันทึก", "save"],
  commentButton: ["comment", "comments", "แสดงความคิดเห็น", "ความคิดเห็น"],
  submitComment: ["comment", "send", "post", "ส่ง", "แสดงความคิดเห็น", "โพสต์"]
};

const FB_THAI_MONTHS_SHORT = [
  "ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.",
  "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."
];

const FB_THAI_MONTHS_FULL = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"
];

const FB_ENG_MONTHS_FULL = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december"
];

const FB_CAPTION_PLACEHOLDERS = [
  "describe your reel",
  "write a caption",
  "add a description",
  "อธิบายคลิป",
  "คำอธิบาย",
  "เขียนคำอธิบาย",
  "เขียนแคปชั่น"
];

const FB_COMMENT_PLACEHOLDERS = [
  "write a comment",
  "write a public comment",
  "add a comment",
  "comment as",
  "เขียนความคิดเห็น",
  "แสดงความคิดเห็น",
  "เพิ่มความคิดเห็น"
];

if (globalThis.__facebookReelsListenerAdded) {
  console.log("[FacebookReels] listener already registered — skip duplicate");
} else {
  globalThis.__facebookReelsListenerAdded = true;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === "FACEBOOK_PING") {
      sendResponse({ pong: true });
      return true;
    }
    if (message.type === "CHUNK_INIT") {
      const { key, totalChunks, totalSize } = message.payload || {};
      FB_CHUNKS.set(key, {
        chunks: new Array(totalChunks),
        totalChunks,
        received: 0,
        totalSize
      });
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === "CHUNK_PUSH") {
      const { key, index, data } = message.payload || {};
      const session = FB_CHUNKS.get(key);
      if (!session) {
        sendResponse({ ok: false, error: "chunk session not found" });
        return false;
      }
      if (typeof session.chunks[index] !== "string") session.received += 1;
      session.chunks[index] = data;
      sendResponse({ ok: true, received: session.received });
      return false;
    }
    if (message.type === "CHUNK_DONE") {
      const { key } = message.payload || {};
      const session = FB_CHUNKS.get(key);
      if (!session) {
        sendResponse({ ok: false, error: "chunk session not found" });
        return false;
      }
      if (session.chunks.some((chunk) => typeof chunk !== "string")) {
        sendResponse({ ok: false, error: `missing chunks: ${session.received}/${session.totalChunks}` });
        return false;
      }
      FB_COMPLETED_CHUNKS.set(key, session.chunks.join(""));
      FB_CHUNKS.delete(key);
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === "FACEBOOK_UPLOAD_REEL") {
      sendResponse({ ok: true, started: true });
      handleFacebookReelUpload(message.payload)
        .catch((err) => {
          if (err?.code === "STOP_REQUESTED") {
            sendDone({ success: true, stopped: true, jobId: message.payload?.jobId || "" });
            return;
          }
          const error = err instanceof Error ? err.message : String(err);
          sendDone({ success: false, error, jobId: message.payload?.jobId || "" });
        });
      return false;
    }
    if (message.type === "FACEBOOK_POST_FIRST_COMMENT") {
      handlePostFirstComment(message.payload)
        .then((result) => sendResponse({ ok: true, ...result }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    if (message.type === "FACEBOOK_STOP") {
      fbStopRequested = true;
      fbIsRunning = false;
      sendResponse({ ok: true });
      return true;
    }
  });
}

// ──────────────────────────────────────────────
// MAIN REEL UPLOAD PIPELINE
// ──────────────────────────────────────────────

async function handleFacebookReelUpload(payload = {}) {
  if (fbIsRunning) throw new Error("กำลังอัปโหลด Facebook Reels อยู่แล้ว");
  fbIsRunning = true;
  fbStopRequested = false;

  try {
    assertNotStopped();
    logFb("เริ่มขั้นตอนอัปโหลด Facebook Reels...");

    if (isFacebookLoginPage()) {
      throw new Error("ยังไม่ได้เข้าสู่ระบบ Facebook กรุณา Login ก่อนดำเนินการ");
    }

    const {
      jobId = "",
      videoUrl = "",
      filename = "shopee_reel.mp4",
      caption = "",
      productUrl = "",
      productName = "",
      firstComment = "",
      scheduleTime = ""
    } = payload;

    if (!videoUrl) throw new Error("ไม่พบข้อมูลวิดีโอ (videoUrl)");

    // 1. แปลงข้อมูลวิดีโอเป็น File และอัปโหลดเข้า <input type="file">
    const file = await resolveVideoFile(videoUrl, filename);
    assertNotStopped();

    const fileInput = await waitFor(() => findVideoFileInput(), 20000, "ไม่พบช่องอัปโหลดวิดีโอบนหน้า Facebook Reels");
    logFb(`พบช่องอัปโหลดไฟล์ กำลังแนบไฟล์ ${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)...`);
    attachFileToInput(fileInput, file);
    await sleep(2500);
    assertNotStopped();

    // 2. กดปุ่ม "ถัดไป / Next" ตามขั้นตอนของ Facebook Reels Wizard จนกว่าจะเจอช่องแคปชั่น
    await advanceReelsWizardToCaptionStep();
    assertNotStopped();

    // 3. กรอกแคปชั่น (และลิงก์ถ้าตั้งค่าให้อยู่ในแคปชั่น)
    if (caption) {
      logFb("กำลังกรอกแคปชั่นและแฮชแท็ก...");
      const editor = await waitFor(() => findCaptionEditor(), 25000, "ไม่พบช่องกรอกคำอธิบาย (Caption) ของ Facebook Reels");
      await fillFacebookEditable(editor, caption);
      await sleep(1000);
    }
    assertNotStopped();

    // 3.2 บนหน้า facebook.com/reels/create แบบ 2 ขั้นตอน (แก้ไข › การตั้งค่า):
    // ช่องแคปชั่นอยู่ในขั้น "แก้ไข" ส่วนปุ่ม "เพิ่มสินค้า" / "กำหนดเวลา" / "โพสต์" อยู่ในขั้น "การตั้งค่า"
    // ถ้ายังมีปุ่ม "ถัดไป / Next" และยังไม่เห็นปุ่ม "เพิ่มสินค้า" หรือ "โพสต์" ให้กด "ถัดไป" เข้าสู่ขั้นการตั้งค่าก่อน
    await advanceToReelsSettingsStep(Boolean(productUrl));
    assertNotStopped();

    // 3.5 กดปุ่ม "เพิ่มสินค้า" (เพิ่มสินค้าแอฟฟิลิเอต) และใส่ลิงก์ Shopee + ชื่อลิงก์ → กด "บันทึก"
    if (productUrl) {
      await attachFacebookAffiliateProduct({ productUrl, productName });
      await sleep(1000);
    }
    assertNotStopped();

    // 3.8 ถ้าเลือกโหมดตั้งเวลา ให้เปิด "ตัวเลือกการกำหนดเวลา" → "กำหนดเวลาเป็นภายหลัง" → ตั้งวันและเวลา → "เสร็จสิ้น"
    const isScheduled = Boolean(String(scheduleTime || "").trim());
    if (isScheduled) {
      await applyFacebookSchedule(scheduleTime);
      await sleep(1000);
    }
    assertNotStopped();

    // 4. รอปุ่ม โพสต์ / กำหนดเวลา / Publish พร้อมใช้งาน แล้วกดส่ง
    logFb("กำลังรอปุ่มโพสต์/กำหนดเวลา (Post / Schedule / Publish) พร้อมใช้งาน...");
    // Some layouts return to an intermediate step after saving the product.
    let advanced = false;
    const publishBtn = await waitFor(
      () => {
        const next = findWizardNext();
        if (!advanced && next && reelComposerRoot() !== document) {
          advanced = true;
          logFb("กดถัดไปหลังบันทึกสินค้าเพื่อเปิดหน้าโพสต์");
          next.click();
          return null;
        }
        return findReelPublishButton(isScheduled);
      },
      90000,
      "ปุ่มโพสต์/กำหนดเวลา ของ Facebook Reels ไม่พร้อมใช้งาน"
    );
    assertNotStopped();

    logFb("กดเผยแพร่ Facebook Reels แล้วรอผล");
    publishBtn.scrollIntoView({ block: "center" });
    publishBtn.click();

    // 5. รอให้การส่งโพสต์เสร็จ (URL เปลี่ยน หรือขึ้นข้อความประมวลผล/เผยแพร่สำเร็จ)
    const publishedInfo = await waitForReelSubmission(90000);
    assertNotStopped();
    logFb(`ส่งโพสต์ Facebook Reels แล้ว (${publishedInfo.reason})`);

    // 6. แจ้ง background เพื่อไปแปะคอมเมนต์แรก (ถ้ามีและไม่ได้ตั้งเวลาล่วงหน้า) หรือปิดงาน
    await chrome.runtime.sendMessage({
      type: "FACEBOOK_REEL_PUBLISHED",
      payload: {
        jobId,
        firstComment: isScheduled ? "" : String(firstComment || "").trim(),
        scheduled: isScheduled,
        scheduleTime: isScheduled ? String(scheduleTime).trim() : "",
        currentUrl: location.href
      }
    });
  } finally {
    fbIsRunning = false;
  }
}

async function advanceReelsWizardToCaptionStep() {
  const maxSteps = 4;
  for (let step = 0; step < maxSteps; step += 1) {
    assertNotStopped();

    // ถ้าเจอช่องกรอกแคปชั่นแล้ว หยุดกด Next ทันที
    if (findCaptionEditor()) {
      logFb("เข้าสู่หน้ากรอกคำอธิบาย (Caption) แล้ว");
      return;
    }

    // รอปุ่ม Next / ถัดไป ที่เปิดใช้งาน (วิดีโออาจใช้เวลาโหลด/ประมวลผลก่อน)
    const nextBtn = await waitFor(
      () => findCaptionEditor() || findWizardNext(),
      step === 0 ? 60000 : 20000,
      null
    );

    if (findCaptionEditor()) {
      logFb("เข้าสู่หน้ากรอกคำอธิบาย (Caption) แล้ว");
      return;
    }

    if (!nextBtn) {
      // เผื่อหน้าจออยู่หน้ากรอกแคปชั่นแล้วแต่ยังเรนเดอร์ไม่เสร็จ
      await sleep(1500);
      continue;
    }

    logFb(`กำลังกดปุ่ม "${getElementLabel(nextBtn)}" (ขั้นที่ ${step + 1})...`);
    await clickElementReliably(nextBtn);
    await sleep(2200);
  }
}

function reelComposerRoot() {
  const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(isElementVisible);
  return dialogs.reverse().find(el => /reels?|คลิป|เพิ่มสินค้า|add products?/i.test(
    (el.getAttribute("aria-label") || "") + " " + el.innerText
  )) || dialogs[0] || document;
}

function findWizardNext() {
  return [...reelComposerRoot().querySelectorAll('button, [role="button"]')].find(el =>
    isElementVisible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true" &&
    FB_BUTTON_LABELS.next.includes(getElementLabel(el).toLowerCase())
  );
}

async function advanceToReelsSettingsStep(needsProduct) {
  const deadline = Date.now() + 30000;
  let clicks = 0;
  while (Date.now() < deadline) {
    assertNotStopped();
    if (findAddProductRow()) return;
    const next = findWizardNext();
    if (next && clicks < 3) {
      logFb("กดถัดไปเพื่อเปิดการตั้งค่า Reels");
      await clickElementReliably(next);
      clicks++;
      await sleep(2200);
      continue;
    }
    if (!needsProduct && !next && (findReelPublishButton(false) || findReelPublishButton(true))) return;
    await sleep(500);
  }
  if (findWizardNext()) throw new Error("Facebook ยังอยู่หน้าแก้ไขคลิป กดถัดไปไม่สำเร็จ");
}

async function attachFacebookAffiliateProduct({ productUrl = "", productName = "" } = {}) {
  const cleanUrl = String(productUrl || "").trim();
  if (!cleanUrl) return { attached: false, reason: "no_url" };

  try {
    logFb("กำลังค้นหาปุ่ม 'เพิ่มสินค้า' (Affiliate) บนหน้า Facebook Reels...");
    const addProductBtn = await waitFor(
      () => findAddProductRow(),
      8000,
      null
    );

    if (!addProductBtn) {
      throw new Error("ไม่พบปุ่มเพิ่มสินค้าใน Facebook Reels หยุดก่อนโพสต์เพื่อป้องกันลิงก์หาย");
    }

    logFb(`พบปุ่ม "${getElementLabel(addProductBtn).slice(0, 40)}" กำลังกดเปิดหน้าต่างเพิ่มสินค้าแอฟฟิลิเอต...`);
    await clickElementReliably(addProductBtn);
    await sleep(1500);
    assertNotStopped();

    // รอช่องกรอก URL ในหน้าต่าง "เพิ่มสินค้าแอฟฟิลิเอต"
    let urlInput = await waitFor(() => findAffiliateUrlInput(cleanUrl), 12000,
      "ไม่พบช่องกรอก URL ในหน้าต่างเพิ่มสินค้าแอฟฟิลิเอต");
    // Facebook may replace the input when validating the link.
    for (let attempt = 0; attempt < 3; attempt++) {
      assertNotStopped();
      const previous = urlInput;
      const alreadyFilled = getEditableText(urlInput) === cleanUrl;
      if (urlInput && getEditableText(urlInput) !== cleanUrl && !urlInput.readOnly && isElementEnabled(urlInput)) {
        await fillFacebookTextInput(urlInput, cleanUrl);
        if (urlInput.isConnected) urlInput.blur();
      }
      await sleep(700);
      urlInput = findAffiliateUrlInput(cleanUrl);
      if (getEditableText(urlInput) === cleanUrl) {
        if (alreadyFilled || urlInput === previous || findAffiliateSaveButton(urlInput)) break;
        if (!urlInput.readOnly && isElementEnabled(urlInput)) urlInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    if (getEditableText(urlInput) !== cleanUrl) {
      throw new Error("กรอก URL สินค้าไม่สำเร็จ กรุณาตรวจสอบช่อง URL ใน Facebook");
    }

    const cleanTitle = String(productName || "").trim().slice(0, 60).trim();
    if (!cleanTitle) throw new Error("ไม่มีชื่อสินค้า หยุดก่อนบันทึกลิงก์ Facebook");
    const currentTitle = () => {
      const current = findAffiliateUrlInput(cleanUrl);
      return current && findAffiliateTitleInput(current);
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      assertNotStopped();
      const field = await waitFor(currentTitle, 6000, "ไม่พบช่องชื่อลิงก์สินค้าใน Facebook");
      if (getEditableText(field) !== cleanTitle) {
        await fillFacebookTextInput(field, cleanTitle);
        if (field.isConnected) field.blur();
      }
      await sleep(500);
      if (getEditableText(currentTitle()) === cleanTitle) break;
    }
    if (getEditableText(currentTitle()) !== cleanTitle) {
      throw new Error("กรอกชื่อสินค้าไม่สำเร็จ หยุดก่อนบันทึกลิงก์ Facebook");
    }

    // รอปุ่ม "บันทึก / Save" ในหน้าต่างเพิ่มสินค้าแอฟฟิลิเอตเปิดใช้งาน แล้วกด
    const saveBtn = await waitFor(
      () => {
        const current = findAffiliateUrlInput(cleanUrl);
        if (!current || getEditableText(current) !== cleanUrl) return false;
        const save = findAffiliateSaveButton(current);
        if (save) {
          if (getEditableText(findAffiliateTitleInput(current)) !== cleanTitle) {
            throw new Error("ชื่อสินค้าเปลี่ยนก่อนบันทึก หยุดโพสต์ Facebook");
          }
          return save;
        }
        const modal = current.closest('[role="dialog"]') || findAffiliateModalRoot();
        if (modal !== document && /โดเมนที่ได้รับการอนุมัติ|approved domains/i.test(modal.innerText)) {
          throw new Error("Facebook ไม่รับโดเมน " + new URL(cleanUrl).hostname +
            " กรุณาใส่ลิงก์ Shopee Affiliate ที่ Facebook รองรับในคิวสินค้านี้");
        }
        return false;
      },
      7000,
      null
    );
    assertNotStopped();

    if (!saveBtn) throw new Error("Facebook ไม่เปิดให้บันทึกลิงก์สินค้า จึงหยุดก่อนโพสต์");
    assertNotStopped();

    logFb(`กำลังกดปุ่ม "${getElementLabel(saveBtn)}" เพื่อบันทึกลิงก์สินค้าแอฟฟิลิเอต...`);
    await clickElementReliably(saveBtn);

    // รอให้หน้าต่างเพิ่มสินค้าแอฟฟิลิเอตปิดกลับไปหน้าใส่แคปชั่น
    await waitFor(
      () => !isElementVisible(saveBtn) && !isElementVisible(urlInput),
      10000,
      "Facebook ยังไม่ปิดหน้าต่างบันทึกลิงก์สินค้า"
    );
    await sleep(1000);
    logFb("เพิ่มสินค้าแอฟฟิลิเอตลงใน Reels สำเร็จ ✅");
    return { attached: true };
  } catch (err) {
    if (err?.code === "STOP_REQUESTED") throw err;
    logFb(`แจ้งเตือนขั้นตอนเพิ่มสินค้าแอฟฟิลิเอต: ${err?.message || err}`);
    throw err;
  }
}

function findAddProductRow() {
  const targets = FB_BUTTON_LABELS.addProduct.map((t) => t.toLowerCase());
  const root = reelComposerRoot();
  const rows = root.querySelectorAll('button, [role="button"], [role="menuitem"], [role="option"], [role="link"], a, [tabindex]');
  for (const el of rows) {
    if (!isElementVisible(el) || el.disabled || el.getAttribute("aria-disabled") === "true") continue;
    const labels = [getElementLabel(el), el.innerText].map(value =>
      (value || "").replace(/[\u200b-\u200f]/g, "").replace(/\s+/g, " ").trim().toLowerCase()
    );
    if (labels.some(label => label.length < 220 && targets.some(t => label.startsWith(t)))) return el;
  }
  return null;
}

function findAffiliateModalRoot() {
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"]')).filter(isElementVisible);
  for (let i = dialogs.length - 1; i >= 0; i -= 1) {
    const text = (dialogs[i].innerText || "").toLowerCase();
    if (/เพิ่มสินค้าแอฟฟิลิเอต|เพิ่มลิงก์สินค้า|affiliate|add product link|add affiliate/i.test(text)) {
      return dialogs[i];
    }
  }
  // Fallback: หา container ที่ครอบหัวข้อ "เพิ่มสินค้าแอฟฟิลิเอต" / "เพิ่มลิงก์สินค้า"
  const headings = Array.from(document.querySelectorAll("h1, h2, h3, span, div")).filter((el) => {
    if (!isElementVisible(el) || el.children.length > 2) return false;
    const t = String(el.innerText || "").trim();
    return /^(?:เพิ่มสินค้าแอฟฟิลิเอต|เพิ่มลิงก์สินค้า|add affiliate products|add product link)$/i.test(t);
  });
  if (headings.length > 0) {
    let container = headings[headings.length - 1].parentElement;
    for (let depth = 0; container && depth < 8; depth += 1) {
      if (container.querySelector('input:not([type="hidden"]):not([type="file"]), textarea, [role="textbox"]')) {
        return container;
      }
      container = container.parentElement;
    }
  }
  return document;
}

function getAffiliateEditableCandidates(root) {
  const selector = 'input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable="true"], [contenteditable="plaintext-only"]';
  return Array.from(root.querySelectorAll(selector)).filter((el) => {
    if (!isElementVisible(el) || !isElementEnabled(el) || el.readOnly || el.closest('[aria-hidden="true"]')) return false;
    // ไม่หยิบช่องแคปชั่นหลักของ Reels มาใช้ผิดที่
    const meta = [el.getAttribute("aria-label"), el.getAttribute("aria-placeholder"), el.getAttribute("placeholder")]
      .filter(Boolean).join(" ").toLowerCase();
    if (FB_CAPTION_PLACEHOLDERS.some((p) => meta.includes(p))) return false;
    return true;
  });
}

function affiliateFieldKind(el) {
  const labels = (el.getAttribute("aria-labelledby") || "").split(/\s+/)
    .map(id => id && document.getElementById(id)?.textContent);
  const direct = ["aria-label", "aria-placeholder", "placeholder", "name"]
    .map(attr => el.getAttribute(attr));
  direct.push(...labels, ...Array.from(el.labels || [], label => label.innerText));
  if (el.type === "url") return "url";
  // Never combine labels from a wrapper shared by the title and URL.
  for (const text of direct.filter(Boolean)) {
    if (/ชื่อลิง[กค]์|link (title|name)|title|ชื่อสินค้า/i.test(text)) return "title";
    if (/url|ลิง[กค]์สินค้า|product link|affiliate link|https?:\/\//i.test(text)) return "url";
  }
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    if (parent.querySelectorAll('input,textarea,[contenteditable="true"]').length > 1) break;
    const text = parent.innerText || "";
    if (/ชื่อลิง[กค]์|link (title|name)|title|ชื่อสินค้า/i.test(text)) return "title";
    if (/url|ลิง[กค]์สินค้า|product link/i.test(text)) return "url";
    if (parent.matches('[role="dialog"],body')) break;
  }
  return "";
}

function findAffiliateUrlInput(expectedUrl = "") {
  // Facebook can populate the product link from the caption before the form opens.
  // Read the existing value even when the field is locked during validation.
  if (expectedUrl) {
    for (const field of document.querySelectorAll('input:not([type="hidden"]), textarea, [role="textbox"]')) {
      if (!isElementVisible(field) || getEditableText(field) !== expectedUrl) continue;
      const dialog = field.closest('[role="dialog"]');
      if (!dialog || !/เพิ่มลิงก์สินค้า|เพิ่มสินค้าแอฟฟิลิเอต|add product link|add affiliate/i.test(dialog.innerText)) continue;
      if (affiliateFieldKind(field) === "title" || field.type === "search") continue;
      if (field.isContentEditable && affiliateFieldKind(field) !== "url") continue;
      return field;
    }
  }
  const root = findAffiliateModalRoot();
  const inputs = getAffiliateEditableCandidates(root);
  const explicit = inputs.find(el => affiliateFieldKind(el) === "url");
  if (explicit) return explicit;
  if (root === document) return null;
  const unknown = inputs.filter(el => !affiliateFieldKind(el) && el.type !== "search");
  return unknown.length === 1 ? unknown[0] : null;
}

function findAffiliateTitleInput(urlInput) {
  const root = urlInput.closest('[role="dialog"]') || findAffiliateModalRoot();
  if (root === document) return null;
  return getAffiliateEditableCandidates(root).find(el =>
    el !== urlInput && affiliateFieldKind(el) === "title") || null;
}

function findAffiliateSaveButton(urlInput) {
  const root = urlInput?.closest('[role="dialog"]') || findAffiliateModalRoot();
  const targets = FB_BUTTON_LABELS.save.map((t) => t.toLowerCase());
  const candidates = Array.from(root.querySelectorAll('[role="button"], button'))
    .filter((el) => isElementVisible(el) && isElementEnabled(el));

  for (const el of candidates) {
    const label = getElementLabel(el).toLowerCase();
    if (targets.includes(label)) return el;
  }
  return null;
}

async function fillFacebookTextInput(input, value) {
  const cleanText = String(value || "").trim();
  if (!input || !cleanText) return;

  if (input.isContentEditable) {
    return fillFacebookEditable(input, cleanText);
  }

  input.scrollIntoView({ behavior: "instant", block: "center" });
  await sleep(150);
  input.focus?.();
  await clickElementReliably(input);
  input.focus?.();
  await sleep(200);

  // วิธีที่ 1: CDP Input.insertText (React บน Facebook รับ event ครบที่สุด)
  try {
    const cdpRes = await chrome.runtime.sendMessage({
      type: "FACEBOOK_INSERT_TEXT",
      payload: { text: cleanText, clear: true }
    });
    if (cdpRes?.inserted) {
      await sleep(250);
      if (String(input.value || "").trim() === cleanText) return;
    }
  } catch (_) {}

  // วิธีที่ 2: select + execCommand("insertText")
  try {
    input.focus?.();
    input.select?.();
    document.execCommand("insertText", false, cleanText);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: cleanText }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(200);
    if (String(input.value || "").trim() === cleanText) return;
  } catch (_) {}

  // วิธีที่ 3: React native value setter + InputEvent/change event
  const proto = input.tagName === "TEXTAREA"
    ? window.HTMLTextAreaElement.prototype
    : window.HTMLInputElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (nativeSetter) {
    nativeSetter.call(input, cleanText);
  } else {
    input.value = cleanText;
  }
  input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: cleanText }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

// ──────────────────────────────────────────────
// SCHEDULE MODAL AUTOMATION
// ──────────────────────────────────────────────

async function applyFacebookSchedule(scheduleTimeStr) {
  const targetDate = parseIsoLocalDateTime(scheduleTimeStr);
  if (!targetDate) {
    throw new Error(`รูปแบบวันเวลาตั้งโพสต์ไม่ถูกต้อง: ${scheduleTimeStr}`);
  }

  logFb(`กำลังตั้งเวลาโพสต์ Facebook Reels: ${scheduleTimeStr}`);

  // 1. หาและกดแถว "ตัวเลือกการกำหนดเวลา" (อาจต้องเลื่อนลงในแผงด้านซ้ายก่อน)
  const scheduleRow = await waitFor(() => findScheduleRow(), 10000, "ไม่พบเมนู 'ตัวเลือกการกำหนดเวลา' บนหน้า Facebook Reels");
  await clickElementReliably(scheduleRow);
  await sleep(1400);
  assertNotStopped();

  // 2. กดเลือก radio "กำหนดเวลาเป็นภายหลัง"
  const laterOption = await waitFor(
    () => findScheduleLaterOption(),
    10000,
    "ไม่พบตัวเลือก 'กำหนดเวลาเป็นภายหลัง' ในหน้าต่างตั้งเวลา"
  );
  await clickElementReliably(laterOption);
  await sleep(1000);
  assertNotStopped();

  // 3. ตั้งค่า "วันที่"
  const dateInput = await waitFor(() => findScheduleDateInput(), 8000, "ไม่พบช่องเลือก 'วันที่'");
  await setFacebookScheduleDate(dateInput, targetDate);
  await sleep(600);
  assertNotStopped();

  // 4. ตั้งค่า "เวลา" (HH:MM)
  const timeInput = await waitFor(() => findScheduleTimeInput(dateInput), 8000, "ไม่พบช่องเลือก 'เวลา'");
  await setFacebookScheduleTime(timeInput, targetDate);
  await sleep(600);
  assertNotStopped();

  // 5. กดปุ่ม "เสร็จสิ้น" ในหน้าต่าง "ตัวเลือกการกำหนดเวลา"
  const doneBtn = await waitFor(
    () => findScheduleDoneButton(timeInput),
    8000,
    "ไม่พบปุ่ม 'เสร็จสิ้น' ในหน้าต่างตัวเลือกการกำหนดเวลา"
  );
  logFb(`กำลังกดปุ่ม "${getElementLabel(doneBtn)}" เพื่อยืนยันเวลาโพสต์...`);
  await clickElementReliably(doneBtn);

  // รอหน้าต่างตั้งเวลาปิดกลับไปหน้าใส่แคปชั่น
  await waitFor(() => !findScheduleLaterOption() || Boolean(findCaptionEditor()), 10000, null);
  await sleep(1000);
  logFb("ตั้งเวลาโพสต์ Facebook Reels เรียบร้อย ✅");
}

function parseIsoLocalDateTime(str) {
  const match = String(str || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})/);
  if (!match) return null;
  const dt = new Date(
    parseInt(match[1], 10),
    parseInt(match[2], 10) - 1,
    parseInt(match[3], 10),
    parseInt(match[4], 10),
    parseInt(match[5], 10),
    0,
    0
  );
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function findScheduleRow() {
  const targets = FB_BUTTON_LABELS.scheduleRow.map((t) => t.toLowerCase());
  const candidates = Array.from(document.querySelectorAll('div[role="button"], button, a[role="button"]'));

  for (const el of candidates) {
    if (!el.isConnected || !isElementEnabled(el)) continue;
    const label = getElementLabel(el).toLowerCase();
    if (!label || label.length > 160) continue;
    if (targets.some((t) => label.includes(t))) {
      el.scrollIntoView({ behavior: "instant", block: "center" });
      if (isElementVisible(el)) return el;
    }
  }
  return null;
}

function findScheduleModalRoot() {
  const dialogs = Array.from(document.querySelectorAll('div[role="dialog"]')).filter(isElementVisible);
  for (let i = dialogs.length - 1; i >= 0; i -= 1) {
    const text = (dialogs[i].innerText || "").toLowerCase();
    if (/ตัวเลือกการกำหนดเวลา|กำหนดเวลาเป็นภายหลัง|scheduling options|schedule for later/i.test(text)) {
      return dialogs[i];
    }
  }
  return document;
}

function findScheduleLaterOption() {
  const root = findScheduleModalRoot();
  const targets = FB_BUTTON_LABELS.scheduleLater.map((t) => t.toLowerCase());
  const candidates = Array.from(
    root.querySelectorAll('div[role="radio"], label, div[role="button"], input[type="radio"]')
  ).filter(isElementVisible);

  for (const el of candidates) {
    const text = (getElementLabel(el) || el.closest("label")?.innerText || "").toLowerCase();
    if (targets.some((t) => text.includes(t))) {
      return el;
    }
  }
  return null;
}

function findScheduleDateInput() {
  const root = findScheduleModalRoot();
  const inputs = Array.from(
    root.querySelectorAll('input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"])')
  ).filter(isElementVisible);

  for (const input of inputs) {
    const meta = [
      input.getAttribute("aria-label"),
      input.getAttribute("placeholder"),
      input.closest("label")?.innerText,
      input.parentElement?.innerText
    ].filter(Boolean).join(" ").toLowerCase();
    if (/วันที่|\bdate\b/i.test(meta)) return input;
  }
  return inputs[0] || null;
}

function findScheduleTimeInput(dateInput) {
  const root = findScheduleModalRoot();
  const inputs = Array.from(
    root.querySelectorAll('input:not([type="hidden"]):not([type="file"]):not([type="checkbox"]):not([type="radio"])')
  ).filter((el) => isElementVisible(el) && el !== dateInput);

  for (const input of inputs) {
    const meta = [
      input.getAttribute("aria-label"),
      input.getAttribute("placeholder"),
      input.closest("label")?.innerText,
      input.parentElement?.innerText
    ].filter(Boolean).join(" ").toLowerCase();
    if (/เวลา|\btime\b/i.test(meta)) return input;
  }
  return inputs[0] || null;
}

async function setFacebookScheduleDate(dateInput, targetDate) {
  const formattedThai = `${targetDate.getDate()} ${FB_THAI_MONTHS_SHORT[targetDate.getMonth()]} ${targetDate.getFullYear()}`;
  const currentVal = String(dateInput.value || "").trim();
  if (currentVal === formattedThai) {
    logFb(`วันที่ตรงกับที่ต้องการแล้ว: ${formattedThai}`);
    return;
  }

  // เปิดปฏิทินด้วยการคลิกช่องวันที่ แล้วลองคลิกวันที่ในปฏิทินก่อน (แม่นยำกับ React datepicker ของ Facebook ที่สุด)
  await clickElementReliably(dateInput);
  await sleep(600);

  const pickedFromCalendar = await pickDateFromCalendarPopup(targetDate);
  if (pickedFromCalendar) {
    logFb(`เลือกวันที่จากปฏิทินแล้ว: ${formattedThai}`);
    return;
  }

  // Fallback: พิมพ์วันที่ลงช่อง input โดยตรง
  logFb(`พิมพ์วันที่ลงช่องวันที่: ${formattedThai}`);
  await fillFacebookTextInput(dateInput, formattedThai);
  await chrome.runtime.sendMessage({ type: "FACEBOOK_PRESS_ENTER" }).catch(() => {});
}

async function pickDateFromCalendarPopup(targetDate) {
  const targetYear = targetDate.getFullYear();
  const targetMonth = targetDate.getMonth();
  const targetDay = String(targetDate.getDate());

  // หา header เดือน/ปี ของปฏิทิน (เช่น "ธันวาคม 2026" หรือ "December 2026")
  for (let step = 0; step < 12; step += 1) {
    const header = findCalendarMonthHeader();
    if (!header) return false;

    const parsed = parseCalendarMonthYear(header.text);
    if (!parsed) return false;

    const currentTotal = parsed.year * 12 + parsed.month;
    const targetTotal = targetYear * 12 + targetMonth;
    if (currentTotal === targetTotal) {
      // คลิกวันที่ตรงกับ targetDay ในปฏิทิน (กรองวันที่สีจางของเดือนก่อน/ถัดไปออก)
      const dayEl = findCalendarDayCell(header.container, targetDay);
      if (!dayEl) return false;
      await clickElementReliably(dayEl);
      await sleep(400);
      return true;
    }

    const navBtn = findCalendarNavButton(header.container, targetTotal > currentTotal ? "next" : "prev");
    if (!navBtn) return false;
    await clickElementReliably(navBtn);
    await sleep(350);
  }
  return false;
}

function findCalendarMonthHeader() {
  const nodes = Array.from(document.querySelectorAll("div, span, h2, h3")).filter(isElementVisible);
  for (const node of nodes) {
    if (node.children.length > 2) continue;
    const text = String(node.innerText || "").trim();
    if (!text || text.length > 40) continue;
    if (parseCalendarMonthYear(text)) {
      const container = node.closest('div[role="grid"], div[role="dialog"], div[role="application"]') || node.parentElement?.parentElement?.parentElement;
      if (container) return { text, node, container };
    }
  }
  return null;
}

function parseCalendarMonthYear(text) {
  const clean = String(text || "").trim().toLowerCase();
  const yearMatch = clean.match(/\b(20\d{2}|25\d{2})\b/);
  if (!yearMatch) return null;
  let year = parseInt(yearMatch[1], 10);
  if (year >= 2500) year -= 543; // แปลง พ.ศ. → ค.ศ. เผื่อบางบัญชีแสดง พ.ศ.

  for (let m = 0; m < 12; m += 1) {
    if (clean.includes(FB_THAI_MONTHS_FULL[m]) || clean.includes(FB_ENG_MONTHS_FULL[m])) {
      return { month: m, year };
    }
  }
  return null;
}

function findCalendarNavButton(container, direction) {
  const buttons = Array.from(container.querySelectorAll('div[role="button"], button'))
    .filter((el) => isElementVisible(el) && isElementEnabled(el));
  const pattern = direction === "next"
    ? /next|ถัดไป|เดือนถัดไป|forward/i
    : /prev|previous|ก่อนหน้า|เดือนก่อนหน้า|back/i;
  const labeled = buttons.find((btn) => pattern.test(getElementLabel(btn)));
  if (labeled) return labeled;
  if (buttons.length >= 2) {
    return direction === "next" ? buttons[1] : buttons[0];
  }
  return null;
}

function findCalendarDayCell(container, dayText) {
  const cells = Array.from(container.querySelectorAll('div[role="gridcell"], button, div[role="button"]'))
    .filter((el) => isElementVisible(el) && isElementEnabled(el));

  const exactMatches = cells.filter((el) => String(el.innerText || "").trim() === dayText);
  if (exactMatches.length === 0) return null;
  if (exactMatches.length === 1) return exactMatches[0];

  // ถ้ามี 2 ตัว (เช่น วันที่ 1 ของเดือนปัจจุบัน กับ วันที่ 1 ของเดือนถัดไป) เลือกตัวที่สีเข้มกว่า (ไม่จาง)
  return exactMatches.find((el) => {
    const ariaDisabled = el.getAttribute("aria-disabled") === "true";
    const opacity = parseFloat(window.getComputedStyle(el).opacity || "1");
    return !ariaDisabled && opacity >= 0.8;
  }) || exactMatches[0];
}

async function setFacebookScheduleTime(timeInput, targetDate) {
  const hh = String(targetDate.getHours()).padStart(2, "0");
  const mm = String(targetDate.getMinutes()).padStart(2, "0");
  const formattedTime = `${hh}:${mm}`;

  logFb(`กำลังตั้งเวลาเป็น ${formattedTime}`);
  await fillFacebookTextInput(timeInput, formattedTime);
  await sleep(500);

  // ถ้า dropdown เวลาเปิดอยู่และมีรายการตรงกับ HH:MM ให้คลิกเลือกเพื่อให้ React ยืนยันค่า
  const options = Array.from(document.querySelectorAll('div[role="option"], div[role="menuitem"], li, div[role="listbox"] div'))
    .filter(isElementVisible);
  const exactOption = options.find((el) => String(el.innerText || "").trim() === formattedTime);
  if (exactOption) {
    await clickElementReliably(exactOption);
    await sleep(300);
  } else {
    await chrome.runtime.sendMessage({ type: "FACEBOOK_PRESS_ENTER" }).catch(() => {});
  }
}

function findScheduleDoneButton(anchorInput) {
  const root = anchorInput?.closest('div[role="dialog"]') || findScheduleModalRoot();
  const targets = FB_BUTTON_LABELS.done.map((t) => t.toLowerCase());
  const candidates = Array.from(root.querySelectorAll('div[role="button"], button'))
    .filter((el) => isElementVisible(el) && isElementEnabled(el));

  for (const el of candidates) {
    const label = getElementLabel(el).toLowerCase();
    if (targets.includes(label)) return el;
  }
  return null;
}

async function waitForReelSubmission(timeoutMs = 90000) {
  const startUrl = location.href;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    assertNotStopped();

    // กรณี 1: Facebook พาออกจากหน้า /reels/create แล้ว
    if (location.href !== startUrl && !/\/reels\/create/i.test(location.href)) {
      return { reason: "redirected", url: location.href };
    }

    // กรณี 2: มี toast / dialog แจ้งว่ากำลังประมวลผลหรือเผยแพร่/กำหนดเวลาสำเร็จ
    const bodyText = (document.body?.innerText || "").toLowerCase();
    if (
      /your reel is being processed|reel published|reel scheduled|shared to reels|your reel has been shared|your reel has been scheduled|กำลังประมวลผลคลิป|เผยแพร่คลิป|แชร์คลิป reels แล้ว|โพสต์คลิป reels แล้ว|กำหนดเวลาคลิป reels แล้ว|ตั้งเวลาโพสต์แล้ว/i.test(bodyText)
    ) {
      await sleep(2000);
      return { reason: "toast_confirmed", url: location.href };
    }

    // กรณี 3: ช่องแคปชั่นและปุ่ม Publish หายไปจาก DOM
    if (reelComposerRoot() === document && !findCaptionEditor() && !findReelPublishButton(false) && !findReelPublishButton(true) && !findAddProductRow() && !findWizardNext()) {
      await sleep(1500);
      return { reason: "composer_closed", url: location.href };
    }

    await sleep(1000);
  }

  throw new Error("รอผลเผยแพร่ Facebook Reels นานเกินไป กรุณาตรวจสอบแท็บ Facebook");
}

// ──────────────────────────────────────────────
// FIRST COMMENT PIPELINE
// ──────────────────────────────────────────────

async function handlePostFirstComment(payload = {}) {
  const commentText = String(payload.commentText || "").trim();
  const maxWaitMs = Number(payload.maxWaitMs) || 75000;
  if (!commentText) return { commentPosted: false, error: "ไม่มีข้อความคอมเมนต์" };

  fbStopRequested = false;
  const deadline = Date.now() + maxWaitMs;
  logFb("เริ่มขั้นตอนแปะลิงก์ Shopee ในคอมเมนต์แรก...");

  // 1. ถ้ายังไม่ได้อยู่บนหน้า /reel/<id> ให้หาและคลิกคลิปล่าสุดบนหน้าโปรไฟล์ Reels
  if (!/facebook\.com\/reel\/\d+/i.test(location.href)) {
    const reelLink = await waitFor(
      () => findLatestReelLink(),
      Math.min(35000, Math.max(10000, deadline - Date.now())),
      null
    );
    if (!reelLink) {
      return {
        commentPosted: false,
        reelUrl: location.href,
        error: "ยังไม่พบคลิป Reels ล่าสุดบนหน้าโปรไฟล์ (Facebook อาจยังประมวลผลคลิปอยู่)"
      };
    }
    logFb(`พบคลิป Reels ล่าสุด: ${reelLink.href}`);
    await clickElementReliably(reelLink);
    await sleep(3000);
  }

  // 2. เปิดแผงคอมเมนต์ถ้ายังไม่เห็นช่องพิมพ์คอมเมนต์
  let commentInput = findCommentEditor();
  if (!commentInput) {
    const commentToggle = findCommentButton();
    if (commentToggle) {
      logFb("กำลังเปิดช่องแสดงความคิดเห็น...");
      await clickElementReliably(commentToggle);
      await sleep(1800);
    }
  }

  commentInput = await waitFor(
    () => findCommentEditor(),
    Math.max(15000, deadline - Date.now()),
    null
  );

  if (!commentInput) {
    return {
      commentPosted: false,
      reelUrl: location.href,
      error: "ไม่พบช่องพิมพ์คอมเมนต์บนหน้า Facebook Reels"
    };
  }

  // 3. พิมพ์ข้อความคอมเมนต์พร้อมลิงก์ Shopee
  logFb("กำลังพิมพ์ลิงก์ Shopee ลงคอมเมนต์แรก...");
  await fillFacebookEditable(commentInput, commentText);
  await sleep(800);

  // 4. กดส่งคอมเมนต์ (ลองกดปุ่มส่งก่อน หรือส่ง Enter ผ่าน CDP debugger)
  const submitBtn = findCommentSubmitButton(commentInput);
  if (submitBtn) {
    await clickElementReliably(submitBtn);
  } else {
    const enterRes = await chrome.runtime.sendMessage({ type: "FACEBOOK_PRESS_ENTER" }).catch(() => null);
    if (!enterRes?.ok) {
      commentInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
      commentInput.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
    }
  }

  await sleep(3500);
  logFb("ส่งคอมเมนต์แรกพร้อมลิงก์ Shopee เรียบร้อย");
  return { commentPosted: true, reelUrl: location.href };
}

// ──────────────────────────────────────────────
// DOM FINDERS & INPUT HELPERS
// ──────────────────────────────────────────────

function isFacebookLoginPage() {
  if (/\/login(?:[/?#]|$)|checkpoint/i.test(location.pathname)) return true;
  return Boolean(document.querySelector('form[action*="login"] input[name="email"], input[name="pass"]'));
}

function isElementVisible(el) {
  if (!el || !el.isConnected || el.closest('[inert], [aria-hidden="true"]')) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isElementEnabled(el) {
  if (!el) return false;
  if (el.disabled) return false;
  if (el.getAttribute("aria-disabled") === "true") return false;
  return true;
}

function findReelPublishButton(isScheduled = false) {
  if (findWizardNext()) return null;
  const exactTargets = isScheduled
    ? ["กำหนดเวลา", "schedule", "โพสต์", "post", "เผยแพร่", "publish"]
    : ["โพสต์", "post", "เผยแพร่", "publish", "โพสต์คลิป reels", "โพสต์คลิป reel", "โพสต์เลย", "post reel", "publish reel", "share now", "แชร์เลย", "แชร์คลิป reels", "share reel", "แชร์", "share"];

  const forbidden = /แชร์ไปยัง|share to|ตัวเลือกการกำหนดเวลา|กำหนดเวลาเป็นภายหลัง|scheduling options|schedule for later/i;
  const candidates = Array.from(reelComposerRoot().querySelectorAll('[role="button"], button'))
    .filter((el) => {
      if (!isElementVisible(el) || !isElementEnabled(el)) return false;
      const label = getElementLabel(el).toLowerCase();
      if (!label || label.length > 30 || forbidden.test(label)) return false;
      if (/^(share|แชร์)$/.test(label) && !el.closest('[role="dialog"]') && !findCaptionEditor() && !findAddProductRow()) return false;
      return exactTargets.includes(label) || (reelComposerRoot() !== document && exactTargets.includes((el.innerText || "").trim().toLowerCase()));
    });

  if (!candidates.length) return null;

  // ถ้ามีหลายปุ่ม (เช่น พื้นหลังมีปุ่ม "โพสต์" อยู่ด้วย) ให้เลือกปุ่มที่อยู่ใกล้ปุ่ม "บันทึก / Save" หรืออยู่ล่างสุดของหน้าต่าง Reels
  const nearSave = candidates.find((el) => {
    const parentText = (el.parentElement?.parentElement?.innerText || "").toLowerCase();
    return /\bsave\b|บันทึก/.test(parentText);
  });
  if (nearSave) return nearSave;

  // เรียงตามลำดับความสำคัญของ label แล้วเลือกตัวท้ายสุดใน DOM (modal ปัจจุบัน)
  for (const target of exactTargets) {
    const matched = candidates.filter((el) => getElementLabel(el).toLowerCase() === target);
    if (matched.length > 0) return matched[matched.length - 1];
  }
  return candidates[candidates.length - 1];
}

function getElementLabel(el) {
  if (!el) return "";
  return String(
    el.getAttribute("aria-label") ||
    el.innerText ||
    el.textContent ||
    el.getAttribute("title") ||
    ""
  ).replace(/\s+/g, " ").trim();
}

function findVideoFileInput() {
  const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
  const videoSpecific = inputs.find((input) => /video|mp4/i.test(input.getAttribute("accept") || ""));
  return videoSpecific || inputs[0] || null;
}

function findButtonByLabels(labels) {
  const normalizedTargets = labels.map((l) => l.toLowerCase());
  const candidates = Array.from(document.querySelectorAll('div[role="button"], button, a[role="button"]'))
    .filter(isElementVisible);

  // 1. ตรงตัวเป๊ะก่อน
  for (const el of candidates) {
    const label = getElementLabel(el).toLowerCase();
    if (normalizedTargets.includes(label)) return el;
  }
  // 2. ขึ้นต้นหรือมีคำตรงกัน (เฉพาะปุ่มข้อความสั้นไม่เกิน 30 ตัวอักษร)
  for (const el of candidates) {
    const label = getElementLabel(el).toLowerCase();
    if (!label || label.length > 30) continue;
    if (normalizedTargets.some((t) => label === t || label.startsWith(`${t} `))) return el;
  }
  return null;
}

function findEnabledButtonByLabels(labels) {
  const normalizedTargets = labels.map((l) => l.toLowerCase());
  const candidates = Array.from(document.querySelectorAll('div[role="button"], button, a[role="button"]'))
    .filter((el) => isElementVisible(el) && isElementEnabled(el));

  for (const el of candidates) {
    const label = getElementLabel(el).toLowerCase();
    if (normalizedTargets.includes(label)) return el;
  }
  for (const el of candidates) {
    const label = getElementLabel(el).toLowerCase();
    if (!label || label.length > 30) continue;
    if (normalizedTargets.some((t) => label === t || label.startsWith(`${t} `))) return el;
  }
  return null;
}

function findCaptionEditor() {
  const candidates = Array.from(
    reelComposerRoot().querySelectorAll('div[role="textbox"][contenteditable="true"], textarea, div[contenteditable="true"]')
  ).filter(isElementVisible);

  for (const el of candidates) {
    const meta = [
      el.getAttribute("aria-label"),
      el.getAttribute("aria-placeholder"),
      el.getAttribute("placeholder"),
      el.parentElement?.innerText
    ].filter(Boolean).join(" ").toLowerCase();

    if (FB_CAPTION_PLACEHOLDERS.some((p) => meta.includes(p))) {
      return el;
    }
  }

  // Fallback บนหน้า /reels/create ถ้ามี textbox ตัวเดียวที่มองเห็นได้
  if (/\/reels\/create/i.test(location.pathname)) {
    const textboxes = candidates.filter((el) => el.getAttribute("role") === "textbox" || el.tagName === "TEXTAREA");
    if (textboxes.length === 1) return textboxes[0];
  }
  return null;
}

function findLatestReelLink() {
  const links = Array.from(document.querySelectorAll('a[href*="/reel/"]'))
    .filter((a) => isElementVisible(a) && /\/reel\/\d+/i.test(a.getAttribute("href") || ""));
  return links[0] || null;
}

function findCommentButton() {
  return findEnabledButtonByLabels(FB_BUTTON_LABELS.commentButton);
}

function findCommentEditor() {
  const candidates = Array.from(
    document.querySelectorAll('div[role="textbox"][contenteditable="true"], textarea')
  ).filter(isElementVisible);

  for (const el of candidates) {
    const meta = [
      el.getAttribute("aria-label"),
      el.getAttribute("aria-placeholder"),
      el.getAttribute("placeholder")
    ].filter(Boolean).join(" ").toLowerCase();
    if (FB_COMMENT_PLACEHOLDERS.some((p) => meta.includes(p))) {
      return el;
    }
  }
  return null;
}

function findCommentSubmitButton(commentInput) {
  const form = commentInput?.closest("form") || commentInput?.parentElement?.parentElement?.parentElement;
  if (!form) return null;
  const buttons = Array.from(form.querySelectorAll('div[role="button"], button'))
    .filter((el) => isElementVisible(el) && isElementEnabled(el));
  for (const btn of buttons) {
    const label = getElementLabel(btn).toLowerCase();
    if (FB_BUTTON_LABELS.submitComment.some((t) => label === t || label.includes(t))) {
      return btn;
    }
  }
  return null;
}

async function clickElementReliably(el) {
  if (!el) return;
  el.scrollIntoView({ behavior: "instant", block: "center" });
  await sleep(200);
  const rect = el.getBoundingClientRect();
  const x = Math.round(rect.left + rect.width / 2);
  const y = Math.round(rect.top + rect.height / 2);

  try {
    const cdpRes = await chrome.runtime.sendMessage({
      type: "FACEBOOK_CLICK_POINT",
      payload: { x, y }
    });
    if (cdpRes?.ok || cdpRes?.clicked) return;
  } catch (_) {}

  el.focus?.();
  el.click();
}

async function fillFacebookEditable(el, text) {
  const cleanText = String(text || "").trim();
  if (!el || !cleanText) return;

  el.scrollIntoView({ behavior: "instant", block: "center" });
  await sleep(150);

  // คลิกด้วย CDP ก่อนเพื่อให้ Facebook Lexical editor ได้ focus จริง
  await clickElementReliably(el);
  el.focus?.();
  await sleep(250);

  // วิธีที่ 1: ใช้ CDP Input.insertText (ทำงานกับ Facebook Lexical ได้ดีที่สุด)
  try {
    const cdpRes = await chrome.runtime.sendMessage({
      type: "FACEBOOK_INSERT_TEXT",
      payload: { text: cleanText, clear: true }
    });
    if (cdpRes?.inserted) {
      await sleep(350);
      const current = getEditableText(el);
      if (current && current.length >= Math.min(8, cleanText.length)) {
        return;
      }
    }
  } catch (_) {}

  // วิธีที่ 2: Fallback ผ่าน DataTransfer paste / execCommand
  if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
    el.value = cleanText;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }

  try {
    const dt = new DataTransfer();
    dt.setData("text/plain", cleanText);
    const pasteEvent = new ClipboardEvent("paste", {
      clipboardData: dt,
      bubbles: true,
      cancelable: true
    });
    el.dispatchEvent(pasteEvent);
    await sleep(250);
    if (getEditableText(el).length >= Math.min(8, cleanText.length)) return;
  } catch (_) {}

  document.execCommand("selectAll", false, null);
  document.execCommand("insertText", false, cleanText);
  el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: cleanText }));
}

function getEditableText(el) {
  if (!el) return "";
  if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") return String(el.value || "").trim();
  return String(el.innerText || el.textContent || "").trim();
}

function attachFileToInput(fileInput, file) {
  const dt = new DataTransfer();
  dt.items.add(file);
  fileInput.files = dt.files;
  fileInput.dispatchEvent(new Event("input", { bubbles: true }));
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));
}

async function resolveVideoFile(videoUrl, filename) {
  let sourceUrl = videoUrl;
  if (String(videoUrl).startsWith("chunked:")) {
    const key = String(videoUrl).slice("chunked:".length);
    sourceUrl = FB_COMPLETED_CHUNKS.get(key) || "";
    FB_COMPLETED_CHUNKS.delete(key);
    if (!sourceUrl) throw new Error("ไม่พบข้อมูลวิดีโอจาก chunk session");
  }

  const res = await fetch(sourceUrl);
  if (!res.ok) throw new Error(`อ่านไฟล์วิดีโอไม่สำเร็จ (HTTP ${res.status})`);
  const blob = await res.blob();
  const safeName = String(filename || "shopee_reel.mp4").replace(/[^\w.-]+/g, "_");
  return new File([blob], safeName.endsWith(".mp4") ? safeName : `${safeName}.mp4`, {
    type: blob.type || "video/mp4"
  });
}

async function waitFor(fn, timeoutMs = 20000, errorMessage = "หมดเวลารอองค์ประกอบบนหน้าเว็บ") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    assertNotStopped();
    const result = fn();
    if (result) return result;
    await sleep(500);
  }
  if (errorMessage) throw new Error(errorMessage);
  return null;
}

function assertNotStopped() {
  if (fbStopRequested) {
    const err = new Error("หยุดการทำงานแล้ว");
    err.code = "STOP_REQUESTED";
    throw err;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logFb(message) {
  console.log("[FacebookReels]", message);
  chrome.runtime.sendMessage({ type: "FACEBOOK_REELS_LOG", message }).catch(() => {});
}

function sendDone(payload) {
  chrome.runtime.sendMessage({ type: "FACEBOOK_DONE", payload }).catch(() => {});
}
