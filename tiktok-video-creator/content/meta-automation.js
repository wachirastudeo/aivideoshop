(() => {
  if (window.__tvcMetaAutomation) return;
  window.__tvcMetaAutomation = true;
  let running = false;
  let stopped = false;
  let activeJobId = '';
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const check = () => { if (stopped) throw new Error('Meta AI generation stopped'); };
  const visible = element => !!element?.getClientRects().length;
  const composer = () => [
    ...document.querySelectorAll('[data-testid="composer-input"][contenteditable="true"], [contenteditable="true"][role="textbox"], [data-testid="composer-input"], div[contenteditable="true"][aria-label]')
  ].find(visible);
  const label = element => (element.getAttribute('aria-label') || element.textContent || '').trim();
  const button = expression => [...document.querySelectorAll('button, [role="button"]')].find(element => visible(element) && !element.disabled && element.getAttribute?.('aria-disabled') !== 'true' && expression.test(label(element)));
  const conversationLinks = () => [...document.querySelectorAll('a[href]')].filter(link => {
    const url = new URL(link.href, location.href);
    return url.origin === location.origin && url.pathname.startsWith('/prompt/');
  });
  const report = stage => {
    try {
      chrome.runtime.sendMessage({ type: 'PIPELINE_LOG', payload: { level: 'info', message: `[Meta AI] ${stage}` } }).catch(() => {});
    } catch {}
    return chrome.storage.local.set({[`metaJob:${activeJobId}`]:{stage,pageUrl:location.href,updatedAt:Date.now()}});
  };
  function generationFailure(text) {
    let code = '';
    if (/quota.*(?:exhausted|reached)|reached your limit|daily limit|generation limit|wait until tomorrow|ถึงขีดจำกัด|โควต้า.*หมด/i.test(text)) code = 'META_QUOTA';
    else if (/blocked by (?:our|the) security system|ถูกบล็อกโดยระบบความปลอดภัย/i.test(text)) code = 'META_SECURITY_BLOCK';
    else if (/video generation is not available|can(?:not|'t) (?:create|produce|generate).*video/i.test(text)) code = 'META_UNAVAILABLE';
    else if (/try again later|something went wrong|(?:an |there was an )?error (?:occurred|generating|creating|processing)|(?:unable to|failed to|couldn't|could not) (?:generate|create|render|make).*(?:video|image|media)|(?:video|image) generation failed|เกิดข้อผิดพลาด|มีบางอย่างผิดพลาด|สร้าง(?:วิดีโอ|ภาพ)ไม่สำเร็จ|ไม่สามารถสร้าง(?:วิดีโอ|ภาพ)?ได้|ลองใหม่ภายหลัง/i.test(text)) code = 'META_GENERATION_FAILED';
    if (!code) return null;
    return Object.assign(
      new Error(`Meta AI: ${text.trim().slice(0,500)}`),
      { code, retryable: code === 'META_GENERATION_FAILED' && !/try again later|ลองใหม่ภายหลัง/i.test(text) }
    );
  }
  async function waitFor(find, description, timeout = 30000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      check();
      const result = await find();
      if (result) return result;
      await pause(400);
    }
    throw new Error(`Meta AI: timed out waiting for ${description}`);
  }
  async function click(element) {
    check();
    element.scrollIntoView({block:'center'});
    const rect = element.getBoundingClientRect?.() || { x: 0, y: 0, width: 0, height: 0 };
    if (rect.width && rect.height && chrome?.runtime?.sendMessage) {
      try {
        const response = await chrome.runtime.sendMessage({
          type: 'META_CLICK',
          payload: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
        });
        if (response?.ok) return;
      } catch {}
    }
    element.click?.();
  }
  const blobData = blob => new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read generated Meta AI media'));
    reader.readAsDataURL(blob);
  });
  async function upload(dataUrls) {
    if (!dataUrls.length) return;
    const uploadedCount = () => [...document.querySelectorAll('button[aria-label="Remove image"], button[aria-label*="remove image" i], button[aria-label*="remove file" i], button[aria-label*="remove attachment" i], button[aria-label*="ลบรูป" i], button[aria-label*="ลบภาพ" i], button[aria-label*="ลบไฟล์" i], [role="button"][aria-label="Remove image"], [role="button"][aria-label*="remove image" i], [role="button"][aria-label*="ลบรูป" i], [role="button"][aria-label*="ลบภาพ" i], [role="button"][aria-label*="ลบไฟล์" i]')].filter(visible).length;
    for (const [index,dataUrl] of dataUrls.entries()) {
      let input = document.querySelector('input[type="file"]');
      if (!input) {
        const attachBtn = button(/^Add attachment$/i)
          || button(/เพิ่มไฟล์แนบ|แนบไฟล์|เพิ่มรูป|เพิ่มภาพ|เพิ่มสื่อ|อัปโหลด|add attachment|add media|add image|add photo|attach|upload/i)
          || [...document.querySelectorAll('[data-testid*="attach" i], [data-testid*="upload" i]')].find(visible);
        attachBtn?.click();
        input = await waitFor(()=>document.querySelector('input[type="file"]'),'upload file input');
      }
      const blob = await (await fetch(dataUrl)).blob();
      if (!blob.type.startsWith('image/')) throw new Error('Meta AI reference must be an image');
      const extension = {'image/png':'png','image/webp':'webp','image/gif':'gif'}[blob.type] || 'jpg';
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob],`product-reference-${index+1}.${extension}`,{type:blob.type}));
      const expectedCount = uploadedCount() + 1;
      input.files = transfer.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
      await waitFor(()=>uploadedCount() >= expectedCount,`uploaded reference image ${index+1} of ${dataUrls.length}`,60000);
    }
    await waitFor(()=>composer(),'composer after upload');
    await pause(1200);
  }
  async function enterPrompt(text) {
    const userMessageSelector = '[aria-label="Your message"], [aria-label*="ข้อความของคุณ" i]';
    const alertSelector = '[role="alert"], [class*="error" i]';
    const previousLinks = new Set((typeof conversationLinks === 'function' ? conversationLinks() : []).map(link => link.href));
    const previousPath = location.pathname;
    const previousMessages = new Set(document.querySelectorAll(userMessageSelector));
    const previousAlerts = new Map();
    for (const item of document.querySelectorAll(alertSelector)) {
      previousAlerts.set(item, (item.innerText || item.textContent || '').trim());
    }
    const editor = await waitFor(composer,'New chat composer');
    editor.click?.();
    editor.focus?.();
    const response = await chrome.runtime.sendMessage({ type: 'META_INSERT_TEXT', payload: { text, clear: false } });
    const textSample = text.slice(0, 40).trim();
    const hasPromptText = () => {
      const current = composer();
      if (!current) return false;
      return current.textContent?.includes(textSample) || current.innerText?.includes(textSample);
    };
    if (!response?.ok || !hasPromptText()) {
      await pause(200);
      if (!hasPromptText()) {
        const targetEditor = composer() || editor;
        targetEditor?.click?.();
        targetEditor?.focus?.();
        const transfer = new DataTransfer();
        transfer.setData('text/plain', text);
        targetEditor?.dispatchEvent?.(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }));
      }
    }
    await waitFor(hasPromptText, 'prompt insertion');

    // Wait briefly for Lexical state update to enable Send button
    await pause(800);

    const isVisibleEl = el => typeof visible === 'function' ? visible(el) : true;
    const isEnabledButton = el => !!(el && isVisibleEl(el) && !el.disabled && el.getAttribute?.('aria-disabled') !== 'true');
    const isNonSendComposerButton = el => {
      const testId = el.getAttribute?.('data-testid') || '';
      const ariaHasPopup = el.getAttribute?.('aria-haspopup');
      const ariaExpanded = el.getAttribute?.('aria-expanded');
      const text = String(label(el) || '');
      if (ariaHasPopup || ariaExpanded != null) return true;
      if (/mode|dropdown|attach|upload|remove|delete|voice|mic|record|stop|close|discard|menu|more|emoji|sticker|gif|tool|model|think/i.test(testId)) return true;
      if (/thinking|กำลังคิด|คิดอย่าง|fast|เร็ว|auto|อัตโนมัติ|mode|โหมด|attach|แนบ|upload|อัปโหลด|remove|ลบ|voice|เสียง|mic|ไมค์|close|ปิด|discard|ยกเลิก|menu|เมนู|more|เพิ่มเติม|imagine|สร้างภาพ/i.test(text)) return true;
      return false;
    };
    const findSendButton = () => {
      const byTestId = document.querySelector?.(
        'button[data-testid="composer-send-button"], button[data-testid="send-button"], [role="button"][data-testid="composer-send-button"], [role="button"][data-testid="send-button"]'
      );
      if (isEnabledButton(byTestId) && !isNonSendComposerButton(byTestId)) return byTestId;
      const ariaButtons = [...(document.querySelectorAll?.('button[aria-label], [role="button"][aria-label]') || [])];
      const byExactAria = ariaButtons.find(el =>
        isEnabledButton(el) &&
        !isNonSendComposerButton(el) &&
        /^(?:send|send message|send prompt|submit|ส่ง|ส่งข้อความ)$/i.test((el.getAttribute?.('aria-label') || '').trim())
      );
      if (byExactAria) return byExactAria;
      const byBroadAria = ariaButtons.find(el =>
        isEnabledButton(el) &&
        !isNonSendComposerButton(el) &&
        /\bsend\b|ส่ง|submit/i.test(el.getAttribute?.('aria-label') || '')
      );
      if (byBroadAria) return byBroadAria;
      const byRegex = button(/^(?:send|send message|send prompt|submit|ส่ง|ส่งข้อความ)$/i) || button(/\bsend\b|ส่ง|submit|arrow_upward/i);
      if (byRegex && !byRegex.disabled && byRegex.getAttribute?.('aria-disabled') !== 'true' && !isNonSendComposerButton(byRegex)) return byRegex;
      return null;
    };

    const sendBtn = await waitFor(findSendButton, 'Send button', 5000).catch(() => null);
    if (sendBtn) {
      await click(sendBtn);
    } else {
      const targetEditor = composer() || editor;
      if (targetEditor) {
        targetEditor.focus?.();
        const response = await chrome.runtime.sendMessage({ type: 'META_PRESS_ENTER' });
        if (!response?.ok) throw new Error(response?.error || 'Could not submit Meta AI prompt');
      }
    }
    // Meta can save a submitted chat while leaving the home composer visible.
    // Follow only this submission's newly created history link; never resubmit.
    let openedHistory = false;
    let composerClearedAt = 0;
    await waitFor(async () => {
      const message = [...document.querySelectorAll(userMessageSelector)].at(-1);
      if (location.pathname.startsWith('/prompt/') && message && (location.pathname !== previousPath || !previousMessages.has(message))) return true;
      // Follow-up in an existing chat (e.g. "ทำใหม่"): if Meta localized the message aria-label,
      // confirm submission once the composer clears and stays empty.
      if (previousPath.startsWith('/prompt/') && location.pathname === previousPath) {
        const currentText = (composer()?.textContent || composer()?.innerText || '').trim();
        if (!currentText) {
          composerClearedAt ||= Date.now();
          if (Date.now() - composerClearedAt >= 800) return true;
        } else {
          composerClearedAt = 0;
        }
      }
      if (!openedHistory) {
        const newLinks = (typeof conversationLinks === 'function' ? conversationLinks() : []).filter(item => !previousLinks.has(item.href));
        const link = newLinks.find(item => label(item).includes(text.slice(0, 40))) || (newLinks.length === 1 ? newLinks[0] : null);
        if (link) { openedHistory = true; link.click(); }
      }

      // Automatically dismiss Discard modal if it appears
      const discardBtn = button(/^discard$/i) || [...(document.querySelectorAll?.('button') || [])].find(b => visible(b) && !b.disabled && /discard/i.test(label(b)));
      if (discardBtn && typeof discardBtn.click === 'function') {
        discardBtn.click();
      }

      const alertText = [...document.querySelectorAll(alertSelector)]
        .map(item => {
          const current = (item.innerText || item.textContent || '').trim();
          return current && previousAlerts.get(item) !== current ? current : '';
        })
        .filter(Boolean)
        .join('\n');
      const failure = generationFailure(alertText);
      if (failure) throw failure;
      return false;
    },'submitted conversation',45000);
  }
  const mediaUrl = element => element.currentSrc || element.src || element.querySelector('source')?.src || '';
  function responseMedia(kind) {
    // Only generated assistant messages; never source uploads or the media library.
    const responses = [...document.querySelectorAll('[aria-label="Meta AI response"], [aria-label*="Meta AI" i][aria-label*="response" i], [aria-label*="Meta AI" i][aria-label*="ตอบ"], [aria-label*="คำตอบจาก Meta AI" i], [aria-label*="การตอบกลับของ Meta AI" i]')];
    const response = responses.at(-1);
    if (!response) return [];
    return [...response.querySelectorAll(kind === 'video' ? 'video' : 'img')]
      .filter(element => kind === 'video' || (element.naturalWidth >= 256 && element.naturalHeight >= 256))
      .map(element => ({element,url:mediaUrl(element)})).filter(item => item.url);
  }
  function prepareMetaVideoPrompt(prompt) {
    return String(prompt || '').split('\n').filter(line =>
      !/^\s*(?:MANDATORY ON-SCREEN THAI TEXT OVERLAY|TEXT OVERLAY ENABLED|Visible text overlay is enabled\.)/i.test(line) &&
      !/^\s*(?:MANDATORY VIDEO FORMAT:|MANDATORY TWO-SCENE EDIT:|OMNI 10-SECOND MULTI-SHOT OVERRIDE:|META 10-SECOND (?:THREE-SCENE|SINGLE-SCENE) PLAN:|This video must consist of|[-*]\s*Scene\s*\d+\s*\(|Subtle Slow Zoom In;)/i.test(line)
    ).join('\n').replace(/, including 2\.5s, 5s and 7\.5s when present/g, '');
  }
  function multipartVideoDirection(parts) {
    const duration = parts * 10;
    const timeline = Array.from({length: parts}, (_, i) => `Part ${i + 1}: ${i * 10}–${(i + 1) * 10}s`).join('; ');
    return `HIGHEST PRIORITY — COMPLETE ${duration}-SECOND VIDEO: Generate exactly ${parts} distinct consecutive 10-second parts, then join them in order and attach ONE downloadable ${duration}-second vertical 9:16 MP4 in this chat. Use H.264 for browser playback if available. Timeline: ${timeline}. Use the requested story beats in order; when no timeline is supplied, start with the product introduction, use the middle for its natural demonstration, and finish with a clear product view. Use the same exact product, fictional presenter (if requested), outfit, location, lighting and audio style across the entire video. Match the action and framing across joins. Never repeat the opening or reuse footage to fill time. Preserve the selected audio mode and make any narration progress without repeated lines. Never speak, guess, read, or display any price, baht/฿ amount, cost, discount, promo, or price tier (ห้ามบอกราคาเด็ดขาด) in any part. The 10-second references below describe individual parts; the final video must be ${duration} seconds. Return the actual joined file.`;
  }
  async function selectThinkingMode() {
    const isThinkingLabel = text => /thinking|กำลังคิด|คิดอย่างลึกซึ้ง/i.test(String(text || ''));
    const mode = document.querySelector('button[data-testid="composer-mode-dropdown-button"]');
    if (!mode || isThinkingLabel(label(mode))) return;
    await click(mode);
    const thinking = await waitFor(
      () => document.querySelector('[data-testid="composer-mode-option-think_hard"]') ||
        [...document.querySelectorAll('[role="menuitem"], [role="option"], button')].find(el => visible(el) && isThinkingLabel(label(el))),
      'Thinking mode'
    );
    await click(thinking);
    await waitFor(() => isThinkingLabel(label(document.querySelector('button[data-testid="composer-mode-dropdown-button"]') || mode)), 'Thinking mode selection');
  }
  function metaLocationDirection(prompt, kind = 'video') {
    const source = String(prompt || '');
    const selected = source.match(/(?:SELECTED BACKGROUND LOCATION LOCK|SHOE WORN-ON-FEET SELECTED LOCATION LOCK): Use exactly the user's selected ([^\n.]+?)(?: background|\.|$)/i);
    const video = source.match(/^Location setting: Place the product in a brand new, realistic (.+?) background location\./m);
    const selfieVideo = source.match(/FASHION SELFIE BACKGROUND LOCK: Keep the same background direction throughout every scene:\s*([^\n.]+)/i);
    const selfieImage = source.match(/Use this exact background direction:\s*([^\n.]+)/i);
    const location = selected?.[1] || video?.[1] || selfieVideo?.[1] || selfieImage?.[1];
    if (/FASHION SELFIE MODE/i.test(source)) {
      const scenicSetting = location || 'gorgeous sunlit European-style garden cafe terrace or upscale boutique resort veranda with refined architecture, lush greenery, and warm natural daylight';
      if (kind === 'image') {
        return `META SELFIE LOCATION PRIORITY: Create a NEW photograph of the new model in a gorgeous, photogenic, clearly recognizable location (${scenicSetting}) with warm natural light, refined architectural or garden beauty, and soft layered depth — visibly different from the reference photo's background, room, furniture, and composition (never a plain blank wall, dull room, or cramped bedroom). Frame the camera at a comfortable distance showing at least half-body (head to waist/hips) or full-body; never shoot a tight close-up.`;
      }
      return `META SELFIE LOCATION PRIORITY: Place the new model in a gorgeous, photogenic, clearly recognizable location (${scenicSetting}) with warm natural light, refined architectural or garden beauty, and soft layered depth — visibly different from the reference photo's background, room, furniture, and composition (never a plain blank wall, dull room, or cramped bedroom). Keep this beautiful scenic setting stable and clearly visible behind the model throughout the video. Stand the camera back comfortably to show at least half-body (head to waist/hips) or full-body framing with the phone-over-face pose in every scene; never shoot a tight close-up, never zoom in above the waist, and do not cut to product-only shots.`;
    }
    if (!location) return 'META SCENE LOCATION PRIORITY: Place the product in a brand new, realistic setting suitable for this product. Use the uploaded image ONLY to preserve the product itself; completely discard and replace its original background, room, setting, and location from the reference photo.';
    if (kind === 'image') {
      const livingRoom = /living room|ห้องนั่งเล่น/i.test(location)
        ? ' Furnish it as an attractive lived-in home: a sofa, coffee table, textured rug, curtains, a plant, and soft window light, with natural depth and realistic scale. No blank wall, empty showroom, trade-show banner, poster, or source-photo graphics.'
        : '';
      return `META IMAGE LOCATION PRIORITY: Create a NEW photograph in a clearly recognizable ${location}.${livingRoom} Use the uploaded image ONLY to preserve the product itself; replace its original background, people, signage, and composition. Keep the product accurate and prominent.`;
    }
    return `META SCENE LOCATION PRIORITY: Every scene and every camera framing must remain in the same clearly recognizable ${location} setting. Show enough room context in the wide shot to identify this location. Keep its furniture, architecture, and lighting consistent in medium and close shots. Do not move to a studio, shop, cafe, or another room. Use the uploaded image ONLY to preserve the product itself; completely discard and replace its original background, room, and location from the reference photo.`;
  }
  async function generate(kind, prompt, references, parts = 1) {
    const duration = kind === 'video' ? parts * 10 : 0;
    const multipart = kind === 'video' && parts > 1 ? multipartVideoDirection(parts) : '';
    if (multipart) await selectThinkingMode();
    await report(`uploading-${kind}-reference`);
    await upload(references);
    const responseSelector = '[aria-label="Meta AI response"], [aria-label*="Meta AI" i][aria-label*="response" i], [aria-label*="Meta AI" i][aria-label*="ตอบ"], [aria-label*="คำตอบจาก Meta AI" i], [aria-label*="การตอบกลับของ Meta AI" i]';
    const alertSelector = '[role="alert"], [class*="error" i]';
    const existing = new Set(responseMedia(kind).map(item=>item.url));
    const oldResponses = new Set(document.querySelectorAll(responseSelector));
    const handledAlerts = new Map();
    for (const item of document.querySelectorAll(alertSelector)) {
      handledAlerts.set(item, (item.innerText || item.textContent || '').trim());
    }
    const multiScene = !/META 10-SECOND SINGLE-SCENE(?: (?:FASHION (?:SELFIE|LOWER-BODY)|CANDID ACTIVITY))? PLAN:/.test(prompt);
    const phoneFilmInstallation = kind === 'video' && /META PHONE FILM INSTALLATION:/.test(prompt);
    const isFashionSelfie = /FASHION SELFIE MODE/i.test(prompt);
    const isCandidActivity = !isFashionSelfie && /CANDID REAL-LIFE ACTIVITY (?:MODE|STILL LOCK)/i.test(prompt);
    const isPlusSize = /(?:สาวอวบ|คนอ้วน|คนตัวใหญ่|คนเจ้าเนื้อ|เจ้าเนื้อ|ไซส์ใหญ่|ไซส์จัมโบ้|จัมโบ้|บิ๊กไซส์|plus[\s-]*size|plussize|big\s*size|chubby)/i.test(prompt);
    const selfieIdentity = isPlusSize ? 'hairstyle, hair color, and underlying facial identity' : 'hairstyle, hair color, body appearance, and underlying facial identity';
    const selfieModel = /fictional (?:plus-size )?adult Thai male fashion model/i.test(prompt) ? 'Thai male fashion model' : 'Thai female fashion model';
    const selfieHair = 'THAI MODEL STYLING: Use a beautiful fictional adult Thai fashion model with a fresh, naturally radiant look, soft clean makeup, healthy realistic skin texture, and elegant everyday styling. Keep the face covered by the selfie phone. Use natural dark jet-black hair in a hairstyle clearly different from the reference person. No blonde, golden, honey-blonde, bleached, or brightly dyed hair.';
    const isPhoneCase = !isFashionSelfie && /(?:phone|mobile)?\s*(?:case|cover|casing)|เคส|magsafe/i.test(prompt);
    const phoneCaseLogoLock = isPhoneCase
      ? ' META PHONE CASE ZERO APPLE LOGO MANDATE (HIGHEST PRIORITY IN ALL CASES): Absolutely NEVER generate, render, display, or include the Apple logo (apple silhouette, bitten apple icon, or Apple text), Samsung logo, or any smartphone brand logo anywhere in the output (not on the phone case, not on the phone body, not inside the camera cutout, not in the magnetic ring, not on the screen). FOR CLEAR/TRANSPARENT CASES (เคสใส/โปร่งแสง เห็นตัวเครื่องเงาๆ ห้ามมีโลโก้เด็ดขาด): When the case is transparent or clear and the glossy glass/metal phone body is visible underneath, that glossy phone back MUST be completely 100% BLANK, SMOOTH, AND UNBRANDED with ABSOLUTELY NO APPLE LOGO. Keep the phone body and case completely generic and 100% unbranded in all shots. If an Apple logo is visible in the reference image or through a clear case/cutout, completely REMOVE and ERASE it, rendering that area as clean, plain unbranded material.'
      : '';
    const isHandsOnly = /META FIRST-PERSON POV HANDS-ONLY OVERRIDE/i.test(prompt);
    const isMusicOnly = /AUDIO MODE — (?:INSTRUMENTAL MUSIC ONLY|UPBEAT FUN INSTRUMENTAL MUSIC)/i.test(prompt);
    const isOffScreenVoiceoverMode = isFashionSelfie || isCandidActivity || isHandsOnly || /META PRODUCT-ONLY OVERRIDE|REVIEW WITH OVERDUB STYLE LOCK/i.test(prompt);
    const scriptMatch = String(prompt || '').match(/^EXACT THAI VOICEOVER SCRIPT[^:]*:\s*"([^"]+)"/m);
    const spokenThaiLine = scriptMatch
      ? `the exact Thai line "${scriptMatch[1]}"`
      : 'one original Thai review based on the listed product and reference photo. เริ่มประโยคด้วยชนิดสินค้าเป็นภาษาไทยทันทีโดยไม่มีคำทักทาย เลือกจุดเด่นหนึ่งอย่างที่เห็นชัดในภาพหรือระบุในข้อมูลสินค้า แล้วเล่าว่าช่วยอะไรในสถานการณ์ใช้งานจริง ให้ตรงกับภาพในคลิป ห้ามชมลอย ๆ ห้ามเดาสเปกหรือผลลัพธ์ ถ้าข้อมูลน้อยให้ชี้รายละเอียดที่เห็นชัดและบอกว่าควรสังเกตอะไร พูดจบในเจ็ดวินาที';
    const thaiAudioMandate = kind !== 'video' || phoneFilmInstallation
      ? ''
      : isMusicOnly
        ? 'META AUDIO LOCK — INSTRUMENTAL MUSIC ONLY (ดนตรีอย่างเดียว ไม่มีเสียงพูด): Use clean instrumental background music only with ZERO spoken words, ZERO voiceover, and ZERO talking.'
        : isOffScreenVoiceoverMode
          ? `META MANDATORY THAI VOICEOVER LOCK (ต้องมีเสียงคนพากย์ภาษาไทยแท้ชัดๆ ห้ามใส่แต่เพลง ห้ามพูดภาษาอังกฤษ ห้ามเงียบ — HIGHEST PRIORITY): Generate a LOUD, CLEAR, PROMINENT OFF-SCREEN NATIVE THAI VOICEOVER (เสียงคนพากย์ภาษาไทยแท้ชัดเจน) from 0.5s to 7.5s, speaking ${spokenThaiLine}. STRICT AUDIO RULES: (1) The human Thai voiceover MUST be the primary audio track — DO NOT output a music-only video and DO NOT add background music that replaces or drowns out the Thai voice (ห้ามมีแต่เพลงเด็ดขาด ต้องได้ยินเสียงคนพากย์ภาษาไทยชัดเจน); keep only light natural ambience under the voice. (2) Speak 100% in natural THAI ONLY (พูดภาษาไทยเท่านั้น ห้ามพูดภาษาอังกฤษ ภาษาจีน หรือภาษาอื่นเด็ดขาด). (3) Visually the on-screen person keeps their mouth closed without lip-syncing while the off-screen Thai narrator speaks the same review clearly aloud. (4) Never mention any price, baht, cost, discount, or sale (ห้ามบอกราคาเด็ดขาด).`
          : `META MANDATORY THAI SPEECH LOCK (ต้องพูดภาษาไทยแท้ชัดๆ ห้ามใส่แต่เพลง ห้ามพูดภาษาอังกฤษ ห้ามเงียบ — HIGHEST PRIORITY): The on-screen Thai presenter MUST speak clearly aloud in 100% fluent NATIVE THAI ONLY (พูดภาษาไทยเท่านั้น ห้ามพูดภาษาอังกฤษ ภาษาจีน หรือภาษาอื่นเด็ดขาด และห้ามปล่อยมีแต่เพลง) from 0.5s to 7.5s, delivering ${spokenThaiLine}. Human Thai speech MUST be loud and primary — DO NOT output a music-only clip. Never mention any price, baht, cost, discount, or sale (ห้ามบอกราคาเด็ดขาด).`;
    const audioEndingNote = isMusicOnly
      ? 'Music-only mode: strictly zero speech or voiceover.'
      : `MANDATORY VOICEOVER AUDIO (ห้ามมีแต่เพลง ต้องมีเสียงพากย์ภาษาไทย): Include a LOUD, CLEAR OFF-SCREEN NATIVE THAI VOICEOVER speaking the same review aloud in 100% Thai language only (พูดภาษาไทยเท่านั้น ห้ามพูดภาษาอังกฤษ ห้ามใส่แต่เพลง ห้ามเงียบ), with NO background music replacing the voice, finishing by 8s, and NEVER mentioning price, baht, cost, discounts, or sales (ห้ามบอกราคาเด็ดขาด).`;
    const textOverlayMatch = String(prompt || '').match(/^(?:MANDATORY ON-SCREEN THAI TEXT OVERLAY|TEXT OVERLAY ENABLED)(?:\s*\([^)]*\))?:[^\n]+/m)
      || String(prompt || '').match(/^Visible text overlay is enabled\.[^\n]+/m);
    const metaTextOverlayMandate = kind === 'image' && textOverlayMatch
      ? `META ON-SCREEN THAI TEXT OVERLAY PRIORITY (ต้องแสดงข้อความภาษาไทยบนภาพ/คลิปให้เห็นชัดเจน ห้ามหาย): ${textOverlayMatch[0].replace(/^(?:MANDATORY ON-SCREEN THAI TEXT OVERLAY|TEXT OVERLAY ENABLED)(?:\s*\([^)]*\))?:\s*/i, '')} Make sure the Thai text overlay is clearly rendered, crisp, readable, well-contrasted, and visible on screen from the very first frame (do NOT omit the text overlay).`
      : '';
    const userOverlayNoPriceException = metaTextOverlayMandate
      ? ' (EXCEPTION FOR EXPLICIT USER BANNER OVERLAY ONLY: Do render the exact user-requested on-screen text overlay specified in META ON-SCREEN THAI TEXT OVERLAY PRIORITY; never copy any other price tags or stickers from the reference image, and STILL NEVER speak any price, baht, or discount in audio.)'
      : '';
    const noPriceRule = kind === 'image'
      ? `META STRICT NO-PRICE MANDATE (ห้ามแสดงราคาเด็ดขาด): Never render, copy, or invent any price tag, baht/฿ number, discount badge, promo sticker, or price text from the uploaded reference image.${userOverlayNoPriceException}`
      : `META STRICT NO-PRICE MANDATE (ห้ามบอกราคาเด็ดขาด — HIGHEST PRIORITY): NEVER speak, say, mention, imply, estimate, invent, read aloud, or show on screen ANY price, cost, currency, baht/บาท, ฿, price tier (e.g. หลักสิบ, หลักร้อย, หลักพัน, ราคาเบาๆ, ราคาถูก, ราคาประหยัด, ราคาจับต้องได้, ราคาดี, คุ้มราคา, แบงค์แดง), discount, promotion, sale, or price comparison — even if a price tag, badge, or number appears in the uploaded reference image, title, or metadata. Ignore all price tags/badges in the reference image completely and speak ONLY about the product's look, material, or real use.${userOverlayNoPriceException}`;
    const selfieFraming = /medium half-body shot/i.test(prompt)
      ? 'a half-body shot framed from above the head down to the waist/hips (at least half-body, with generous headroom and scenic surroundings — strictly NEVER a tight close-up, chest-up, or shoulder-up selfie)'
      : 'a full-body shot from head to toe (or at minimum a spacious waist-up half-body shot — strictly NEVER a tight close-up, chest-up, or shoulder-up selfie, and never crop above the waist)';
    const direction = kind === 'image'
      ? `${isFashionSelfie ? `FASHION SELFIE IMAGE PRIORITY: Create one new fictional adult ${selfieModel} wearing the exact reference garment and holding a phone over the face. CAMERA DISTANCE LOCK (ห้ามถ่ายใกล้เกินไป อย่างน้อยต้องครึ่งตัว): Step the camera comfortably back to ${selfieFraming}. Give the model a clearly different ${selfieIdentity} from any person in the reference. ${selfieHair} Place the model in a gorgeous, scenic, photogenic new location and background (never a plain blank wall or dull cramped room), visibly different from the reference photo; copy only the garment, not the source person or setting. ` : isCandidActivity ? 'CANDID ACTIVITY IMAGE PRIORITY: Capture a natural third-person candid lifestyle photograph of a brand-new fictional adult Thai person genuinely using or wearing the exact reference product during an everyday activity, focused naturally on the activity (NEVER looking into the camera, NEVER posing to pitch the product, mouth closed) in a completely new realistic location. ' : ''}Generate an actual image using the uploaded product reference. Output a vertical 9:16 image, not a written description. CRITICAL COLOR FIDELITY LOCK: Strictly match the exact color, shade, hue, and saturation of the product from the uploaded reference image pixel-for-pixel. Do NOT alter, shift, tint, or recolor the product under any scene lighting.${phoneCaseLogoLock}`
      : phoneFilmInstallation
        ? 'Generate the actual phone film installation VIDEO described below. Show the physical application and reserve the final two seconds for a steady view of the fully installed film. No presenter, package showcase, or spoken review.'
      : isFashionSelfie
        ? `Generate an actual VIDEO from the uploaded product image. Mandatory: vertical portrait 9:16, exactly 10 seconds. Output the video file, not a description or GIF. FASHION SELFIE HIGHEST PRIORITY: Show one NEW fictional adult ${selfieModel} WEARING the exact reference garment and standing in a natural outfit selfie pose throughout the video. CAMERA DISTANCE LOCK (ห้ามถ่ายใกล้เกินไป อย่างน้อยต้องครึ่งตัวขึ้นไป): Keep the camera comfortably stepped back in ${selfieFraming} across every single frame — NEVER shoot too close, NEVER shoot an arm's-length close-up, chest-up, or shoulder-up selfie, and NEVER zoom in closer than waist-up in any scene. The model must have a clearly different ${selfieIdentity} from every person in the reference image. ${selfieHair} The model holds a smartphone over the face in every frame; keep the phone, model, and worn garment visible. Never show the model holding folded clothing, presenting the garment by hand, or speaking to the camera. ${multiScene ? 'Use three clean cuts while preserving the same new model, phone-over-face pose, outfit, and at-least-half-body/full-body camera distance in all three scenes — never cut to a tight close-up.' : 'Use one continuous shot with the same new model, phone-over-face pose, outfit, and at-least-half-body/full-body camera distance throughout — never zoom in close.'} Place the model in a gorgeous, scenic, photogenic new location (such as a sunlit garden terrace, luxury resort veranda, aesthetic boutique cafe courtyard, or airy architectural atrium with lush greenery, warm natural daylight, and cinematic depth — never a plain blank wall, dull generic room, or cramped bedroom), visibly different from the reference photo's background; keep that beautiful scenic setting stable and clearly visible throughout. The uploaded image supplies ONLY the garment design: preserve its exact type, silhouette, fabric, cut, colors, pattern, print, and visible details. Do not copy the reference person, pose, hair, face, or location. ${audioEndingNote}`
        : isHandsOnly
          ? `Generate an actual VIDEO from the uploaded product image. Mandatory: vertical portrait 9:16, exactly 10 seconds. Output the video file. FIRST-PERSON POV HANDS-ONLY MANDATE: In every shot, show only the product and natural hands with partial forearms entering from the frame edges. No faces, bodies, other people, silhouettes, or human reflections. Use the reference only for the product. Preserve its exact color, material, size, shape, and printed artwork.${phoneCaseLogoLock} ${multiScene ? 'Use three level, front-facing POV shots with clean cuts: 0–3s WIDE establishing the product and setting; 3–6s MEDIUM showing the selected hand action; 6–10s CLOSE showing product details and ending on a steady hold.' : 'Use one continuous level, front-facing POV shot for all 10 seconds. Show the selected hand action and end on a steady hold.'} Keep the full product visible with comfortable margins and the same setting throughout. No rotation or invented hidden details. ${audioEndingNote}`
        : isCandidActivity
          ? `Generate an actual VIDEO from the uploaded product image. Mandatory: vertical portrait 9:16, exactly 10 seconds. Output the video file, not a description or GIF. CRITICAL PRODUCT MATCH LOCK (สินค้าในคลิปต้องเหมือนรูปต้นฉบับ 100% ทุกเฟรม ทุกซีน): The uploaded image is the exact item to show, as if the same physical product were filmed in real life. In every frame and after every cut, keep its shape, proportions, parts, colors, fabric/material, print/pattern, logo, label text, and visible count identical to the reference. Never redesign, recolor, simplify, add or remove parts, invent text, or swap in a similar-looking product.${phoneCaseLogoLock} CANDID REAL-LIFE ACTIVITY MANDATE (โหมดทำกิจกรรม / ใช้งานจริง — ห้ามมองกล้อง ห้ามหันมาพูดเด็ดขาด): Cast one NEW fictional Thai adult aged 20–25 (completely different face, hairstyle, and identity from any person in the reference image) in a completely NEW realistic setting (never matching the reference photo's background). Film from an authentic third-person candid observer perspective while the person naturally performs an everyday activity genuinely using or wearing the exact product. The person stays completely focused on the activity with a natural closed-mouth expression — STRICTLY NEVER look into the camera, NEVER turn toward the camera to pitch or hold up the product like an ad, NEVER speak on camera, and NEVER move their lips. ${multiScene ? 'Use three clean candid cuts: 0–3s WIDE candid establishing shot of the person doing the activity with the product in the setting; 3–6s MEDIUM candid side or three-quarter angle following authentic real-world use mid-activity; 6–10s CLOSER candid in-use shot clearly showing the exact product in action and ending on a calm natural moment.' : 'Use one continuous 10-second candid third-person shot with no cuts showing the person naturally performing the activity with the exact product from start to finish.'} Keep the entire product clearly visible at true scale against hands and body; no collage or split screen. ${audioEndingNote}`
        : `Generate an actual VIDEO from the uploaded product image. Mandatory: vertical portrait 9:16, exactly 10 seconds. Output the video file, not a description or GIF. CRITICAL PRODUCT MATCH LOCK (สินค้าในคลิปต้องเหมือนรูปต้นฉบับ 100% ทุกเฟรม ทุกซีน): The uploaded image is the exact item to show, as if the same physical product were filmed on camera. In every frame and after every cut, keep its shape, proportions, parts, colors, fabric/material, print/pattern, logo, label text, and visible count identical to the reference. Never redesign, recolor, simplify, add or remove parts, invent text, or swap in a similar-looking product; do not tint, desaturate, or shift product colors under any lighting. Only the setting, presenter, and camera may change.${phoneCaseLogoLock} ${multiScene ? 'META SALES SHOT PRIORITY: Use three sequential full-frame front-facing scenes with clean cuts: 0–3s WIDE establishing shot showing the product with the presenter or selling environment; 3–6s MEDIUM shot emphasizing the product and natural demonstration; 6–10s CLOSE product shot showing the front label and material clearly, finishing on a steady sales hero hold with the presenter calmly completing the spoken review before the final silent hold. Keep the camera level and front-facing in all three scenes. No oblique or three-quarter angles, orbit, side views, or product rotation. Change framing by moving the camera closer, never by enlarging the product.' : 'META SINGLE-SCENE PRIORITY: Use one continuous front-facing shot for the full 10 seconds with no cuts or scene changes. Start with a clear product view, show one natural product action through gentle camera or presenter movement, and finish on a steady hero hold with the presenter calmly completing the spoken review before the final silent hold.'} Keep the entire product visible with comfortable margins; no extreme macro or cropped packaging. Preserve product shape, printed artwork, physical size, and contents. Maintain consistency for the newly generated presenter and newly generated setting across scenes, but NEVER copy or match the face, person, background, room, or location from the reference photo. Keep true scale against hands and body. Do not reveal an unseen back or invent hidden details. No collage or split screen. Continue one narration smoothly without restarting. META PRESENTER AGE: When the prompt shows an adult woman or man and specifies no different age, cast a newly generated fictional Thai adult aged 20–25 with a visibly youthful face. Do not copy the age, face, or identity of any person visible in a product reference image; that image is for the product only. Keep the same young presenter in every scene. META THAI SPEECH: Compose the spoken line in natural Thai script first. Strictly NEVER mention, guess, or read any price, baht, cost, discount, promo, or price tier such as หลักร้อย/ราคาเบาๆ (ห้ามบอกราคาเด็ดขาด), even if visible on the uploaded image. Use a fluent native Thai voice with correct tones, vowels and final consonants, complete word endings, and brief natural pauses at phrase boundaries. Speak evenly at a comfortable conversational pace; keep every word intelligible and the voice clearly above music. No slurring, swallowed or rushed syllables, echo, or English-accented Thai. When a visible adult presenter is selected, that presenter speaks the Thai review on camera in their own voice; never use a detached background narrator for that presenter. Keep voiceover only for product-only, hands-only, covered-face, or explicitly selected voiceover modes. Music-only mode has no speech. This selected scene plan overrides conflicting shot-count and camera directions; retain the selected product action and audio mode.`;
    const content = kind === 'video' ? prepareMetaVideoPrompt(prompt) : prompt;
    const isProductOnly = /META PRODUCT-ONLY OVERRIDE/i.test(prompt);
    const presenterDelivery = phoneFilmInstallation ? '' : isFashionSelfie
      ? `FASHION SELFIE PRESENTER: Keep the same NEW adult model wearing the exact reference garment and holding the phone over the face in every frame. Maintain comfortable camera distance showing at least half-body (head to waist/hips) or full-body in every frame — never shoot too close or crop above the waist. The model's hair, underlying face, and appearance must not match anyone in the source image. Keep the gorgeous, scenic new location clearly visible and completely different from the source background. The model never holds the garment in hand and never speaks on camera. ${audioEndingNote}`
      : isHandsOnly
      ? `FIRST-PERSON POV HANDS-ONLY MANDATE (HIGHEST PRIORITY): Strictly first-person POV only. Show only natural hands and forearms holding, touching, or demonstrating the product. Absolutely DO NOT generate, show, or include any face, head, eyes, nose, mouth, body, or on-screen presenter. ${audioEndingNote}`
      : isProductOnly
        ? `PRODUCT-ONLY MANDATE (HIGHEST PRIORITY): Show only the product resting or showcased with camera movement. Absolutely DO NOT generate, show, or include any face, head, body, hands, or presenter. ${audioEndingNote}`
        : isCandidActivity
          ? `CANDID ACTIVITY OFF-SCREEN VOICEOVER PRESENTER (ห้ามมองกล้อง ห้ามขยับปาก แต่ต้องมีเสียงคนพากย์ภาษาไทย): Keep the same brand-new fictional Thai person (face, hairstyle, and identity completely different from any person in the reference photo) genuinely performing a real-life activity using the exact product in a completely new setting. Visually the person keeps a natural closed-mouth expression and eyes focused on the activity — strictly NO eye contact with the camera, NO lip-sync, and NO sales-pitch posing. ${audioEndingNote}${isPlusSize ? ' PLUS-SIZE BODY: Model must have a realistic plus-size / curvy body proportion (สาวอวบ ไม่ใช่คนอ้วน: soft, slightly fuller, never obese) to fit the plus-size garment.' : ''}`
        : kind === 'image'
          ? `PRESENTER REPLACEMENT: If a presenter is requested, create a new fictional Thai presenter with a different face and a calm, natural friendly expression. The uploaded person is only a product-scale reference; do not copy their face, pose, or expression. Strictly generate a completely new, distinct fictional face and a new, non-matching background setting.${isPlusSize ? ' PLUS-SIZE BODY: Model must have a realistic plus-size / curvy body proportion (สาวอวบ ไม่ใช่คนอ้วน: soft, slightly fuller, never obese) to fit the plus-size garment.' : ''}`
          : `PRESENTER DELIVERY: Speak the Thai review normally on camera in a clear, friendly voice without ever mentioning, guessing, or reading any price, baht, cost, discount, or sale (ห้ามบอกราคาเด็ดขาด). A natural smile is fine. Do not laugh or add laughter at the end. FACE & LOCATION REPLACEMENT (CRITICAL): If a presenter is shown, use a brand-new fictional Thai presenter with a completely different face and hairstyle from any person in the reference photo; absolutely never copy, clone, animate, or resemble the source person's face. The setting must also be a completely new location; never copy, clone, or reuse the background scene, room, or location from the reference photo.${isPlusSize ? ' PLUS-SIZE BODY: Model must have a realistic plus-size / curvy body proportion (สาวอวบ ไม่ใช่คนอ้วน: soft, slightly fuller, never obese) to fit the plus-size garment.' : ''}`;
    const plusSizeBody = isPlusSize && !isHandsOnly && !isProductOnly && !phoneFilmInstallation
      ? 'PLUS-SIZE CASTING (HIGHEST PRIORITY): If this shot calls for a model, cast a Thai adult with a soft, slightly fuller curvy figure (สาวอวบ = อวบน่ารัก ไม่ใช่คนอ้วน). For a female presenter, cast a beautiful Thai woman with naturally Thai facial features and soft, polished makeup. Keep her face original and respect any selected face-covering or crop. Give her softly fuller arms, waist, hips, and thighs, but never an obese, heavyset, or large body. The garment must fit this figure at its original scale. Do not make her skinny or put oversized clothing on a slim model. Preserve this build in every shot. The face, hair, and identity must be new. Follow the selected framing.'
      : '';
    const productLetteringOnly = 'META VIDEO TEXT RULE — EVERY FRAME: Preserve ONLY lettering physically part of the original product design, fixed to the same surface, size and position as it moves. Never invent missing letters or copy wording onto other surfaces. Remove all reference-image overlays from the first frame onward, including seller graphics, price stickers, banners, watermarks and UI. Keep backgrounds and props free of writing. No subtitles, captions, titles, generated logos or floating characters. Speech is audio only.';
    const speechOpening = kind === 'video' && !isMusicOnly && !phoneFilmInstallation
      ? 'คำแรกที่พูดต้องเป็นชนิดสินค้าภาษาไทย ตามด้วยจุดเด่นที่ช่วยคนกลุ่มเดียวในสถานการณ์ที่ระบุใน REVIEW AUDIENCE ห้ามทักทาย ห้ามแนะนำตัว ห้ามเรียกผู้ชมก่อนเข้าเรื่อง ทุกฉากและทุกพาร์ต ห้ามโบกมือหรือยกมือไหว้เปิดคลิป'
      : '';
    const opening = kind === 'video' ? [direction, speechOpening, productLetteringOnly, thaiAudioMandate, noPriceRule, plusSizeBody] : [plusSizeBody, direction, metaTextOverlayMandate, noPriceRule];
    const exportReminder = multipart ? `FINAL DELIVERY: Attach the actual joined ${duration}-second MP4 as one file.` : '';
    await enterPrompt([multipart, ...opening, metaLocationDirection(prompt, kind), presenterDelivery, content, exportReminder].filter(Boolean).join('\n').trim());
    await report(`generating-${kind}`);
    let redoAttempts = 0;
    const rejectedVideos = new Map();
    let completedAt;
    const output = await waitFor(async ()=>{
      const allResponses = [...document.querySelectorAll(responseSelector)];
      const response = allResponses.filter(item=>!oldResponses.has(item)).at(-1);
      const alertNodes = [...document.querySelectorAll(alertSelector)];
      const newAlertTexts = [];
      for (const item of alertNodes) {
        const alertText = (item.innerText || item.textContent || '').trim();
        if (!alertText || handledAlerts.get(item) === alertText) continue;
        newAlertTexts.push(alertText);
      }
      const text = [
        response?.innerText || response?.textContent || '',
        ...newAlertTexts
      ].filter(Boolean).join('\n');

      const failure = generationFailure(text);
      const hasNewMedia = response && responseMedia(kind).some(item => !existing.has(item.url));

      if (failure && failure.code === 'META_GENERATION_FAILED' && failure.retryable && !hasNewMedia && redoAttempts < 2 && (response || newAlertTexts.length > 0)) {
        // Mark the failed response and current alert nodes as handled BEFORE sending "ทำใหม่"
        // so the very next poll waits for Meta AI's new reply instead of throwing on the old error.
        allResponses.forEach(item => oldResponses.add(item));
        for (const item of alertNodes) {
          handledAlerts.set(item, (item.innerText || item.textContent || '').trim());
        }
        redoAttempts++;
        completedAt = undefined;
        await report(`redo-attempt-${redoAttempts}-${kind}`);
        await pause(1200);
        await enterPrompt("ทำใหม่");
        await pause(1500);
        return null;
      }

      if (failure && (!multipart || failure.code !== 'META_UNAVAILABLE')) throw failure;
      if (!response) return null;
      const media = responseMedia(kind).filter(item=>!existing.has(item.url));
      if (!multipart) return media[0];
      for (const { element, url } of media.toReversed()) {
        if (rejectedVideos.has(url)) continue;
        if (element.readyState >= 1 && Math.abs(element.duration - duration) > .3) {
          rejectedVideos.set(url, `Meta AI returned ${element.duration.toFixed(2)}s; required ${duration}s`);
          continue;
        }
        if (url.startsWith('https:')) {
          const result = await chrome.runtime.sendMessage({ type: 'META_FETCH_JOINED_VIDEO', payload: { url, duration } });
          check();
          if (result?.ok && result.videoUrl) return { videoUrl: result.videoUrl };
          rejectedVideos.set(url, result?.error || 'Could not retrieve Meta AI video');
        } else if (element.readyState >= 1) {
          return { element, url };
        }
      }
      if (response.querySelector?.('[aria-label="Like this response"]')) {
        completedAt ??= Date.now();
        if (Date.now() - completedAt > 5000) {
          const error = [...rejectedVideos.values()].at(-1) || `Meta AI finished without attaching one joined ${duration}-second MP4`;
          throw failure || Object.assign(new Error(error), { code: 'META_JOINED_VIDEO_MISSING', retryable: false });
        }
      }
      return null;
    }, multipart ? `one joined ${duration}-second video` : `generated ${kind}`, Math.max(1, parts)*10*60*1000);
    await report(`retrieving-${kind}`);
    if (output.videoUrl) return output.videoUrl;
    const fetched = await fetch(output.url);
    if (!fetched.ok) throw new Error(`Meta AI media download failed (${fetched.status})`);
    const blob = await fetched.blob();
    if (!blob.type.startsWith(`${kind}/`)) throw new Error(`Meta AI did not return a ${kind} file`);
    if (kind === 'video') {
      const video = output.element;
      await waitFor(()=>video.readyState>=1,'video metadata',30000);
      if (!Number.isFinite(video.duration) || Math.abs(video.duration-duration)>.3 || Math.abs(video.videoWidth/video.videoHeight-9/16)>.03) {
        throw new Error(`Meta AI returned ${video.videoWidth}x${video.videoHeight}, ${video.duration.toFixed(2)}s; required vertical 9:16, ${duration}s`);
      }
    }
    return blobData(blob);
  }
  async function newChat() {
    await waitFor(composer, 'New chat composer', 60000);
    const hasMessages = () => Boolean(document.querySelector(
      '[aria-label="Your message"], [aria-label*="ข้อความของคุณ" i], [aria-label="Meta AI response"], [aria-label*="Meta AI" i][aria-label*="response" i], [aria-label*="Meta AI" i][aria-label*="ตอบ"], [aria-label*="คำตอบจาก Meta AI" i]'
    ));
    // ถ้าอยู่หน้าแรก (/) และยังไม่มีข้อความแชทเก่า ถือว่าพร้อมใช้งานทันที — ห้ามสั่ง location.href reload เพราะจะฆ่า content script ที่กำลังรันอยู่!
    if (location.pathname === '/' && !hasMessages()) {
      return;
    }
    const isNewChatLabel = text => /^(?:new chat|แชทใหม่|การแชทใหม่|สนทนาใหม่)$/i.test(text) || /new chat|แชทใหม่|สนทนาใหม่/i.test(text);
    const findNewChatLink = () => {
      const anchors = [...document.querySelectorAll('a[href]')].filter(visible);
      const byAnchor = anchors.find(link => {
        try {
          return new URL(link.href, location.href).pathname === '/' && isNewChatLabel(label(link));
        } catch {
          return false;
        }
      });
      if (byAnchor) return byAnchor;
      return [...document.querySelectorAll('button, [role="button"]')].find(el => visible(el) && !el.disabled && isNewChatLabel(label(el)))
        || anchors.find(link => {
          try { return new URL(link.href, location.href).pathname === '/'; } catch { return false; }
        });
    };
    const link = findNewChatLink();
    if (!link) {
      // ไม่เจอปุ่ม New chat — ห้ามตั้ง location.href (จะรีโหลดและฆ่างานที่กำลังรัน) ให้ทำงานต่อในหน้าปัจจุบัน
      return;
    }
    await click(link);
    await waitFor(async () => {
      // Check if "Discard prompt?" confirmation dialog popped up (English & Thai)
      const discardBtn = button(/^(?:discard|ละทิ้ง|ทิ้ง)$/i) || [...document.querySelectorAll('button, [role="button"]')].find(b => visible(b) && !b.disabled && /discard|ละทิ้ง/i.test(label(b)));
      if (discardBtn) {
        discardBtn.click();
        await pause(500);
      }
      return composer() && (!hasMessages() || location.pathname === '/');
    }, 'empty New chat', 15000).catch(() => {});
  }
  async function generateWithRetry(kind, prompt, references, parts = 1) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await generate(kind,prompt,references,parts);
      } catch (error) {
        check();
        if (!error.retryable || attempt === 1) throw error;
        await report(`retrying-${kind}`);
        await pause(3000);
        check();
        await newChat();
      }
    }
  }
  async function run(payload) {
    let imgUrl = '';
    try {
      await newChat();
      const prompts = typeof payload.prompt === 'string' ? {imagePrompt:payload.prompt,videoPrompt:payload.prompt} : payload.prompt;
      if (payload.phase !== 'video') imgUrl = await generateWithRetry('image',prompts.imagePrompt,payload.references || []);
      const videoReferences = imgUrl ? [imgUrl] : (payload.references || []);
      const parts = [2, 3, 4].includes(payload.options?.metaVideoParts) ? payload.options.metaVideoParts : 1;
      const resultUrl = payload.phase === 'image' ? imgUrl : await generateWithRetry('video',prompts.videoPrompt,videoReferences,parts);
      await chrome.storage.local.set({[`metaJob:${payload.jobId}`]:{result:{ok:true,resultUrl,imgUrl,provider:'meta-ai'}}});
    } catch (error) {
      await chrome.storage.local.set({[`metaJob:${payload.jobId}`]:{result:{ok:false,error:error.message,code:error.code,retryable:error.retryable,imgUrl,pageUrl:location.href}}});
    } finally {
      running = false;
      await chrome.runtime.sendMessage({type:'META_DONE'}).catch(()=>{});
    }
  }
  chrome.runtime.onMessage.addListener((message,sender,reply)=>{
    if (message.type === 'META_READY') {
      reply({ready: document.readyState === 'complete' && Boolean(composer())});
    }
    if (message.type === 'META_STOP') {stopped=true;reply({stopped:true});}
    if (message.type === 'META_RUN') {
      if (running) {reply({accepted:false,error:'Meta AI is already generating'});return;}
      running=true;stopped=false;activeJobId=message.payload.jobId;reply({accepted:true});
      run(message.payload);
    }
  });
})();
