import { fetchShowcaseProducts } from "./modules/tiktok-api.js";
import { resolveProductUrl } from "./modules/prompt-builder.js";
import { readMp4VideoMetadata } from "./modules/meta-video.js";
import {
  SHOPEE_OFFER_URL,
  SHOPEE_PRODUCT_HOSTS,
  SHOPEE_SHORT_HOSTS,
  parseShopeeUrl,
  extractShopeeIds,
  shopeeProductId,
  applyShopeeOfferCsv,
  mergeShopeeCsvTexts
} from "./modules/shopee-links.js";
const lastWindowFocusTime = {};

async function focusTabAndWindowIfNeeded(tabId, windowId) {
  if (tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab && !tab.active) {
        // บังคับให้แท็บกลับมา Active เสมอ เพื่อให้เบราว์เซอร์ยอมเรนเดอร์เลย์เอาต์
        await chrome.tabs.update(tabId, { active: true });
      }
    } catch (e) {
      console.error("Activate tab error:", e);
    }
  }

  if (!windowId) return;

  try {
    const win = await chrome.windows.get(windowId);
    if (win.state === "minimized") {
      // ถ้าหน้าต่างถูกย่ออยู่ (minimized) จำเป็นต้องดึงกลับมาเป็น normal เสนอเพื่อไม่ให้การคำนวณตำแหน่ง/เลย์เอาต์พัง
      await chrome.windows.update(windowId, { state: "normal", focused: true });
      await new Promise((r) => setTimeout(r, 500));
      lastWindowFocusTime[windowId] = Date.now();
      return;
    }
  } catch (err) {
    console.error("ตรวจสอบสถานะหน้าต่างล้มเหลว:", err);
  }

  const now = Date.now();
  const lastTime = lastWindowFocusTime[windowId] || 0;
  // ถ้าเพิ่งโฟกัสไปเมื่อไม่ถึง 8 วินาทีที่แล้ว ไม่ต้องโฟกัสซ้ำ เพื่อไม่ให้รบกวนหน้าจอผู้ใช้ถี่เกินไป
  if (now - lastTime < 8000) {
    return;
  }
  lastWindowFocusTime[windowId] = now;
  try {
    await chrome.windows.update(windowId, { focused: true });
    await new Promise((r) => setTimeout(r, 300));
  } catch (err) {
    console.error("focusWindowIfNeeded error:", err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => { });
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  if (chrome.sidePanel?.open && tab?.windowId) {
    await chrome.sidePanel.open({ windowId: tab.windowId });
    return;
  }
  await openCreatorTab();
});

let lastActiveFlowTabId = null;

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab?.url && tab.url.includes("flow.google.com")) {
    lastActiveFlowTabId = tabId;
    const info = extractFlowUserInfo(tab.url);
    chrome.storage.local.set({
      flowUserInfo: info || { pathPrefix: "", authUser: "" }
    }).catch(() => {});
  }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    if (tab?.url && tab.url.includes("flow.google.com")) {
      lastActiveFlowTabId = tab.id;
      const info = extractFlowUserInfo(tab.url);
      chrome.storage.local.set({
        flowUserInfo: info || { pathPrefix: "", authUser: "" }
      }).catch(() => {});
    }
  } catch {}
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === lastActiveFlowTabId) {
    lastActiveFlowTabId = null;
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  routeMessage(message, sender)
    .then((payload) => sendResponse({ ok: true, ...payload }))
    .catch((error) => sendResponse({ ok: false, error: error.message || "เกิดข้อผิดพลาด" }));
  return true;
});

async function routeMessage(message, sender) {
  switch (message?.type) {
    case "FETCH_PRODUCTS":          return fetchShowcaseProducts(message.payload);
    case "PULL_SHOPEE_PRODUCTS":     return pullShopeeProducts(message.payload);
    case "SHOPEE_CHECK_AFFILIATE_LOGIN": return checkShopeeAffiliateLogin();
    case "SHOPEE_EXPORT_LINKS":      return exportShopeeLinks(message.payload);
    case "SHOPEE_LINK_JOB_FINISH":   return finishShopeeLinkJob(message.payload, sender);
    case "SHOPEE_CSV_CAPTURE_START": return startShopeeCsvCapture(sender?.tab?.id);
    case "SHOPEE_CSV_CAPTURE_POP":   return popShopeeCsvCapture(sender?.tab?.id);
    case "SHOPEE_CSV_CAPTURE_STOP":  return stopShopeeCsvCapture(sender?.tab?.id);
    case "SHOPEE_CLICK_POINT":       return clickPointWithDebugger(message.payload, sender, { detachAfter: true });
    case "SHOPEE_FETCH_IMAGES":      return readShopeeProductPage(message.payload);
    case "SHOPEE_CUSTOM_LINK":
      if (sender.url !== chrome.runtime.getURL("sidepanel.html")) throw new Error("เปิดจากแผงสินค้าเท่านั้น");
      return createShopeeCustomLink(message.payload?.url);
    case "SHOPEE_IMPORT_PRODUCT":    return readShopeeProductPage(message.payload, true);
    case "SHOPEE_CLOSE_SCRAPE_TAB":  return closeShopeeScrapeTab();
    case "OPEN_META_AI":             return openMetaAI(message.payload);
    case "META_FETCH_JOINED_VIDEO":  return fetchMetaJoinedVideo(message.payload, sender);
    case "META_INSERT_TEXT":         return insertTextWithDebugger(message.payload, sender);
    case "META_PRESS_ENTER":         return pressEnterWithDebugger(sender);
    case "META_CLICK":               return clickPointWithDebugger(message.payload, sender, { detachAfter: false });
    case "META_DONE": {
      const tabId = sender?.tab?.id;
      const {activeMetaTabId} = await chrome.storage.local.get("activeMetaTabId");
      if (activeMetaTabId === tabId) await chrome.storage.local.remove("activeMetaTabId");
      return detachDebuggerTab(tabId);
    }
    case "OPEN_GOOGLE_FLOW":         return openGoogleFlow(message.payload);
    case "FLOW_FRAME_SLOTS": {
      const nodes = await getFlowAXTree(sender?.tab?.id);
      const hasButton = label => nodes.some(node => String(node?.role?.value || "").toLowerCase() === "button" && label.test(axText(node).trim()));
      return { emptyEnd: hasButton(/^(?:end(?: frame)?|สิ้นสุด)$/i), emptyStart: hasButton(/^(?:start(?: frame)?|เริ่ม)$/i) };
    }
    case "DOWNLOAD_VIDEO":           return downloadVideo(message.payload);
    case "FLOW_FETCH_STORY_CLIP":    return fetchFlowStoryClip(message.payload, sender);
    case "DOWNLOAD_FILE":            return downloadFile(message.payload);
    case "FETCH_IMAGE_DATA":         return fetchImageData(message.payload);
    case "POST_TO_TIKTOK":           return postToTikTok(message.payload);
    case "GET_FLOW_SETTINGS":        return getFlowSettings();
    case "FLOW_INSERT_TEXT":         return insertTextWithDebugger(message.payload, sender);
    case "FLOW_HOVER_POINT":         return clickPointWithDebugger(message.payload, sender, { hoverOnly: true });
    case "FLOW_CLICK_POINT":         return clickPointWithDebugger(message.payload, sender, { detachAfter: false });
    case "FLOW_ATTACH_MEDIA_BY_NAME": return attachFlowMediaByAccessibleName(message.payload, sender);
    case "FLOW_ATTACH_START_FRAME": return attachFlowStartFrame(message.payload, sender);
    case "FLOW_CLICK_ADD_TO_PROMPT": return clickFlowAddToPrompt(message.payload, sender);
    case "FLOW_FIND_GENERATED_MEDIA": return findFlowGeneratedMedia(message.payload, sender);
    case "FLOW_DEBUGGER_ATTACH":     return ensureDebuggerAttached(sender?.tab?.id).then(() => ({ ok: true }));
    case "FLOW_DEBUGGER_DETACH":     return detachDebuggerTab(sender?.tab?.id);
    case "FLOW_PING":                return { pong: true };
    case "FLOW_CONTENT_READY":       return { ok: true };
    case "FLOW_PIPELINE_DONE":       return handleFlowPipelineDone(message.payload);
    case "FLOW_STOP":                return stopFlowPipeline();
    case "TIKTOK_STOP":              return stopTikTokStudioPipeline();
    case "TIKTOK_SEND_DRAFT":        return sendTikTokDraft(message.payload);
    case "TIKTOK_STUDIO_LOG":        console.log("TikTok Studio:", message.message); return { ok: true };
    case "TIKTOK_DONE":              return handleTikTokDone(message.payload);
    case "FACEBOOK_STOP":            return stopFacebookReelsPipeline();
    case "FACEBOOK_SEND_REEL":       return sendFacebookReel(message.payload);
    case "FACEBOOK_REEL_PUBLISHED":  return handleFacebookReelPublished(message.payload, sender);
    case "FACEBOOK_INSERT_TEXT":     return insertTextWithDebugger(message.payload, sender);
    case "FACEBOOK_CLICK_POINT":     return clickPointWithDebugger(message.payload, sender, { detachAfter: false });
    case "FACEBOOK_PRESS_ENTER":     return pressEnterWithDebugger(sender);
    case "FACEBOOK_REELS_LOG":       console.log("Facebook Reels:", message.message); return { ok: true };
    case "FACEBOOK_DONE":            return handleFacebookDone(message.payload);
    case "PIPELINE_LOG":             console.log("Pipeline:", message.payload); return { ok: true };
    case "CLEAR_SITE_DATA":          return clearGoogleFlowSiteData(message.payload || {});
    default: throw new Error("ไม่รู้จักคำสั่งที่ส่งมา");
  }
}

async function clearGoogleFlowSiteData({ reload = true } = {}) {
  console.log("[Background] Clearing flow.google.com site data (preserving login)...");
  try {
    await new Promise((resolve, reject) => {
      chrome.browsingData.remove(
        {
          origins: [
            "https://flow.google.com"
          ]
        },
        {
          cacheStorage: true,
          cookies: false, // ไม่ลบคุกกี้ เพื่อไม่ให้หลุดล็อกอิน Google Account
          fileSystems: false,
          indexedDB: false, // ไม่ลบ IndexedDB เพื่อรักษา Session/Token การล็อกอิน
          localStorage: false, // ไม่ลบ LocalStorage เพื่อรักษา Token ล็อกอิน
          serviceWorkers: false,
          webSQL: false,
          cache: true
        },
        () => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve();
          }
        }
      );
    });
    console.log("[Background] flow.google.com site data cleared successfully.");

    if (reload) {
      // รีเฟรชแท็บ Google Flow ทั้งหมดที่เปิดอยู่อัตโนมัติ
      try {
        const flowTabs = await queryFlowTabs();
        for (const tab of flowTabs) {
          if (tab.id) {
            chrome.tabs.reload(tab.id);
          }
        }
      } catch (e) {
        console.warn("[Background] Reload tabs warning:", e);
      }
    } else {
      console.log("[Background] Skipping Flow tab reload so the active pipeline can recover in-place.");
    }

    return { ok: true };
  } catch (error) {
    console.error("[Background] Failed to clear flow.google.com site data:", error);
    return { ok: false, error: error.message };
  }
}

// เก็บ tab ที่ debugger attach ค้างไว้ — ไม่ detach ทันทีหลังแต่ละ action
// เพราะ infobar "extension started debugging" ดันหน้าลง ถ้า detach แล้ว attach ใหม่
// พิกัดที่วัดไว้ก่อนหน้าจะเพี้ยน ทำให้คลิก Generate พลาดตำแหน่ง
const attachedDebuggerTabs = new Set();
let flowStopVersion = 0;
let tiktokStopVersion = 0;
let facebookStopVersion = 0;

async function ensureDebuggerAttached(tabId) {
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (error) {
    // SW อาจ restart แล้ว Set หาย แต่ debugger ยัง attach อยู่จริง — ถือว่าพร้อมใช้งาน
    if (!/already attached/i.test(error?.message || "")) throw error;
  }
  attachedDebuggerTabs.add(tabId);
}

async function detachDebuggerTab(tabId) {
  if (tabId == null) return { detached: false };
  attachedDebuggerTabs.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
    return { detached: true };
  } catch (error) {
    return { detached: false };
  }
}

// detach อัตโนมัติถ้า tab ปิด หรือ debugger หลุด
chrome.debugger.onDetach?.addListener((source) => {
  if (source?.tabId != null) attachedDebuggerTabs.delete(source.tabId);
});

const lastDebuggerPositions = new Map();

function easeInOutQuad(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function getBezierPoints(x0, y0, x3, y3, steps) {
  const points = [];
  const dx = x3 - x0;
  const dy = y3 - y0;
  const p1x = x0 + dx * 0.25 + (Math.random() - 0.5) * 120;
  const p1y = y0 + dy * 0.25 + (Math.random() - 0.5) * 120;
  const p2x = x0 + dx * 0.75 + (Math.random() - 0.5) * 120;
  const p2y = y0 + dy * 0.75 + (Math.random() - 0.5) * 120;
  for (let i = 1; i <= steps; i++) {
    const t = easeInOutQuad(i / steps);
    const mt = 1 - t;
    const x = mt * mt * mt * x0 + 3 * mt * mt * t * p1x + 3 * mt * t * t * p2x + t * t * t * x3;
    const y = mt * mt * mt * y0 + 3 * mt * mt * t * p1y + 3 * mt * t * t * p2y + t * t * t * y3;
    points.push({ x, y });
  }
  return points;
}

// Flow's current media grid is rendered in an encapsulated component. The
// page content script can upload a file, but cannot query or click its tile.
// CDP's accessibility tree crosses that boundary, so use it only for the
// one stable UI operation needed here: file-name tile -> More options -> Add
// to prompt. This keeps the rest of the pipeline in the normal content script.
function axText(node) {
  return String(node?.name?.value || node?.description?.value || "").trim();
}

async function getFlowAXTree(tabId) {
  await ensureDebuggerAttached(tabId);
  const result = await chrome.debugger.sendCommand({ tabId }, "Accessibility.getFullAXTree");
  return result?.nodes || [];
}

async function clickAXNode(tabId, node) {
  const { x, y } = await getAXNodeCenter(tabId, node);
  const target = { tabId };
  await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
  await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

async function getAXNodeCenter(tabId, node) {
  const backendNodeId = node?.backendDOMNodeId;
  if (!backendNodeId) throw new Error("Flow accessibility node has no clickable DOM target");
  const model = await chrome.debugger.sendCommand({ tabId }, "DOM.getBoxModel", { backendNodeId });
  const quad = model?.model?.content || model?.model?.border;
  if (!Array.isArray(quad) || quad.length < 8) throw new Error("Flow accessibility node has no visible bounds");
  return {
    x: Math.round((quad[0] + quad[2] + quad[4] + quad[6]) / 4),
    y: Math.round((quad[1] + quad[3] + quad[5] + quad[7]) / 4)
  };
}

async function attachFlowMediaByAccessibleName(payload, sender) {
  const tabId = sender?.tab?.id;
  const fileName = String(payload?.fileName || "").trim();
  if (!tabId || !fileName) throw new Error("Missing Flow tab or uploaded filename");
  const expected = fileName.toLowerCase();
  const matchesUploadedLabel = (label) => {
    if (!label) return false;
    if (label === expected) return true;
    const stripped = label.replace(/^(?:image|photo|upload(?:ed)?|drive_folder_upload)\s*/i, "").trim();
    return stripped === expected;
  };
  const findNode = (nodes, predicate) => nodes.find(node => predicate(node, axText(node).toLowerCase(), String(node?.role?.value || "").toLowerCase()));
  const isAddToPromptLabel = (label) =>
    label === "add to prompt"
    || label.includes("add to prompt")
    || label.includes("use as input")
    || label.includes("เพิ่มไปยังพรอมต์");

  let nodes = await getFlowAXTree(tabId);
  const tile = findNode(nodes, (node, label, role) => role === "button" && label === expected)
    || findNode(nodes, (node, label, role) => role === "button" && matchesUploadedLabel(label));
  if (!tile) return { found: false, attached: false };

  // Ensure the tile is scrolled into the viewport before computing coordinates.
  if (tile.backendDOMNodeId) {
    await chrome.debugger.sendCommand({ tabId }, "DOM.scrollIntoViewIfNeeded", {
      backendNodeId: tile.backendDOMNodeId
    }).catch(() => {});
    await delay(150);
  }

  // A direct click on a current Flow tile opens its editor. Hovering exposes
  // the tile's own overflow control without leaving the project canvas.
  const tileCenter = await getAXNodeCenter(tabId, tile);
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
    type: "mouseMoved", x: tileCenter.x, y: tileCenter.y, button: "none"
  });
  await delay(250);
  nodes = await getFlowAXTree(tabId);
  const candidates = nodes.filter(node => {
    const label = axText(node).toLowerCase();
    return String(node?.role?.value || "").toLowerCase().includes("button")
      && /^(?:more options|more_vert|ตัวเลือกเพิ่มเติม)$/i.test(label);
  });
  const positioned = await Promise.all(candidates.map(async node => ({
    node,
    center: await getAXNodeCenter(tabId, node).catch(() => null)
  })));
  const moreOptions = positioned
    .filter(item => item.center)
    .sort((a, b) => {
      const aDistance = Math.hypot(a.center.x - tileCenter.x, a.center.y - tileCenter.y);
      const bDistance = Math.hypot(b.center.x - tileCenter.x, b.center.y - tileCenter.y);
      return aDistance - bDistance;
    })[0]?.node;

  if (moreOptions) {
    await clickAXNode(tabId, moreOptions);
    await delay(150);
  } else {
    // Fallback: right-click the tile directly to open Flow's context menu.
    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
      type: "mousePressed", x: tileCenter.x, y: tileCenter.y, button: "right", clickCount: 1
    });
    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
      type: "mouseReleased", x: tileCenter.x, y: tileCenter.y, button: "right", clickCount: 1
    });
    await delay(250);
  }

  nodes = await getFlowAXTree(tabId);
  const addToPrompt = findNode(nodes, (_node, label) => isAddToPromptLabel(label));
  if (!addToPrompt) {
    return {
      found: true,
      attached: false,
      error: moreOptions
        ? "Opened upload menu but Add to prompt was unavailable"
        : "Hovered/right-clicked upload tile but Add to prompt was unavailable"
    };
  }

  await clickAXNode(tabId, addToPrompt);
  await delay(250);
  return { found: true, attached: true, key: `ax:${fileName}`, label: fileName };
}

async function clickFlowAddToPrompt(payload, sender) {
  const tabId = sender?.tab?.id;
  if (!tabId) return { ok: false, error: "Missing Flow tab" };
  await ensureDebuggerAttached(tabId);
  const findNode = (nodes, predicate) => nodes.find(node => predicate(node, axText(node).toLowerCase(), String(node?.role?.value || "").toLowerCase()));
  let nodes = await getFlowAXTree(tabId);
  const addToPrompt = findNode(nodes, (_node, label) => {
    const l = (label || "").toLowerCase();
    return l === "add to prompt" || l.includes("add to prompt") || l.includes("use as input") || l.includes("เพิ่มไปยังพรอมต์");
  });
  if (addToPrompt) {
    await clickAXNode(tabId, addToPrompt);
    await delay(300);
    return { ok: true, clicked: true };
  }
  return { ok: false, error: "Add to prompt not found in Flow AX tree" };
}

function findFlowFrameAsset(nodes, fileName) {
  const list = nodes.find(node => /^(?:asset list|รายการสื่อ)$/i.test(axText(node)));
  if (!list) return null;
  const byId = new Map(nodes.map(node => [node.nodeId, node]));
  const pending = [...(list.childIds || [])];
  const matches = [];
  while (pending.length) {
    const node = byId.get(pending.pop());
    if (!node) continue;
    if (node.backendDOMNodeId && axText(node).toLowerCase() === fileName.toLowerCase()) matches.push(node);
    pending.push(...(node.childIds || []));
  }
  return matches.find(node => node.role?.value === "option") || matches.at(-1) || null;
}

async function attachFlowStartFrame({ fileName } = {}, sender) {
  const tabId = sender?.tab?.id;
  if (!tabId || !/^tvc-start-[\da-f]{8}\.[a-z0-9]+$/i.test(fileName || "")) {
    throw new Error("Missing the exact uploaded image for Flow’s Start frame");
  }
  // Flow switches from its home page to a project within the same document.
  // A content-script sender can still report the document's original URL.
  if (!isFlowProjectUrl((await chrome.tabs.get(tabId)).url || "")) {
    throw new Error("The Flow tab is not on a project for Start-frame selection");
  }
  const version = flowStopVersion;
  const isButton = (node, name) => node.backendDOMNodeId && node.role?.value === "button" && name.test(axText(node));
  const nodes = await getFlowAXTree(tabId);
  const start = nodes.find(node => isButton(node, /^(?:start(?: frame)?|เริ่ม)$/i));
  if (!start) throw new Error("Flow’s Start frame slot is unavailable");
  await clickAXNode(tabId, start);

  const waitForNode = async (find, duration, error) => {
    const end = Date.now() + duration;
    while (Date.now() < end) {
      assertRunNotStopped(version, flowStopVersion);
      const node = find(await getFlowAXTree(tabId));
      if (node) return node;
      await delay(350);
    }
    throw new Error(error);
  };
  const matchesPreview = nodes => nodes.some(node => axText(node).toLowerCase() === `preview of ${fileName.toLowerCase()}`);
  const isSelected = asset => asset?.properties?.some(property => property.name === "selected" && property.value?.value === true);
  const asset = await waitForNode(items => findFlowFrameAsset(items, fileName), 35000, "The uploaded image did not appear in Flow’s Start-frame picker");
  const currentPicker = await getFlowAXTree(tabId);
  if (!matchesPreview(currentPicker) && !isSelected(findFlowFrameAsset(currentPicker, fileName))) await clickAXNode(tabId, asset);
  const add = await waitForNode(items => {
    if (!matchesPreview(items) && !isSelected(findFlowFrameAsset(items, fileName))) return null;
    return items.find(node => isButton(node, /^(?:add to prompt|เพิ่มไปยังพรอมต์)$/i)
      && !node.properties?.some(property => property.name === "disabled" && property.value?.value === true));
  }, 20000, "Flow’s Start-frame picker did not offer Add to prompt for the selected upload");
  await clickAXNode(tabId, add);
  await waitForNode(items => items.find(node => isButton(node, /^(?:end(?: frame)?|สิ้นสุด)$/i)
    && !items.some(candidate => isButton(candidate, /^(?:start(?: frame)?|เริ่ม)$/i))),
  6000, "Flow did not put the uploaded image in the Start slot");
  return { attached: true };
}

// Flow v2 keeps generated thumbnails inside the same encapsulated grid as
// uploads. Expose the media URL through the flattened CDP DOM so the content
// script can finish the pipeline without waiting forever on an empty DOM view.
async function findFlowGeneratedMedia(payload, sender) {
  const tabId = sender?.tab?.id;
  if (!tabId) return { found: false };
  await ensureDebuggerAttached(tabId);

  // A finished Flow video tile shows only a thumbnail; its <video> element
  // exists only while the pointer is over the tile. Hover each thumbnail and
  // read the video source in the same call, before anything moves the pointer
  // away. Skip tiles that were already there before this generation.
  if (payload?.phase === "video") {
    try {
      const exclude = new Set((payload.excludeUrls || []).map(url => String(url).split(/[?#]/)[0]));
      const readAtPoint = async (x, y, what) => {
        const evaluated = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const deepElementFromPoint = (px, py) => {
              let el = document.elementFromPoint(px, py);
              while (el && el.shadowRoot) {
                const next = el.shadowRoot.elementFromPoint(px, py);
                if (!next || next === el) break;
                el = next;
              }
              return el;
            };
            const findTile = (start) => {
              let cur = start;
              while (cur) {
                if (cur.matches?.('flow-video-tile, flow-grid-tile-container, [role="gridcell"], article, div[class*="grid-tile"], div[class*="tile"]')) return cur;
                cur = cur.parentElement || cur.getRootNode?.()?.host || null;
              }
              return null;
            };
            const queryDeep = (root, selector) => {
              if (!root) return [];
              const found = [...(root.querySelectorAll?.(selector) || [])];
              for (const el of root.querySelectorAll?.('*') || []) {
                if (el.shadowRoot) found.push(...queryDeep(el.shadowRoot, selector));
              }
              return found;
            };
            const readVideo = (v) => v?.currentSrc || v?.src || v?.querySelector?.('source')?.src || '';
            const tile = findTile(deepElementFromPoint(${x}, ${y}));
            if (${JSON.stringify(what)} === 'thumb') {
              if (!tile) return '';
              const img = queryDeep(tile, 'img')[0];
              return img?.currentSrc || img?.src || '';
            }
            if (tile) {
              for (const video of queryDeep(tile, 'video')) {
                const src = readVideo(video);
                if (src) return src;
              }
            }
            // Fallback: Flow may mount the active hovered <video> inside a shadow root or overlay portal.
            const excludeList = ${JSON.stringify([...exclude])};
            for (const video of queryDeep(document, 'video')) {
              const src = readVideo(video);
              if (/^(?:https:|blob:)/i.test(src) && !excludeList.includes(src.split(/[?#]/)[0])) return src;
            }
            return '';
          })()`
        }).catch(() => null);
        return String(evaluated?.result?.value || "");
      };
      const axNodes = await getFlowAXTree(tabId);
      const thumbnails = axNodes.filter(node => /generated\s+video\s+thumbnail/i.test(axText(node)) || /generated\s+video|วิดีโอที่สร้าง/i.test(axText(node)));
      let freshThumbnail = null;
      for (const thumbnail of thumbnails) {
        if (thumbnail.backendDOMNodeId) {
          await chrome.debugger.sendCommand({ tabId }, "DOM.scrollIntoViewIfNeeded", {
            backendNodeId: thumbnail.backendDOMNodeId
          }).catch(() => {});
          await new Promise(resolve => setTimeout(resolve, 150));
        }
        const { x, y } = await getAXNodeCenter(tabId, thumbnail);
        const thumbnailUrl = await readAtPoint(x, y, "thumb");
        if (thumbnailUrl && exclude.has(thumbnailUrl.split(/[?#]/)[0])) continue;
        const label = axText(thumbnail);
        if (!freshThumbnail) freshThumbnail = { label, thumbnailUrl };
        await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
          type: "mouseMoved", x, y, button: "none"
        });
        for (let i = 0; i < 10; i += 1) {
          await new Promise(resolve => setTimeout(resolve, 300));
          const videoUrl = await readAtPoint(x, y, "video");
          if (/^(?:https:|blob:)/i.test(videoUrl) && !exclude.has(videoUrl.split(/[?#]/)[0])) {
            return { found: true, mediaUrl: videoUrl, key: `cdp:${videoUrl}`, thumbnailUrl, label };
          }
        }
      }
      if (freshThumbnail) {
        const captured = await captureFlowOriginalDownload(tabId, freshThumbnail.label).catch(() => null);
        if (captured?.base64) {
          const dataUrl = `data:${captured.mimeType || "video/mp4"};base64,${captured.base64}`;
          return { found: true, mediaUrl: dataUrl, key: `cdp:thumb:${freshThumbnail.thumbnailUrl || freshThumbnail.label}`, thumbnailUrl: freshThumbnail.thumbnailUrl, label: freshThumbnail.label };
        }
      }
      if (thumbnails.length) return { found: false, revealedVideoTile: true };
      const hasActiveProgress = axNodes.some(node => /^\d{1,3}\s*%$/.test(axText(node)));
      if (!hasActiveProgress) {
        const failureNode = axNodes.find(node => /(?:audio\s+generation\s+failed|unusual\s+activity|you\s+will\s+be\s+refunded|violate|couldn'?t\s+generate|could\s+not\s+generate|please\s+try\s+a\s+different\s+prompt)/i.test(axText(node)));
        if (failureNode) {
          return { found: false, failed: true, failureReason: axText(failureNode) };
        }
      }
    } catch (error) {
      console.warn("[Background] Unable to reveal Flow video thumbnail:", error?.message || error);
    }
  }

  const excludeSet = new Set((payload?.excludeUrls || []).map(url => String(url).split(/[?#]/)[0]));
  const isVideoPhase = payload?.phase === "video";
  const result = await chrome.debugger.sendCommand({ tabId }, "DOM.getFlattenedDocument", { depth: -1, pierce: true });
  const nodes = result?.nodes || [];
  const urls = [];
  for (const node of nodes) {
    const name = String(node?.nodeName || '').toUpperCase();
    if (isVideoPhase ? (name !== 'VIDEO' && name !== 'SOURCE') : (name !== 'IMG' && name !== 'VIDEO')) continue;
    const attrs = node?.attributes || [];
    for (let i = 0; i < attrs.length; i += 2) {
      const attrName = String(attrs[i]).toLowerCase();
      if (isVideoPhase ? !/^(src|data-src|data-url)$/.test(attrName) : !/^(src|poster|href|data-src|data-url|style)$/.test(attrName)) continue;
      const raw = String(attrs[i + 1] || '');
      const candidates = attrName === 'style'
        ? [...raw.matchAll(/url\(["']?([^"')]+)["']?\)/gi)].map(m => m[1])
        : [raw];
      for (const src of candidates) {
        if (/^(https?:|blob:|data:)/i.test(src) && !/1\.jpg/i.test(src) && !excludeSet.has(src.split(/[?#]/)[0])) urls.push(src);
      }
    }
  }
  // The uploaded reference is filtered above. Flow may expose only one
  // generated thumbnail (and may render it inside a closed component), so a
  // single remaining media URL is sufficient evidence of a result.
  const mediaUrl = urls.at(-1) || '';
  if (mediaUrl) return { found: true, mediaUrl, key: `cdp:${mediaUrl}` };

  // Flow renders result tiles inside nested shadow roots. Runtime.evaluate
  // can traverse those roots and read the playable media source directly.
  const evaluated = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
    awaitPromise: true,
    returnByValue: true,
    expression: `(() => {
      const out = [];
      const excludeList = ${JSON.stringify([...excludeSet])};
      const selector = ${JSON.stringify(isVideoPhase ? "video" : "img,video")};
      const visit = root => {
        for (const el of root.querySelectorAll?.('*') || []) {
          if (el.matches?.(selector)) {
            const src = ${isVideoPhase ? "el.currentSrc || el.src || el.querySelector?.('source')?.src || ''" : "el.currentSrc || el.src || el.poster || el.querySelector?.('source')?.src || ''"};
            if (/^(https?:|blob:|data:)/i.test(src) && !/1\\.jpg/i.test(src) && !excludeList.includes(src.split(/[?#]/)[0])) out.push(src);
          }
          if (el.shadowRoot) visit(el.shadowRoot);
        }
      };
      visit(document);
      return out;
    })()`
  }).catch(() => null);
  const deepUrl = evaluated?.result?.value?.at?.(-1) || '';
  if (deepUrl) return { found: true, mediaUrl: deepUrl, key: `cdp:${deepUrl}` };

  // Editor views often render the asset through canvas/WebCodecs, leaving no
  // img/video element. The CDN URL is still present in the page's resource
  // timing buffer; use the newest media-looking request as the handoff URL.
  const perf = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
    returnByValue: true,
    expression: `performance.getEntriesByType('resource').map(e => e.name).filter(u => /(?:mp4|webm|png|jpe?g|avif|webp|media|blob)/i.test(u) && !/1\\.jpg/i.test(u)).slice(-20)`
  }).catch(() => null);
  const perfUrls = perf?.result?.value || [];
  const perfUrl = perfUrls.at(-1) || '';
  return perfUrl ? { found: true, mediaUrl: perfUrl, key: `cdp:${perfUrl}` } : { found: false };
}

async function clickPointWithDebugger(payload, sender, options = {}) {
  const tabId = sender?.tab?.id;
  const x = Number(payload?.x);
  const y = Number(payload?.y);
  if (!tabId) throw new Error("ไม่พบ tab สำหรับกดปุ่ม");
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error("ตำแหน่งปุ่ม Generate ไม่ถูกต้อง");
  }

  // ดึงข้อมูล tab เพื่อเอา windowId มาขยาย/โฟกัสหน้าต่าง (กันเคสย่อหน้าต่างไว้ทำให้พิกัดเพี้ยนหรือกดไม่ได้)
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.windowId) {
      await focusTabAndWindowIfNeeded(tabId, tab.windowId);
    }
  } catch (err) {
    console.error("โฟกัสหน้าต่างล้มเหลว:", err);
  }

  const target = { tabId };
  try {
    await ensureDebuggerAttached(tabId);

    // เลียนแบบวิถีการขยับเมาส์ลากเป็นเส้นโค้ง Bezier ไปยังจุดคลิก
    const start = lastDebuggerPositions.get(tabId) || { x: 500, y: 400 };
    const distance = Math.hypot(x - start.x, y - start.y);
    if (distance > 5) {
      const steps = Math.max(8, Math.min(30, Math.floor(distance / 20)));
      const points = getBezierPoints(start.x, start.y, x, y, steps);
      for (const pt of points) {
        await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: pt.x,
          y: pt.y,
          button: "none"
        });
        await new Promise((r) => setTimeout(r, 6 + Math.random() * 8));
      }
    }

    // เลื่อนเมาส์ไปยังตำแหน่งเป้าหมายปลายทางตัวจริง
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none"
    });
    lastDebuggerPositions.set(tabId, { x, y });

    if (options.hoverOnly) return { hovered: true };

    // คลิกเมาส์
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1
    });
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      buttons: 0,
      clickCount: 1
    });
    return { clicked: true };
  } finally {
    if (options?.detachAfter) {
      await detachDebuggerTab(tabId);
    }
  }
}

async function insertTextWithDebugger(payload, sender) {
  const tabId = sender?.tab?.id;
  const text = String(payload?.text || "");
  if (!tabId) throw new Error("ไม่พบ tab สำหรับกรอก prompt");
  if (!text && payload?.clear !== true) return { inserted: false };

  // ดึงข้อมูล tab เพื่อเอา windowId มาขยาย/โฟกัสหน้าต่างก่อนกรอกข้อมูล
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.windowId) {
      await focusTabAndWindowIfNeeded(tabId, tab.windowId);
    }
  } catch (err) {
    console.error("โฟกัสหน้าต่างล้มเหลว:", err);
  }

  const platform = await chrome.runtime.getPlatformInfo();
  const isMac = platform.os === "mac";
  const selectAllModifier = isMac ? 4 : 2; // Meta (4) for Mac Cmd+A, Control (2) for Windows/Linux Ctrl+A

  const target = { tabId };
  const delay = (min, max) => new Promise(r => setTimeout(r, min + Math.random() * (max - min)));

  try {
    await ensureDebuggerAttached(tabId);

    if (payload?.clear !== false) {
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
        type: "keyDown", key: "a", code: "KeyA",
        windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: selectAllModifier
      });
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
        type: "keyUp", key: "a", code: "KeyA",
        windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: selectAllModifier
      });
      await delay(80, 180);
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
        type: "keyDown", key: "Backspace", code: "Backspace",
        windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8
      });
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
        type: "keyUp", key: "Backspace", code: "Backspace",
        windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8
      });
      await delay(150, 300);
    }

    // ส่งข้อความทั้งหมดทีเดียวเพื่อเลียนแบบการ Paste (ลดความเสี่ยงโดนตรวจจับความเร็วแป้นพิมพ์)
    if (text) {
      await chrome.debugger.sendCommand(target, "Input.insertText", { text: text });
    }
    return { inserted: true, method: "Input.insertText" };
  } finally {
    // ห้าม detach ทันทีเพื่อให้ระบบทำงานเบื้องหลังได้โดยไม่โดน Chrome พักการทำงาน (Throttling)
    // จะทำการ detach เมื่อขั้นตอนทั้งหมดเสร็จสิ้น
  }
}

async function pressEnterWithDebugger(sender) {
  const tabId = sender?.tab?.id;
  if (!tabId) throw new Error("ไม่พบ tab สำหรับกด Enter");
  const target = { tabId };
  try {
    await ensureDebuggerAttached(tabId);
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
      type: "keyDown",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      code: "Enter",
      key: "Enter",
      unmodifiedText: "\r",
      text: "\r"
    });
    await new Promise(r => setTimeout(r, 80));
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
      type: "keyUp",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      code: "Enter",
      key: "Enter"
    });
    return { ok: true, pressed: true };
  } catch (error) {
    console.error("pressEnterWithDebugger error:", error);
    return { ok: false, error: error?.message || String(error) };
  }
}


async function openCreatorTab() {
  const url = chrome.runtime.getURL("sidepanel.html?mode=tab");
  const existingTabs = await chrome.tabs.query({ url: chrome.runtime.getURL("sidepanel.html*") });
  if (existingTabs[0]?.id) {
    await chrome.tabs.update(existingTabs[0].id, { active: true });
    return { tabId: existingTabs[0].id };
  }
  const tab = await chrome.tabs.create({ url, active: true });
  return { tabId: tab.id };
}

function extractFlowUserInfo(url = "") {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.includes("flow.google.com")) return null;
    const uMatch = parsed.pathname.match(/^(\/u\/\d+)/);
    const authUser = parsed.searchParams.get("authuser");
    if (uMatch || authUser) {
      return {
        pathPrefix: uMatch ? uMatch[1] : "",
        authUser: authUser || ""
      };
    }
  } catch {}
  return null;
}

function buildFlowHomeUrl(userInfo) {
  const base = "https://flow.google.com";
  const path = userInfo?.pathPrefix ? `${userInfo.pathPrefix}/` : "/";
  const url = new URL(path, base);
  if (userInfo?.authUser) {
    url.searchParams.set("authuser", userInfo.authUser);
  }
  return url.toString();
}

async function resolveFlowHomeUrl(currentUrl = "") {
  if (currentUrl && currentUrl.includes("flow.google.com")) {
    const userInfo = extractFlowUserInfo(currentUrl);
    if (userInfo) {
      try {
        await chrome.storage.local.set({ flowUserInfo: userInfo });
      } catch {}
      return buildFlowHomeUrl(userInfo);
    }
    // Flow URL without /u/X or authuser = User 0 (default Google user)
    try {
      await chrome.storage.local.set({ flowUserInfo: { pathPrefix: "", authUser: "" } });
    } catch {}
    return "https://flow.google.com/";
  }

  try {
    const stored = await chrome.storage.local.get("flowUserInfo");
    if (stored?.flowUserInfo?.pathPrefix || stored?.flowUserInfo?.authUser) {
      return buildFlowHomeUrl(stored.flowUserInfo);
    }
  } catch {}

  return "https://flow.google.com/";
}

async function openMetaAI(payload = {}) {
  if (!payload.jobId) throw new Error("Missing Meta AI job ID");
  const version = flowStopVersion;
  const sources = [...new Set([payload.imageUrl, ...(payload.options?.imageUrls || []), payload.options?.modelRefImage].filter(Boolean))];
  const references = await Promise.all(sources.map(async (url) => {
    if (url.startsWith("data:image/")) return url;
    const {base64, mime} = await fetchImageData({url});
    return `data:${mime};base64,${base64}`;
  }));
  assertRunNotStopped(version, flowStopVersion);
  const existingTabs = await chrome.tabs.query({ url: "https://www.meta.ai/*" });
  let tab = existingTabs.find(candidate => candidate.active) || existingTabs[0];
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
  } else {
    tab = await chrome.tabs.create({ url: "https://www.meta.ai/", active: true });
  }
  assertRunNotStopped(version, flowStopVersion);
  await chrome.storage.local.set({activeMetaTabId:tab.id});
  try {
    const response = await startMetaJob(tab.id, {...payload, references}, version);
    if (!response?.accepted) throw new Error(response?.error || "Meta AI automation did not accept the job");
  } catch (error) {
    await chrome.storage.local.remove("activeMetaTabId");
    throw error;
  }
  if (version !== flowStopVersion) {
    await chrome.storage.local.remove("activeMetaTabId");
    await chrome.tabs.sendMessage(tab.id,{type:"META_STOP"}).catch(()=>{});
    throw createBackgroundStopError();
  }
  return {started:true,tabId:tab.id,jobId:payload.jobId};
}

async function fetchMetaJoinedVideo({ url, duration } = {}, sender) {
  const { activeMetaTabId } = await chrome.storage.local.get("activeMetaTabId");
  if (!sender?.url?.startsWith("https://www.meta.ai/") || sender.tab?.id !== activeMetaTabId) {
    throw new Error("No active Meta AI video job");
  }
  if (![20, 30, 40].includes(duration)) throw new Error("Unsupported Meta AI video duration");
  const source = new URL(url);
  const allowedHost = ["cdn.fbsbx.com", "www.meta.ai"].includes(source.hostname) || source.hostname.endsWith(".fbcdn.net");
  if (source.protocol !== "https:" || !allowedHost) {
    throw new Error("Unsupported Meta AI video download host");
  }
  const response = await fetch(source, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Meta AI media download failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const video = readMp4VideoMetadata(bytes);
  if (!Number.isFinite(video.duration) || Math.abs(video.duration - duration) > .3 || Math.abs(video.width / video.height - 9/16) > .03 || !video.height) {
    throw new Error(`Meta AI returned ${video.width}x${video.height}, ${video.duration.toFixed(2)}s; required vertical 9:16, ${duration}s`);
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { videoUrl: `data:video/mp4;base64,${btoa(binary)}` };
}

async function startMetaJob(tabId, payload, version) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    assertRunNotStopped(version, flowStopVersion);
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete" && !tab.pendingUrl && tab.url?.startsWith("https://www.meta.ai/")) {
      const [injection] = await chrome.scripting.executeScript({
        target: {tabId},
        files: ["content/meta-automation.js"]
      }).catch(() => []);
      if (injection?.documentId) {
        const target = {documentId: injection.documentId};
        const ready = await chrome.tabs.sendMessage(tabId, {type: "META_READY"}, target).catch(() => null);
        if (ready?.ready) {
          assertRunNotStopped(version, flowStopVersion);
          try {
            return await chrome.tabs.sendMessage(tabId, {type: "META_RUN", payload}, target);
          } catch (error) {
            // A document can disappear between the readiness check and dispatch.
            if (!/Receiving end does not exist|No document with id/i.test(error.message)) throw error;
          }
        }
      }
    }
    await delay(350);
  }
  throw new Error("Meta AI: timed out waiting for the page and composer to be ready");
}

async function openGoogleFlow(payload) {
  const runVersion = flowStopVersion;
  const flowSettings = await getFlowSettings();
  const reuseProject = flowSettings.reuseProject === true;
  const reuseTab = flowSettings.reuseTab !== false;
  const existingTabs = reuseTab ? await queryFlowTabs() : [];
  let tab;
  let needNavigate = true;
  let needReload = false;
  const { settings = {} } = await chrome.storage.sync.get("settings");

  if (existingTabs.length > 0) {
    tab = existingTabs[0];
    const targetHomeUrl = await resolveFlowHomeUrl(tab.url || "");
    await chrome.tabs.update(tab.id, { active: true });
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch { }
    
    if (reuseProject && isFlowProjectUrl(tab.url || "")) {
      needNavigate = false;
      needReload = true;
    } else if (tab.url === targetHomeUrl) {
      needNavigate = false;
      needReload = false;
    } else {
      needNavigate = true;
      needReload = false;
    }

    if (needNavigate) {
      await chrome.tabs.update(tab.id, { url: targetHomeUrl });
      await waitForTabComplete(tab.id);
    } else if (needReload) {
      await chrome.tabs.reload(tab.id);
      await waitForTabComplete(tab.id);
    } else {
      const currentTab = await chrome.tabs.get(tab.id);
      if (currentTab.status !== "complete") {
        await waitForTabComplete(tab.id);
      }
    }
  } else {
    const targetHomeUrl = await resolveFlowHomeUrl("");
    tab = await chrome.tabs.create({ url: targetHomeUrl, active: true });
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch { }
    needNavigate = false;
    needReload = false;
    const currentTab = await chrome.tabs.get(tab.id);
    if (currentTab.status !== "complete") {
      await waitForTabComplete(tab.id);
    }
  }

  tab = await chrome.tabs.get(tab.id);
  if (tab.url?.includes("accounts.google.com")) {
    return {
      ok: false,
      code: "FLOW_LOGIN_REQUIRED",
      error: "Google Flow ต้อง login Google ก่อน แล้วระบบจะทำงานต่ออัตโนมัติ"
    };
  }

  // รอ content script พร้อม หรือ inject เองถ้า tab เปิดอยู่ก่อน reload extension
  await ensureFlowContentScript(tab.id);
  // Every product job owns a separate Flow project, unless the reuseProject setting is enabled.
  const flowSettingsForProject = await getFlowSettings();
  const reuseProjectFlag = flowSettingsForProject.reuseProject === true;
  await prepareFlowProject(tab.id, { forceNew: !reuseProjectFlag });
  await ensureFlowContentScript(tab.id);
  assertRunNotStopped(runVersion, flowStopVersion);

  await chrome.storage.local.set({ activeFlowTabId: tab.id });
  try {
    const jobId = String(payload.jobId || "");
    if (!jobId) throw new Error("ไม่พบ Flow job ID");

    // Start the long-running work in the content script and acknowledge it
    // immediately. Keeping this message channel open across generation causes
    // Chrome to close it after several minutes.
    let started;
    try {
      started = await chrome.tabs.sendMessage(tab.id, {
        type: "FLOW_RUN_PIPELINE",
        jobId,
        payload: {
          phase: payload.phase,
          prompt: payload.prompt,
          imageUrl: payload.imageUrl || "",
          options: payload.options || {}
        }
      });
    } catch (err) {
      throw new Error("ส่งคำสั่งไปยัง Flow ไม่สำเร็จ: " + err.message);
    }

    if (!started?.accepted) {
      throw new Error(started?.error || "Google Flow ไม่รับคำสั่งเริ่มงาน");
    }
    if (runVersion !== flowStopVersion) {
      await chrome.tabs.sendMessage(tab.id, { type: "FLOW_STOP" }).catch(() => {});
      throw createBackgroundStopError();
    }

    return { tabId: tab.id, jobId, started: true };
  } catch (err) {
    await chrome.storage.local.remove("activeFlowTabId");
    throw err;
  }
}

async function handleFlowPipelineDone(payload = {}) {
  const stored = await chrome.storage.local.get("activeFlowTabId");
  if (stored.activeFlowTabId) {
    await detachDebuggerTab(stored.activeFlowTabId);
  }
  await chrome.storage.local.remove("activeFlowTabId");
  if (payload.result?.ok) {
    await notify("TikTok Video Creator", "Flow สำเร็จ!");
  } else {
    await notify("TikTok Video Creator", payload.result?.error || "Automation ล้มเหลว");
  }
  return { received: true };
}

async function prepareFlowProject(tabId, { forceNew = false } = {}) {
  let current = await chrome.tabs.get(tabId);
  if (forceNew && isFlowProjectUrl(current.url || "")) {
    const homeUrl = await resolveFlowHomeUrl(current.url || "");
    await chrome.tabs.update(tabId, { url: homeUrl });
    await waitForTabComplete(tabId);
    await ensureFlowContentScript(tabId);
    current = await chrome.tabs.get(tabId);
  }
  if (isFlowProjectUrl(current.url || "")) return;

  const response = await chrome.tabs.sendMessage(tabId, { type: "FLOW_PREPARE_PROJECT" });
  if (!response?.accepted) {
    throw new Error(response?.error || "สั่งเปิดโปรเจกต์ Google Flow ไม่สำเร็จ");
  }

  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.url?.includes("accounts.google.com")) {
      const error = new Error("Google Flow ต้อง login Google ก่อน แล้วระบบจะทำงานต่ออัตโนมัติ");
      error.code = "FLOW_LOGIN_REQUIRED";
      throw error;
    }
    if (isFlowProjectUrl(tab.url || "") && tab.status === "complete") return;
    await delay(500);
  }

  throw new Error("รอหน้า project ของ Google Flow หมดเวลา");
}

function isFlowProjectUrl(url = "") {
  return /^https:\/\/flow\.google\.com\/(?:u\/\d+\/)?project(?:\/|$|\?)/i.test(url);
}

async function getFlowSettings() {
  const { settings = {} } = await chrome.storage.sync.get("settings");
  const media = settings.mediaSettings || {};
  return {
    videoModel: settings.flow?.videoModel || "veo-3.1-lite-low-priority",
    imageModel: settings.flow?.imageModel || "nano-banana-pro",
    autoPortrait: settings.flow?.autoPortrait !== false,
    uploadWaitSec: settings.flow?.uploadWaitSec ?? 8,
    reuseProject: settings.flow?.reuseProject === true,
    reuseTab: settings.flow?.reuseTab !== false,
    imageCount: media.imageCount || 1,
    videoCount: media.videoCount || 1,
    videoDuration: media.videoDuration || 8,
    aspectRatio: media.aspectRatio || "9:16",
    autoDownload: media.autoDownload !== false,
    showProgress: media.showProgress !== false
  };
}

async function stopFlowPipeline() {
  flowStopVersion += 1;
  await chrome.storage.local.set({ flowStopRequested: true });
  await chrome.storage.local.remove(["activeFlowTabId", "activeMetaTabId"]);
  const metaTabs = await chrome.tabs.query({ url: "https://www.meta.ai/*" });
  await Promise.allSettled(metaTabs.map(async (tab) => {
    await chrome.tabs.sendMessage(tab.id, { type: "META_STOP" });
    await detachDebuggerTab(tab.id);
  }));
  const tabs = await queryFlowTabs();
  await Promise.allSettled(tabs.map(async (tab) => {
    await chrome.tabs.sendMessage(tab.id, { type: "FLOW_STOP" });
    await detachDebuggerTab(tab.id);
  }));
  return { ok: true, stoppedTabs: tabs.length };
}

async function stopTikTokStudioPipeline() {
  tiktokStopVersion += 1;
  await chrome.storage.local.set({ tiktokStopRequested: true });
  const stored = await chrome.storage.local.get("activeTikTokTabId");
  if (stored.activeTikTokTabId) {
    await detachDebuggerTab(stored.activeTikTokTabId);
  }
  await chrome.storage.local.remove("activeTikTokTabId");
  const tabs = [
    ...(await chrome.tabs.query({ url: "https://www.tiktok.com/tiktokstudio/*" })),
    ...(await chrome.tabs.query({ url: "https://www.tiktok.com/tiktok-studio/*" })),
  ];
  await Promise.allSettled(
    tabs.map((tab) => chrome.tabs.sendMessage(tab.id, { type: "TIKTOK_STOP" }))
  );
  return { ok: true, stoppedTabs: tabs.length };
}

async function stopFacebookReelsPipeline() {
  facebookStopVersion += 1;
  await chrome.storage.local.set({ facebookStopRequested: true });
  const stored = await chrome.storage.local.get("activeFacebookTabId");
  if (stored.activeFacebookTabId) {
    await detachDebuggerTab(stored.activeFacebookTabId);
  }
  await chrome.storage.local.remove("activeFacebookTabId");
  const tabs = await chrome.tabs.query({ url: "https://www.facebook.com/*" });
  await Promise.allSettled(
    tabs.map((tab) => chrome.tabs.sendMessage(tab.id, { type: "FACEBOOK_STOP" }))
  );
  return { ok: true, stoppedTabs: tabs.length };
}

async function queryFlowTabs() {
  const allFlowTabs = [
    ...(await chrome.tabs.query({ url: "https://flow.google.com/*" }))
  ].filter((candidate, index, list) => candidate.id && list.findIndex((item) => item.id === candidate.id) === index);

  if (allFlowTabs.length <= 1) return allFlowTabs;

  let currentWindowId = null;
  try {
    const currentWin = await chrome.windows.getCurrent();
    currentWindowId = currentWin?.id;
  } catch {}

  return allFlowTabs.sort((a, b) => {
    const aActiveCurrent = (a.active && a.windowId === currentWindowId) ? 1 : 0;
    const bActiveCurrent = (b.active && b.windowId === currentWindowId) ? 1 : 0;
    if (aActiveCurrent !== bActiveCurrent) return bActiveCurrent - aActiveCurrent;

    const aLastActive = (lastActiveFlowTabId && a.id === lastActiveFlowTabId) ? 1 : 0;
    const bLastActive = (lastActiveFlowTabId && b.id === lastActiveFlowTabId) ? 1 : 0;
    if (aLastActive !== bLastActive) return bLastActive - aLastActive;

    const aActive = a.active ? 1 : 0;
    const bActive = b.active ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;

    const aInWin = (a.windowId === currentWindowId) ? 1 : 0;
    const bInWin = (b.windowId === currentWindowId) ? 1 : 0;
    if (aInWin !== bInWin) return bInWin - aInWin;

    return b.id - a.id;
  });
}

/**
 * รอให้ content script โหลดเสร็จโดย poll ด้วย ping message
 */
function waitForContentScript(tabId, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const interval = setInterval(async () => {
      try {
        const response = await chrome.tabs.sendMessage(tabId, { type: "FLOW_PING" });
        clearInterval(interval);
        resolve(Boolean(response?.pong));
      } catch {
        if (Date.now() - start > timeoutMs) {
          clearInterval(interval);
          resolve(false);
        }
      }
    }, 500);
  });
}

async function ensureFlowContentScript(tabId) {
  if (await waitForContentScript(tabId, 2500)) return;

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/flow-automation.js"]
    });
  } catch (error) {
    console.warn("inject content script ไปยัง Google Flow ไม่สำเร็จ:", error);
  }

  let ready = await waitForContentScript(tabId, 5000);
  if (!ready) {
    // ถ้ายังไม่พร้อม ให้รีเฟรชแท็บ Google Flow 1 ครั้งและลองใหม่เพื่อล้างสถานะ extension context ที่ค้าง
    try {
      await chrome.tabs.reload(tabId);
      await new Promise((r) => setTimeout(r, 3000));
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content/flow-automation.js"]
      }).catch(() => {});
      ready = await waitForContentScript(tabId, 8000);
    } catch (e) {
      console.warn("Reload tab for Google Flow failed:", e);
    }
  }

  if (!ready) {
    throw new Error("content script ของ Google Flow ยังไม่พร้อมหลัง inject (กรุณากดรีเฟรชหน้า Google Flow 1 ครั้ง)");
  }
}

// แท็บที่ใช้เปิดหน้าสินค้าจริงทีละลิงก์เพื่อดึง gallery (reuse ตัวเดียว)
let shopeeScrapeTabId = null;

async function closeShopeeScrapeTab() {
  if (shopeeScrapeTabId != null) {
    try { await chrome.tabs.remove(shopeeScrapeTabId); } catch { }
    shopeeScrapeTabId = null;
  }
  return { closed: true };
}

// เปิดลิงก์สินค้าจริง 1 ลิงก์ แล้วดึงรูปทั้งหมด (gallery)
// ถ้า Shopee เด้งหน้า anti-bot/verify → คืน blocked:true (ไม่ข้าม)
async function readShopeeProductPage({ productUrl, retryTabId } = {}, includeProduct = false) {
  const log = (msg, lvl = "info") => {
    chrome.runtime.sendMessage({ type: "PIPELINE_LOG", payload: { level: lvl, message: `[ดึงรูป] ${msg}` } }).catch(() => {});
  };

  const inputUrl = parseShopeeUrl(productUrl);
  const inputProductId = shopeeProductId(inputUrl);
  const isOffer = inputUrl?.origin === "https://affiliate.shopee.co.th"
    && /^\/offer\/product_offer\/\d+\/?$/.test(inputUrl.pathname);
  const isShort = SHOPEE_SHORT_HOSTS.has(inputUrl?.hostname) && inputUrl.pathname.length > 1;
  if (includeProduct) {
    if (!inputProductId && !isOffer && !isShort) {
      throw new Error("ใส่ลิงก์หน้าสินค้าหรือลิงก์สั้นของ Shopee Thailand");
    }
  } else if (!inputUrl || !/^(?:[\w-]+\.)?shopee\.co\.th$/.test(inputUrl.hostname)) {
    return { images: [], error: "ลิงก์สินค้าไม่ถูกต้อง" };
  }

  // ปิดแท็บสินค้าเดิมก่อนเสมอ (ถ้ามีเปิดอยู่) - ทำแบบไม่บล็อก (ไม่มี await) ป้องกันเบราว์เซอร์ค้าง
  if (!includeProduct && shopeeScrapeTabId != null) {
    const oldTabId = shopeeScrapeTabId;
    shopeeScrapeTabId = null;
    chrome.tabs.remove(oldTabId).catch(() => {});
    log(`ปิดแท็บเก่า ID: ${oldTabId}`);
  }

  // สร้างแท็บใหม่สำหรับสินค้ารายการนี้เสมอ
  log(`กำลังสร้างแท็บใหม่...`);
  let tab;
  const isRetry = includeProduct && Number.isInteger(retryTabId) && retryTabId > 0;
  try {
    if (isRetry) {
      tab = await chrome.tabs.get(retryTabId);
    } else {
      const { settings = {} } = await chrome.storage.sync.get("settings");
      tab = await chrome.tabs.create({ url: inputUrl.href, active: settings.focusTabs === true });
      if (!includeProduct) shopeeScrapeTabId = tab.id;
    }
    log(`สร้างแท็บสำเร็จ ID: ${tab.id}`);
  } catch (e) {
    log(`สร้างแท็บล้มเหลว: ${e.message}`, "error");
    if (isRetry) throw new Error("แท็บ Shopee ถูกปิดแล้ว กดดึงสินค้าจากลิงก์เพื่อเปิดใหม่");
    const error = "ไม่สามารถสร้างแท็บได้: " + e.message;
    if (includeProduct) throw new Error(error);
    return { images: [], error };
  }

  try {
    if (tab.windowId && !isRetry) {
      focusTabAndWindowIfNeeded(tab.id, tab.windowId).catch(() => {});
    }
  } catch (e) {
    console.error("Focus window error:", e);
  }

  const startTime = Date.now();
  let pageArrivedAt = 0;
  let firstImageSeenAt = 0;
  let lastGrowthAt = 0;
  let scrolledForLazy = false;
  let images = [];
  let product;
  let blocked = false;
  let resolvedConsumerUrl = productUrl;
  let lastResolvedProductId = inputProductId || "";
  let lastResolvedCanonicalUrl = extractShopeeIds(inputUrl).canonicalUrl || "";
  let isAffiliate = isOffer;

  log(`เริ่มวนลูปตรวจสอบรูปภาพ (สูงสุด 15 วินาที)...`);
  // วนลูปโพลหาสินค้าและรูปภาพจนกว่าจะพบครบ หรือหมดเวลารอ (Timeout 15 วินาที)
  while (Date.now() - startTime < 15000) {
    await delay(500);
    let currentTab;
    try {
      currentTab = await chrome.tabs.get(tab.id);
    } catch {
      log(`แท็บสินค้าถูกปิดก่อนดึงรูปเสร็จ`, "warn");
      break;
    }
    try {
      const currentUrl = parseShopeeUrl(currentTab.url);
      if (SHOPEE_PRODUCT_HOSTS.has(currentUrl?.hostname)
          && /^\/(?:verify\/|anti_bot|captcha|buyer\/login)/i.test(currentUrl.pathname)) {
        // กรณีเด้งไปหน้า login/verify ที่มีพารามิเตอร์ next= แนบลิงก์สินค้าจริงอยู่ ให้เก็บ productId/canonicalUrl ไว้ด้วย
        const nextParam = currentUrl.searchParams.get("next") || currentUrl.searchParams.get("redirect") || "";
        const nextIds = extractShopeeIds(parseShopeeUrl(nextParam));
        if (nextIds.productId) {
          lastResolvedProductId = nextIds.productId;
          lastResolvedCanonicalUrl = nextIds.canonicalUrl || lastResolvedCanonicalUrl;
          resolvedConsumerUrl = lastResolvedCanonicalUrl || resolvedConsumerUrl;
        }
        blocked = true;
        break;
      }
      
      // กรณีลิงก์ Affiliate: ค้นหาลิงก์ปลายทางเพื่อนำทางไปต่อ
      if (isAffiliate && !isRetry && currentUrl?.origin === "https://affiliate.shopee.co.th"
          && currentUrl.pathname.startsWith("/offer/product_offer/")) {
        log(`ตรวจพบลิงก์ Affiliate กำลังแกะลิงก์ตรง...`);
        let extractedUrlResult;
        try {
          [{ result: extractedUrlResult }] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            injectImmediately: true,
            func: () => {
              const pattern = /https:\/\/(?:(?:www|m)\.)?shopee\.co\.th\/(?:product\/\d+\/\d+|[^?#"'<>\s]+-i\.\d+\.\d+)/i;
              const anchors = Array.from(document.querySelectorAll("a"));
              const link = anchors.find((a) => pattern.test(a.href || ""));
              if (link) return link.href;
              const htmlMatch = (document.documentElement?.innerHTML || "").match(pattern);
              if (htmlMatch) return htmlMatch[0];
              return null;
            }
          });
        } catch (err) {
          log(`แกะลิงก์ตรงล้มเหลว: ${err.message}`, "warn");
        }

        if (shopeeProductId(parseShopeeUrl(extractedUrlResult))) {
          resolvedConsumerUrl = extractedUrlResult;
          isAffiliate = false;
          pageArrivedAt = 0;
          await chrome.tabs.update(tab.id, { url: extractedUrlResult });
        }
        continue;
      }

      const productId = shopeeProductId(currentUrl);
      if (!productId || (includeProduct && inputProductId && inputProductId !== productId)) continue;
      if (productId) {
        const currentIds = extractShopeeIds(currentUrl);
        lastResolvedProductId = productId;
        if (currentIds.canonicalUrl) {
          lastResolvedCanonicalUrl = currentIds.canonicalUrl;
          resolvedConsumerUrl = currentIds.canonicalUrl;
        }
      }
      if (!pageArrivedAt) pageArrivedAt = Date.now();

      // ดึงข้อมูลรูปภาพจากแกลเลอรี (กระตุ้น lazy thumbnail ในแกลเลอรีเบาๆ 1 ครั้งถ้ายังมี <= 1 รูป)
      const shouldNudgeScroll = !scrolledForLazy && images.length <= 1 && (Date.now() - pageArrivedAt >= 1500);
      if (shouldNudgeScroll) scrolledForLazy = true;

      let scrapeRes;
      try {
        [{ result: scrapeRes }] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          injectImmediately: true,
          func: scrapeShopeeGallery,
          args: [includeProduct, shouldNudgeScroll]
        });
      } catch (err) {
        continue; // หน้าเว็บอาจยังไม่พร้อม ค่อยลองรอบถัดไป
      }

      if (scrapeRes) {
        if (scrapeRes.blocked) {
          log(`⚠️ ตรวจพบหน้า Captcha/Verify ของ Shopee!`, "warn");
          blocked = true;
          break; // ติดหน้า Captcha ให้เบรกออกทันที
        }
        if (scrapeRes.images?.length && (!includeProduct || scrapeRes.product?.name)) {
          const now = Date.now();
          if (!firstImageSeenAt) firstImageSeenAt = now;
          if (scrapeRes.images.length > images.length) {
            images = scrapeRes.images;
            lastGrowthAt = now;
          } else if (images.length === 0) {
            images = scrapeRes.images;
            lastGrowthAt = now;
          }
          if (includeProduct) {
            const resolvedIds = extractShopeeIds(currentUrl);
            resolvedConsumerUrl = resolvedIds.canonicalUrl || currentUrl.href;
            product = { ...scrapeRes.product, productId };
          }
          const readyMetadata = !includeProduct || product?.price != null;
          // หยุดเมื่อได้ครบ 9 รูป, หรือได้หลายรูปแล้วและนิ่ง >= 1.5s, หรือรอ >= 4.5s หลังเจอรูปแรกแล้วก็ยังมีรูปเดียวจริง
          const enoughAndStable = images.length >= 9
            || (images.length >= 2 && (now - lastGrowthAt >= 1500))
            || (images.length === 1 && (now - firstImageSeenAt >= 4500));
          if (readyMetadata && enoughAndStable) {
            log(`ดึงรูปแกลเลอรีสำเร็จ: ${images.length} รูป`);
            break;
          } else {
            log(`พบรูปภาพ ${images.length} รูป... กำลังรอโหลดรูปเพิ่มเติม...`);
          }
        }
      }
    } catch (e) {
      // เกิดข้อผิดพลาดของแท็บ ให้ลองใหม่รอบหน้า
    }
  }

  if (includeProduct) {
    if (blocked) {
      await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
      return {
        blocked: true,
        retryTabId: tab.id,
        resolvedProductId: lastResolvedProductId,
        resolvedCanonicalUrl: lastResolvedCanonicalUrl
      };
    }
    await chrome.tabs.remove(tab.id).catch(() => {});
    if (!product) {
      if (lastResolvedProductId || lastResolvedCanonicalUrl) {
        return {
          product: {
            productId: lastResolvedProductId,
            name: "",
            price: null,
            currency: "THB",
            displayImageUrl: images[0] || "",
            imageUrls: images,
            canonicalUrl: lastResolvedCanonicalUrl || resolvedConsumerUrl,
            productUrl: lastResolvedCanonicalUrl || resolvedConsumerUrl,
            offerUrl: isShort ? inputUrl.href : "",
            stockCount: null,
            source: "shopee"
          },
          partial: true
        };
      }
      throw new Error("ไม่พบข้อมูลสินค้า กรุณาตรวจสอบว่าลิงก์เปิดหน้าสินค้า Shopee ได้");
    }
    const finalCanonicalUrl = extractShopeeIds(parseShopeeUrl(resolvedConsumerUrl)).canonicalUrl || lastResolvedCanonicalUrl || resolvedConsumerUrl;
    return {
      product: {
        ...product,
        currency: "THB",
        displayImageUrl: images[0],
        imageUrls: images,
        canonicalUrl: finalCanonicalUrl,
        productUrl: finalCanonicalUrl,
        offerUrl: isShort ? inputUrl.href : "",
        stockCount: null,
        source: "shopee"
      }
    };
  }

  if (images.length === 0 && !blocked) {
    log(`หมดเวลาดึงรูปภาพของสินค้านี้ (ได้ 0 รูป)`);
  }

  return { images, blocked, consumerUrl: resolvedConsumerUrl };
}

// รันในหน้าสินค้า shopee.co.th — เก็บ URL รูปทั้งหมดจาก gallery
function scrapeShopeeGallery(includeProduct = false, nudgeScroll = false) {
  if (/verify\/traffic|anti_bot|\/captcha/i.test(location.href)) {
    return { images: [], blocked: true };
  }
  if (!/^(?:(?:www|m)\.)?shopee\.co\.th$/.test(location.hostname)) return null;

  if (nudgeScroll) {
    try { window.scrollTo(0, 120); } catch { }
  }

  const CDN_RE = /(?:susercontent\.com\/|cf\.shopee\.co\.th\/file\/)/i;
  const EXCLUDE_RE = /(?:^|\/)(?:icon|logo|label|rating|avatar|badge|banner|voucher|coin|spinner|loading|placeholder)[^/]*$/i;
  const norm = (raw) => {
    if (typeof raw !== "string") return "";
    let s = raw.trim();
    if (!s) return "";
    if (s.startsWith("//")) s = "https:" + s;
    let url = s.split("@")[0].split("?")[0].split("#")[0];
    // Strip thumbnail suffixes (_tn)
    url = url.replace(/_tn$/, "").replace(/_tn(?=\.[a-zA-Z0-9]+$)/, "");
    // Strip size suffixes (e.g. _w640, _w320, _s120, _w640_h640)
    url = url.replace(/_(?:w|h|s)\d+(?:_(?:w|h|s)\d+)?(?=\.[a-zA-Z0-9]+$)/, "");
    url = url.replace(/_(?:w|h|s)\d+(?:_(?:w|h|s)\d+)?$/, "");
    return url;
  };
  const dedupeKey = (url) => url.replace(/\.(?:webp|jpe?g|png)$/i, "").toLowerCase();
  const isAllowedCdnUrl = (value) => {
    if (typeof value !== "string" || !value || !URL.canParse(value, location.href)) return "";
    const parsed = new URL(value, location.href);
    if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password) return "";
    if (!/(?:^|\.)susercontent\.com$/i.test(parsed.hostname) && !/^cf\.shopee\.co\.th$/i.test(parsed.hostname)) return "";
    const cleaned = norm(parsed.href);
    if (!cleaned || cleaned.length <= 30 || EXCLUDE_RE.test(cleaned)) return "";
    return cleaned;
  };
  const parseSrcset = (srcset) => String(srcset || "")
    .split(",")
    .map((part) => part.trim().split(/\s+/)[0])
    .filter(Boolean);

  const byKey = new Map();
  const addImage = (raw) => {
    const cleaned = isAllowedCdnUrl(raw);
    if (!cleaned) return;
    const key = dedupeKey(cleaned);
    const existing = byKey.get(key);
    // Prefer non-.webp / higher-compatibility full file URL when both exist for the same image ID
    if (!existing || (/\.webp$/i.test(existing) && !/\.webp$/i.test(cleaned))) {
      byKey.set(key, cleaned);
    }
  };

  // 1) JSON-LD Product.image
  const structured = [...document.querySelectorAll('script[type="application/ld+json"]')]
    .flatMap((script) => {
      try {
        const data = JSON.parse(script.textContent);
        return Array.isArray(data) ? data : data?.["@graph"] || [data];
      } catch {
        return [];
      }
    })
    .find((entry) => [].concat(entry?.["@type"]).includes("Product"));

  [].concat(structured?.image || []).forEach((entry) => {
    addImage(entry?.contentUrl || entry?.url || entry);
  });

  // 2) Embedded JSON product images array (Shopee SSR/hydration scripts)
  const itemIdMatch = location.pathname.match(/^\/product\/\d+\/(\d+)\/?$/i)
    || location.pathname.match(/-i\.\d+\.(\d+)\/?$/i);
  const currentItemId = itemIdMatch?.[1] || "";
  const SHOPEE_HASH_RE = /^(?:[a-z]{2}-\d{6,10}-[a-z0-9-]+|[a-f0-9]{32})$/i;
  for (const script of document.querySelectorAll("script")) {
    const text = script.textContent || "";
    if (!text.includes('"images"')) continue;
    if (currentItemId && !text.includes(currentItemId) && text.length > 50000) continue;
    for (const match of text.matchAll(/"images"\s*:\s*\[([^\]]{10,2000})\]/g)) {
      const ids = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      for (const id of ids) {
        if (/^https?:\/\//i.test(id)) addImage(id);
        else if (SHOPEE_HASH_RE.test(id)) addImage(`https://down-th.img.susercontent.com/file/${id}`);
      }
    }
  }

  // 3) Product gallery DOM (top product section first so we avoid related products at bottom)
  const collectFromElements = (root, maxBottomY = Infinity) => {
    const withinRegion = (el) => {
      if (!Number.isFinite(maxBottomY)) return true;
      try {
        const rect = el.getBoundingClientRect();
        // Allow hidden/lazy gallery thumbnails (0x0) as well as above-the-fold gallery elements
        return (rect.width === 0 && rect.height === 0) || (rect.top >= -100 && rect.top <= maxBottomY);
      } catch {
        return true;
      }
    };
    root.querySelectorAll("picture source[srcset], img").forEach((el) => {
      if (!withinRegion(el)) return;
      if (el.tagName === "IMG" && el.complete && el.naturalWidth > 0 && (el.naturalWidth < 40 || el.naturalHeight < 40)) {
        return;
      }
      const candidates = [];
      if (el.tagName === "SOURCE") {
        candidates.push(...parseSrcset(el.getAttribute("srcset")));
      } else {
        candidates.push(
          el.currentSrc,
          el.src,
          el.getAttribute("data-src"),
          el.getAttribute("data-lazy-src"),
          ...parseSrcset(el.getAttribute("srcset"))
        );
      }
      for (const s of candidates) {
        if (s && CDN_RE.test(s)) addImage(s);
      }
    });
    // Inline style background-image + computed background-image on gallery thumbnails
    root.querySelectorAll('[style*="susercontent"], [style*="cf.shopee"], [class*="gallery" i] div, [class*="thumb" i] div, [class*="slider" i] div, [class*="carousel" i] div').forEach((el) => {
      if (!withinRegion(el)) return;
      const inlineStyle = el.getAttribute("style") || "";
      let bg = inlineStyle;
      if (!CDN_RE.test(bg)) {
        try { bg = getComputedStyle(el).backgroundImage || ""; } catch { bg = ""; }
      }
      if (!bg || !CDN_RE.test(bg)) return;
      for (const m of bg.matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
        if (CDN_RE.test(m[1])) addImage(m[1]);
      }
    });
  };

  // Scan top product gallery area first (avoid pulling unrelated "similar products" cards lower on the page)
  collectFromElements(document, 1100);
  if (byKey.size < 2) {
    collectFromElements(document, Infinity);
  }

  // 4) og:image fallback
  const meta = (property) => document.querySelector('meta[property="' + property + '"]')?.content;
  addImage(meta("og:image"));

  const gallery = [...byKey.values()].slice(0, 9);
  if (!includeProduct) return { images: gallery, blocked: false };

  const name = [structured?.name, document.querySelector("h1")?.textContent, meta("og:title")]
    .find((value) => typeof value === "string" && value.trim() && !/^Shopee Thailand\b/i.test(value.trim()))
    ?.trim().replace(/\s*\|\s*Shopee Thailand\s*$/i, "");
  const offer = Array.isArray(structured?.offers) ? structured.offers[0] : structured?.offers;
  const visiblePrice = document.querySelector('[data-testid="product-price"], [itemprop="price"]');
  const priceText = offer?.price ?? offer?.lowPrice ?? meta("product:price:amount")
    ?? visiblePrice?.getAttribute("content") ?? visiblePrice?.textContent ?? "";
  const amount = String(priceText).match(/\d[\d,]*(?:\.\d+)?/)?.[0];
  const price = amount ? Number(amount.replace(/,/g, "")) : null;
  return { images: gallery, product: { name, price: Number.isFinite(price) ? price : null } };
}

async function pullShopeeProducts({ keyword, count, mode, minCommission, minSales, sortBy } = {}) {
  if (!keyword) throw new Error("ไม่มีคำค้นหา");
  const want = Math.max(1, parseInt(count, 10) || 1);
  const collect = mode === "collect";
  const minComm = Math.max(0, Number(minCommission) || 0);
  const minS = Math.max(0, parseInt(minSales, 10) || 0);

  const { settings = {} } = await chrome.storage.sync.get("settings");
  const focusTabs = settings.focusTabs === true;

  const existing = await chrome.tabs.query({ url: "https://affiliate.shopee.co.th/*" });
  let tab = existing[0];
  if (tab) {
    if (focusTabs) {
      await chrome.tabs.update(tab.id, { active: true, url: SHOPEE_OFFER_URL });
      try { await chrome.windows.update(tab.windowId, { focused: true }); } catch { }
    } else {
      await chrome.tabs.update(tab.id, { url: SHOPEE_OFFER_URL });
    }
  } else {
    tab = await chrome.tabs.create({ url: SHOPEE_OFFER_URL, active: focusTabs });
  }
  await waitForTabComplete(tab.id);

  tab = await chrome.tabs.get(tab.id);
  if (/\/login|\/seller\/login|account.*login/i.test(tab.url || "")) {
    throw new Error("ยังไม่ได้ล็อกอิน Shopee Affiliate — ล็อกอินในแท็บที่เปิดแล้วลองใหม่");
  }

  await ensureShopeeContentScript(tab.id);

  // โหมด collect (ดึงเข้าแอป) แค่ติ๊ก+อ่าน DOM ไม่ต้อง trusted click
  if (collect) {
    const result = await chrome.tabs.sendMessage(tab.id, { type: "SHOPEE_RUN", keyword, count: want, mode: "collect", minCommission: minComm, minSales: minS, sortBy });
    if (!result?.ok) throw new Error(result?.error || "ดึงสินค้า Shopee ไม่สำเร็จ");
    return { ticked: result.ticked, capped: result.capped, products: result.products || [] };
  }

  // โหมด export: ปุ่ม "เอา ลิงก์" ไม่ยอม generate/download จาก synthetic click
  // ต้องเป็น trusted click ผ่าน chrome.debugger (เหมือนปุ่ม Generate ของ Flow)
  try {
    if (mode === "both") await startShopeeCsvCapture(tab.id, true);
    const result = await chrome.tabs.sendMessage(tab.id, { type: "SHOPEE_RUN", keyword, count: want, mode, minCommission: minComm, minSales: minS, sortBy });
    if (!result?.ok) throw new Error(result?.error || "ดึงสินค้า Shopee ไม่สำเร็จ");
    let csvText = "";
    if (mode === "both") {
      for (let attempt = 0; attempt < 12 && !csvText; attempt++) {
        csvText = (await popShopeeCsvCapture(tab.id)).csvText;
        if (!csvText) await sleep(300);
      }
    }
    return { ticked: result.ticked, capped: result.capped, products: applyShopeeOfferCsv(result.products || [], [csvText]) };
  } finally {
    if (mode === "both") await stopShopeeCsvCapture(tab.id).catch(() => {});
    await detachDebuggerTab(tab.id);
  }
}

function waitForTabNavigationComplete(tabId, triggerNavigation, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(), timeoutMs);
    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }
    function listener(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        finish();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
    Promise.resolve()
      .then(triggerNavigation)
      .catch((err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          reject(err);
        }
      });
  });
}

async function openShopeeAffiliateOfferTab({ reloadIfAlreadyThere = true, forceActive = false } = {}) {
  const { settings = {} } = await chrome.storage.sync.get("settings");
  const focusTabs = forceActive || settings.focusTabs === true;

  const existing = await chrome.tabs.query({ url: "https://affiliate.shopee.co.th/*" });
  let tab = existing[0];
  if (tab) {
    const alreadyOnOffer = String(tab.url || "").split(/[?#]/)[0].replace(/\/$/, "") === SHOPEE_OFFER_URL;
    const needsNav = reloadIfAlreadyThere || !alreadyOnOffer;
    const updateOpts = {};
    if (focusTabs) updateOpts.active = true;
    if (needsNav) updateOpts.url = SHOPEE_OFFER_URL;
    if (needsNav) {
      await waitForTabNavigationComplete(tab.id, () => chrome.tabs.update(tab.id, updateOpts));
    } else if (Object.keys(updateOpts).length) {
      await chrome.tabs.update(tab.id, updateOpts);
    }
    if (focusTabs) {
      try { await chrome.windows.update(tab.windowId, { focused: true }); } catch { }
    }
  } else {
    tab = await chrome.tabs.create({ url: SHOPEE_OFFER_URL, active: focusTabs });
    await waitForTabComplete(tab.id);
  }

  tab = await chrome.tabs.get(tab.id);
  if (/\/login|\/seller\/login|account.*login/i.test(tab.url || "")) {
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    throw new Error("ยังไม่ได้ล็อกอิน Shopee Affiliate — ล็อกอินในแท็บที่เปิดแล้วลองใหม่");
  }
  return tab;
}

async function checkShopeeAffiliateLogin() {
  const tab = await openShopeeAffiliateOfferTab({ reloadIfAlreadyThere: false, forceActive: false });
  return { tabId: tab.id };
}

function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function formatCsvTimestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

async function exportShopeeLinks({ jobId, items } = {}) {
  const list = Array.isArray(items) ? items.filter(Boolean).slice(0, 100) : [];
  if (!list.length) throw new Error("ไม่มีลิงก์สินค้า Shopee");
  const resolvedJobId = String(jobId || crypto.randomUUID());

  const tab = await openShopeeAffiliateOfferTab({ reloadIfAlreadyThere: false, forceActive: true });
  await ensureShopeeContentScript(tab.id, { requireLinksSupport: true });

  let ack = await chrome.tabs.sendMessage(tab.id, { type: "SHOPEE_RUN_LINKS", jobId: resolvedJobId, items: list }).catch(() => null);
  if (!ack?.accepted) {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/shopee-affiliate.js"] });
    await delay(400);
    ack = await chrome.tabs.sendMessage(tab.id, { type: "SHOPEE_RUN_LINKS", jobId: resolvedJobId, items: list }).catch(() => null);
  }
  if (!ack?.accepted) {
    throw new Error("ไม่สามารถเริ่มงานค้นหาในแท็บ Shopee Affiliate ได้ — ลองรีเฟรชหน้า affiliate.shopee.co.th แล้วลองใหม่");
  }

  return { started: true, jobId: resolvedJobId, tabId: tab.id };
}

async function finishShopeeLinkJob({ jobId, result } = {}, sender) {
  const tabId = sender?.tab?.id;
  const key = jobId ? `shopeeLinkJob:${jobId}` : "";
  try {
    if (!result?.ok) {
      const payload = { ok: false, error: result?.error || "ส่งออก CSV จาก Shopee Affiliate ไม่สำเร็จ" };
      if (key) await chrome.storage.local.set({ [key]: { done: true, result: payload, updatedAt: Date.now() } });
      return { finished: true };
    }

    let csvFilename = "";
    let csvDownloaded = result.csvMode === "native" || result.csvMode === "native_multiple";

    if (result.csvMode === "merged" && Array.isArray(result.capturedCsvs) && result.capturedCsvs.length > 0) {
      const mergedCsv = mergeShopeeCsvTexts(result.capturedCsvs);
      if (mergedCsv) {
        csvFilename = `shopee_affiliate_links_${formatCsvTimestamp()}.csv`;
        const dataUrl = `data:text/csv;charset=utf-8;base64,${utf8ToBase64(mergedCsv)}`;
        const dl = await startAndWaitChromeDownload({
          url: dataUrl,
          filename: csvFilename,
          conflictAction: "uniquify"
        });
        if (dl.downloadError) {
          throw new Error("ดาวน์โหลดไฟล์ CSV รวมไม่สำเร็จ: " + dl.downloadError);
        }
        csvDownloaded = true;
      }
    }

    const finalResult = {
      ok: true,
      ticked: result.ticked || 0,
      products: applyShopeeOfferCsv(result.products || [], result.capturedCsvs),
      notFound: result.notFound || [],
      csvMode: result.csvMode || "none",
      csvDownloaded,
      csvFilename
    };
    if (key) await chrome.storage.local.set({ [key]: { done: true, result: finalResult, updatedAt: Date.now() } });
    return { finished: true };
  } catch (error) {
    const errResult = { ok: false, error: error?.message || "ส่งออก CSV จาก Shopee Affiliate ไม่สำเร็จ" };
    if (key) await chrome.storage.local.set({ [key]: { done: true, result: errResult, updatedAt: Date.now() } });
    return { finished: true };
  } finally {
    if (tabId) {
      await stopShopeeCsvCapture(tabId).catch(() => {});
      await detachDebuggerTab(tabId).catch(() => {});
    }
  }
}

async function startShopeeCsvCapture(tabId, keepDownload = false) {
  if (!tabId) return { started: false };
  await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [keepDownload],
    func: (passThrough) => {
      if (window.__shopeeCsvCapture?.active) {
        window.__shopeeCsvCapture.queue.length = 0;
        return;
      }
      const state = {
        active: true,
        origCreateObjectURL: URL.createObjectURL,
        origAnchorClick: HTMLAnchorElement.prototype.click,
        blobs: new Map(),
        queue: [],
        clickListener: null
      };

      const tryCaptureAnchor = (anchor) => {
        if (!anchor || !state.active) return false;
        const href = anchor.getAttribute?.("href") || anchor.href || "";
        const downloadAttr = String(anchor.getAttribute?.("download") || anchor.download || "");
        const hasDownload = anchor.hasAttribute?.("download") || Boolean(downloadAttr);

        if (href && state.blobs.has(href)) {
          const entry = state.blobs.get(href);
          const isCsvLike = downloadAttr.toLowerCase().endsWith(".csv")
            || /csv|text\/plain|octet-stream/i.test(entry.blob?.type || "")
            || hasDownload;
          if (isCsvLike) {
            entry.textPromise.then((txt) => {
              if (txt && txt.includes(",")) state.queue.push(txt);
            }).catch(() => {});
            return true;
          }
        }

        if (/^data:text\/csv/i.test(href)) {
          try {
            const commaIdx = href.indexOf(",");
            if (commaIdx !== -1) {
              const meta = href.slice(0, commaIdx);
              const payload = href.slice(commaIdx + 1);
              let decoded = "";
              if (/;base64/i.test(meta)) {
                const bin = atob(payload);
                const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
                decoded = new TextDecoder("utf-8").decode(bytes);
              } else {
                decoded = decodeURIComponent(payload);
              }
              if (decoded && decoded.includes(",")) {
                state.queue.push(decoded);
                return true;
              }
            }
          } catch { }
        }
        return false;
      };

      URL.createObjectURL = function (obj) {
        const url = state.origCreateObjectURL.call(URL, obj);
        if (obj instanceof Blob) {
          state.blobs.set(url, {
            blob: obj,
            textPromise: obj.text().catch(() => "")
          });
        }
        return url;
      };

      HTMLAnchorElement.prototype.click = function () {
        if (!passThrough && tryCaptureAnchor(this)) return;
        return state.origAnchorClick.call(this);
      };

      state.clickListener = (event) => {
        const anchor = event.target?.closest?.("a[download]");
        if (anchor && tryCaptureAnchor(anchor) && !passThrough) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      };
      document.addEventListener("click", state.clickListener, true);
      window.__shopeeCsvCapture = state;
    }
  });
  return { started: true };
}

async function popShopeeCsvCapture(tabId) {
  if (!tabId) return { csvText: "" };
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        const q = window.__shopeeCsvCapture?.queue;
        return Array.isArray(q) && q.length > 0 ? q.shift() : "";
      }
    });
    return { csvText: result || "" };
  } catch {
    return { csvText: "" };
  }
}

async function stopShopeeCsvCapture(tabId) {
  if (!tabId) return { stopped: false };
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        const state = window.__shopeeCsvCapture;
        if (!state) return;
        state.active = false;
        if (state.origCreateObjectURL) URL.createObjectURL = state.origCreateObjectURL;
        if (state.origAnchorClick) HTMLAnchorElement.prototype.click = state.origAnchorClick;
        if (state.clickListener) document.removeEventListener("click", state.clickListener, true);
        state.blobs?.clear?.();
        delete window.__shopeeCsvCapture;
      }
    });
    return { stopped: true };
  } catch {
    return { stopped: false };
  }
}

async function ensureShopeeContentScript(tabId, { requireLinksSupport = false } = {}) {
  const readyBefore = await waitForShopeeReady(tabId, 2500, { requireLinksSupport });
  if (readyBefore) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content/shopee-affiliate.js"] });
  } catch (error) {
    throw new Error("inject content script ไปยัง Shopee ไม่สำเร็จ: " + error.message);
  }
  const ready = await waitForShopeeReady(tabId, 8000, { requireLinksSupport });
  if (!ready) throw new Error("content script ของ Shopee ยังไม่พร้อมหลัง inject (ลองรีเฟรชแท็บ affiliate.shopee.co.th แล้วลองใหม่)");
}

function waitForShopeeReady(tabId, timeoutMs = 10000, { requireLinksSupport = false } = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    const interval = setInterval(async () => {
      try {
        const response = await chrome.tabs.sendMessage(tabId, { type: "SHOPEE_PING" });
        const ok = Boolean(response?.pong) && (!requireLinksSupport || Boolean(response?.supportsLinks));
        if (ok) {
          clearInterval(interval);
          resolve(true);
          return;
        }
        if (Date.now() - start > timeoutMs) {
          clearInterval(interval);
          resolve(false);
        }
      } catch {
        if (Date.now() - start > timeoutMs) {
          clearInterval(interval);
          resolve(false);
        }
      }
    }, 500);
  });
}

async function createShopeeCustomLink(url) {
  const { canonicalUrl } = extractShopeeIds(parseShopeeUrl(url));
  if (!canonicalUrl) throw new Error("ไม่พบรหัสร้านค้าและสินค้าใน URL Shopee");
  const page = "https://affiliate.shopee.co.th/offer/custom_link";
  const tab = await chrome.tabs.create({ url: page, active: false });
  await waitForTabComplete(tab.id);
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, args: [canonicalUrl],
    func: async (source) => {
      const wait = async (fn) => {
        const deadline = Date.now() + 18000;
        while (Date.now() < deadline) {
          const value = fn();
          if (value) return value;
          await new Promise(resolve => setTimeout(resolve, 300));
        }
      };
      const onPage = () => location.origin === "https://affiliate.shopee.co.th" && location.pathname === "/offer/custom_link";
      if (!onPage()) return null;
      const input = await wait(() => [...document.querySelectorAll("textarea")].find(el =>
        !el.disabled && !el.readOnly && el.getClientRects().length && /shopee|ลิงก์|link/i.test(el.placeholder)));
      if (!input || input.value || !onPage()) return null;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,source);
      input.dispatchEvent(new Event("input",{ bubbles:true }));
      await new Promise(resolve => setTimeout(resolve,400));
      const button = await wait(() => [...document.querySelectorAll("button")].find(el =>
        !el.disabled && el.getClientRects().length && /^(เอาลิงก์|รับลิงก์|getlink|generatelink)$/i.test(el.innerText.replace(/\s/g,""))));
      if (!button || input.value !== source || !onPage()) return null;
      button.click();
      return await wait(() => [...document.querySelectorAll('[role="dialog"] textarea,[role="dialog"] input,.ant-modal textarea,.ant-modal input')]
        .find(el => el.getClientRects().length && /^https:\/\/s\.shopee\.co\.th\/[\w-]+$/.test(el.value.trim()))?.value.trim()) || null;
    }
  });
  if (!result) throw new Error("แปลงลิงก์ไม่ได้ ตรวจสอบการล็อกอินในแท็บ Shopee Affiliate หรือวางลิงก์สั้นในคิวสินค้า");
  if ((await chrome.tabs.get(tab.id))?.url === page) await chrome.tabs.remove(tab.id);
  return { offerUrl: result };
}

async function waitForTabComplete(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.status === "complete") return;
  } catch (e) {}

  return new Promise((resolve) => {
    const timeout = setTimeout(cleanup, 12000); // รอสูงสุด 12 วินาที
    function cleanup() {
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }
    function listener(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === "complete") cleanup();
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

function delay(ms) {
  const jitterFactor = ms >= 300 ? (0.7 + Math.random() * 0.6) : 1.0;
  return new Promise((resolve) => setTimeout(resolve, Math.round(ms * jitterFactor)));
}

const pendingDownloadPaths = new Set();

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (item.byExtensionId === chrome.runtime.id) {
    let targetPath = null;
    let conflictAction = null;
    
    // 1. Try to extract filename and conflict action from URL hash or custom parameter
    if (item.url && item.url.includes("x-filename=")) {
      const match = item.url.match(/[#;?]x-filename=([^;&]+)/);
      if (match) {
        targetPath = decodeURIComponent(match[1]);
      }
    }
    if (item.url && item.url.includes("x-conflict=")) {
      const matchConflict = item.url.match(/[#;&?]x-conflict=([^;&]+)/);
      if (matchConflict) {
        conflictAction = matchConflict[1];
      }
    }
    
    // 2. Fallback: match from our pending download paths registered before chrome.downloads.download
    if (!targetPath && item.filename) {
      const cleanFilename = item.filename.replace(/\\/g, "/");
      for (const pendingPath of pendingDownloadPaths) {
        if (cleanFilename.endsWith(pendingPath)) {
          targetPath = pendingPath;
          pendingDownloadPaths.delete(pendingPath); // Clean up
          break;
        }
      }
    }
    
    // 3. Fallback: if no targetPath in URL, but item.filename already contains our custom path (legacy)
    if (!targetPath && item.filename) {
      const index = item.filename.indexOf("aivideoshop");
      if (index !== -1) {
        targetPath = item.filename.substring(index).replace(/\\/g, "/");
      }
    }
    
    if (targetPath) {
      // 4. Determine conflictAction if not explicitly specified
      if (!conflictAction) {
        const lowerPath = targetPath.toLowerCase();
        if (lowerPath.endsWith(".mp4") || lowerPath.endsWith(".webm")) {
          conflictAction = "overwrite";
        } else {
          // Default to uniquify for images/CSV and other files to prevent overwriting
          conflictAction = "uniquify";
        }
      }
      
      suggest({
        filename: targetPath,
        conflictAction: conflictAction
      });
      return;
    }
  }
  suggest();
});

async function startAndWaitChromeDownload({ url, filename, conflictAction = "overwrite" }) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let downloadId = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(onChanged);
      resolve(result);
    };
    const onChanged = (delta) => {
      if (delta.id !== downloadId) return;
      if (delta.state?.current === "complete") {
        finish({ downloadId, downloadError: null });
      } else if (delta.state?.current === "interrupted") {
        finish({ downloadId: null, downloadError: `Download interrupted: ${delta.error?.current || "unknown"}` });
      }
    };
    chrome.downloads.onChanged.addListener(onChanged);
    try {
      chrome.downloads.download({
        url,
        filename,
        conflictAction,
        saveAs: false
      }, (id) => {
        if (chrome.runtime.lastError || id == null) {
          finish({ downloadId: null, downloadError: chrome.runtime.lastError?.message || "Chrome did not start the download" });
          return;
        }
        downloadId = id;
        timer = setTimeout(() => finish({ downloadId, downloadError: null }), 45000);
        chrome.downloads.search({ id }, (results) => {
          const item = results?.[0];
          if (!item) return;
          if (item.state === "complete") finish({ downloadId, downloadError: null });
          else if (item.state === "interrupted") finish({ downloadId: null, downloadError: `Download interrupted: ${item.error || "unknown"}` });
        });
      });
    } catch (error) {
      finish({ downloadId: null, downloadError: error.message });
    }
  });
}

async function downloadVideo(payload) {
  if (payload.filename) {
    pendingDownloadPaths.add(payload.filename.replace(/\\/g, "/"));
  }
  const preparedVideo = await prepareVideoBase64ForTikTok(payload.url, { mediaLabel: payload.mediaLabel || "" });
  const mimeType = String(preparedVideo.mimeType || "video/mp4").split(";")[0].trim() || "video/mp4";
  const conflict = payload.conflictAction || "overwrite";
  const base64Url = `data:${mimeType};x-filename=${encodeURIComponent(payload.filename)};x-conflict=${conflict};base64,${preparedVideo.base64}`;
  const plainDataUrl = `data:${mimeType};base64,${preparedVideo.base64}`;

  // Download from the verified in-memory bytes first so data: URLs are never
  // corrupted by appending #x-filename= and session-gated Flow HTTPS URLs never
  // interrupt with 403/NETWORK_FAILED inside Chrome's download manager.
  let result = await startAndWaitChromeDownload({
    url: base64Url,
    filename: payload.filename,
    conflictAction: conflict
  });
  if (result.downloadId == null) {
    // Fallback without custom data: URL parameters (some Chrome builds reject non-standard data URL params)
    result = await startAndWaitChromeDownload({
      url: plainDataUrl,
      filename: payload.filename,
      conflictAction: conflict
    });
  }
  if (result.downloadId == null && /^https:/i.test(payload.url || "")) {
    const directUrl = payload.url + (payload.url.includes("#") ? "&" : "#") + `x-filename=${encodeURIComponent(payload.filename)}&x-conflict=${conflict}`;
    result = await startAndWaitChromeDownload({
      url: directUrl,
      filename: payload.filename,
      conflictAction: conflict
    });
  }
  return {
    downloadId: result.downloadId,
    ...(result.downloadError ? { downloadError: result.downloadError } : {}),
    videoUrl: base64Url,
    mimeType
  };
}

async function fetchAsDataUrl(url, filename, conflict = "overwrite") {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  const buffer = await blob.arrayBuffer();
  let binary = "";
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 8192) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  }
  const base64 = btoa(binary);
  const mime = blob.type || "image/jpeg";
  return `data:${mime};x-filename=${encodeURIComponent(filename)};x-conflict=${conflict};base64,${base64}`;
}

async function fetchImageData(payload) {
  // Use a dummy filename for fetchImageData since it is just loading data and not downloading via Chrome
  const dataUrl = await fetchAsDataUrl(payload.url, "dummy.jpg", "overwrite");
  const commaIdx = dataUrl.indexOf(",");
  const base64 = dataUrl.substring(commaIdx + 1);
  const mime = dataUrl.substring(5, commaIdx).split(";")[0];
  return { base64, mime };
}

async function downloadFile(payload) {
  if (payload.filename) {
    pendingDownloadPaths.add(payload.filename.replace(/\\/g, "/"));
  }
  try {
    let downloadUrl = payload.url;
    const conflict = payload.conflictAction || "overwrite";
    if (downloadUrl && !downloadUrl.startsWith("data:")) {
      try {
        downloadUrl = await fetchAsDataUrl(payload.url, payload.filename, conflict);
      } catch (fetchErr) {
        console.warn("[background] fetchAsDataUrl failed, falling back to direct URL:", fetchErr.message);
        downloadUrl = payload.url + (payload.url.includes("#") ? "&" : "#") + `x-filename=${encodeURIComponent(payload.filename)}&x-conflict=${conflict}`;
      }
    } else if (downloadUrl && downloadUrl.startsWith("data:")) {
      const commaIdx = downloadUrl.indexOf(",");
      let head = downloadUrl.substring(0, commaIdx);
      const base64 = downloadUrl.substring(commaIdx + 1);
      let isBase64 = false;
      if (head.endsWith(";base64")) {
        isBase64 = true;
        head = head.substring(0, head.length - 7);
      }
      downloadUrl = `${head};x-filename=${encodeURIComponent(payload.filename)};x-conflict=${conflict}${isBase64 ? ";base64" : ""},${base64}`;
    }
    
    return new Promise((resolve) => {
      chrome.downloads.download({
        url: downloadUrl,
        filename: payload.filename,
        conflictAction: conflict,
        saveAs: false
      }, (downloadId) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        
        const checkAndResolve = (state, error) => {
          if (state === "complete") {
            chrome.downloads.onChanged.removeListener(listener);
            resolve({ ok: true, downloadId });
            return true;
          } else if (state === "interrupted") {
            chrome.downloads.onChanged.removeListener(listener);
            resolve({ ok: false, error: "Download interrupted: " + (error || "") });
            return true;
          }
          return false;
        };
        
        const listener = (delta) => {
          if (delta.id === downloadId) {
            checkAndResolve(delta.state?.current, delta.error?.current);
          }
        };
        chrome.downloads.onChanged.addListener(listener);
        
        chrome.downloads.search({ id: downloadId }, (results) => {
          if (results && results[0]) {
            checkAndResolve(results[0].state, results[0].error);
          }
        });
      });
    });
  } catch (error) {
    return { ok: false, error: "ดาวน์โหลดรูปล้มเหลว: " + error.message };
  }
}

async function postToTikTok(payload) {
  const { tiktokAuth } = await chrome.storage.sync.get("tiktokAuth");
  if (!tiktokAuth?.accessToken) throw new Error("ยังไม่มี Access Token");
  await chrome.storage.local.set({ lastTikTokPostPayload: payload });
  throw new Error("ยังไม่ได้ตั้งค่า endpoint สำหรับโพสต์จริง");
}

// ─── TikTok Studio: Send draft (ยิงตรงเหมือน fetchShowcaseProducts) ────────
// Helper แปลง Blob เป็น Base64 ใน Service Worker (ปลอดภัยจาก Call Stack Limit)
async function blobToBase64(blob) {
  const arrayBuffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  let binary = "";
  const len = bytes.byteLength;
  const chunk_size = 16000;
  for (let i = 0; i < len; i += chunk_size) {
    const chunk = bytes.subarray(i, Math.min(i + chunk_size, len));
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

function sleep(ms) {
  let finalMs = ms;
  if (ms >= 1000) {
    const extraRandom = Math.floor(Math.random() * 2000) - 800; // -800ms to +1200ms
    finalMs = Math.max(800, ms + extraRandom);
  }
  const jitterFactor = finalMs >= 300 ? (0.75 + Math.random() * 0.50) : 1.0; // 0.75 to 1.25
  return new Promise(resolve => setTimeout(resolve, Math.round(finalMs * jitterFactor)));
}

const TIKTOK_STUDIO_UPLOAD_URL = "https://www.tiktok.com/tiktokstudio/upload";
const VIDEO_PREP_RETRY_ATTEMPTS = 2;
const VIDEO_PREP_RETRY_DELAY_MS = 3000;

// ─── TikTok Studio: Send draft/post ผ่าน Page UI Automation บนหน้า upload ──────
async function sendTikTokDraft(payload) {
  const runVersion = tiktokStopVersion;
  const { videoUrl, caption = "", hashtags = [] } = payload;
  const { settings = {} } = await chrome.storage.sync.get("settings");
  const postDefaults = settings.postDefaults || {};
  const postType = payload.postType || postDefaults.defaultMode || "draft";
  const mode = payload.mode || (postType === "now" || postType === "schedule" ? "post" : "draft");
  const productUrl = resolveProductUrl(payload);
  const finalHashtags = normalizeHashtags(hashtags.length ? hashtags : (postDefaults.hashtags || []));
  if (mode === "post") {
    assertTikTokPostMetadata({
      caption,
      hashtags: finalHashtags,
      productUrl
    });
  }

  const tabId = await openTikTokStudioUploadTab();
  await chrome.storage.local.set({ activeTikTokTabId: tabId });

  try {
    // 2. ดึงข้อมูลวิดีโอและแปลงเป็น Base64
    await notify("TikTok Automation", "กำลังดาวน์โหลดไฟล์วิดีโอเพื่อเตรียมกรอกหน้าเว็บ...");
    const preparedVideo = await retryVideoPreparation(videoUrl);
    const base64Data = preparedVideo.base64;
    const mimeType = preparedVideo.mimeType || "video/mp4";

    // 3. ตรวจสอบและ Inject Content Script สำหรับควบคุมหน้าเว็บ
    await ensureTikTokStudioContentScript(tabId);

    // 4. ส่งข้อมูลไปให้ Content Script ดำเนินการอัปโหลดและกรอกรายละเอียด
    await notify("TikTok Automation", "กำลังเริ่มขั้นตอนอัปโหลดและกรอกข้อมูลอัตโนมัติ...");
    
    const dataUrl = `data:${mimeType || "video/mp4"};base64,${base64Data}`;
    const videoPayloadUrl = await transferVideoDataUrl(tabId, dataUrl);
    assertRunNotStopped(runVersion, tiktokStopVersion);
    const completionMonitor = monitorTikTokSubmission(tabId, {
      jobId: payload.jobId || "",
      mode
    });
    const response = await chrome.tabs.sendMessage(tabId, {
      type: "TIKTOK_UPLOAD_VIDEO",
      payload: {
        videoUrl: videoPayloadUrl,
        filename: payload.filename || buildTikTokVideoFilename(payload),
        productId: payload.productId || "",
        productUrl,
        productName: payload.productName || "",
        isCustomProductName: Boolean(payload.isCustomProductName),
        caption,
        hashtags: finalHashtags,
        mode,
        postType,
        scheduleTime: payload.scheduleTime || postDefaults.scheduleTime || "",
        location: payload.location ?? postDefaults.location ?? "",
        privacy: payload.privacy ?? postDefaults.privacy ?? "",
        aiGenerated: true,
        allowComment: payload.allowComment ?? postDefaults.allowComment ?? true,
        allowReuse: payload.allowReuse ?? postDefaults.allowReuse ?? true,
        jobId: payload.jobId || ""
      }
    });

    if (!response?.ok) {
      completionMonitor.cancel();
      throw new Error(response?.error || "การกรอกและอัปโหลดวิดีโอบนหน้าเว็บล้มเหลว");
    }
    if (runVersion !== tiktokStopVersion) {
      completionMonitor.cancel();
      await chrome.tabs.sendMessage(tabId, { type: "TIKTOK_STOP" }).catch(() => {});
      throw createBackgroundStopError();
    }

    // content รัน pipeline เบื้องหลังและตอบ started ทันที — ผลจริงจะมาทาง TIKTOK_DONE
    await notify("TikTok Automation", "เริ่มอัปโหลด/กรอกข้อมูลบนหน้า TikTok แล้ว ดูความคืบหน้าที่แท็บ TikTok");
    return { ok: true, started: true };
  } catch (err) {
    await chrome.storage.local.remove("activeTikTokTabId");
    throw err;
  }
}

function monitorTikTokSubmission(tabId, { jobId = "", mode = "post" } = {}) {
  let finished = false;
  let timer = null;
  const storageKey = jobId ? `tiktokJob:${jobId}` : "";
  const cleanup = () => {
    if (finished) return;
    finished = true;
    chrome.tabs.onUpdated.removeListener(onUpdated);
    if (timer) clearTimeout(timer);
    chrome.storage.local.remove("activeTikTokTabId").catch(() => {});
  };
  const complete = async (url) => {
    if (finished || !storageKey) return;
    cleanup();
    await chrome.storage.local.set({
      [storageKey]: {
        success: true,
        jobId,
        posted: mode === "post",
        drafted: mode === "draft",
        mode,
        completionUrl: url,
        completedAt: new Date().toISOString()
      }
    });
  };
  const onUpdated = (updatedTabId, changeInfo, tab) => {
    if (updatedTabId !== tabId) return;
    const url = changeInfo.url || tab?.url || "";
    if (/\/tiktokstudio\/content(?:[?#]|$)/i.test(url)) {
      complete(url).catch(() => {});
    }
  };
  chrome.tabs.onUpdated.addListener(onUpdated);
  timer = setTimeout(cleanup, 6 * 60 * 1000);
  return { cancel: cleanup };
}

function assertRunNotStopped(runVersion, currentVersion) {
  if (runVersion === currentVersion) return;
  throw createBackgroundStopError();
}

function createBackgroundStopError() {
  const error = new Error("หยุดทำงานแล้ว");
  error.code = "STOP_REQUESTED";
  return error;
}

async function retryVideoPreparation(videoUrl) {
  let lastError = null;
  for (let attempt = 1; attempt <= VIDEO_PREP_RETRY_ATTEMPTS; attempt += 1) {
    try {
      if (attempt > 1) {
        await notify("TikTok Automation", `ลองเตรียมวิดีโอใหม่รอบ ${attempt}/${VIDEO_PREP_RETRY_ATTEMPTS}`);
      }
      return await prepareVideoBase64ForTikTok(videoUrl);
    } catch (error) {
      lastError = error;
      if (attempt >= VIDEO_PREP_RETRY_ATTEMPTS) break;
      await notify("TikTok Automation", `เตรียมวิดีโอล้มเหลว: ${error.message} — รอ 60 วินาทีแล้วลองใหม่`);
      await sleep(VIDEO_PREP_RETRY_DELAY_MS);
    }
  }
  throw lastError;
}

function assertMediaBlobResponse(mimeType, base64) {
  const mime = String(mimeType || "").toLowerCase();
  if (!base64) throw new Error("Empty media response");
  if (/^(?:text\/|application\/(?:json|xhtml|xml))/i.test(mime)) {
    throw new Error(`Expected media bytes, got ${mime}`);
  }
}

async function prepareVideoBase64ForTikTok(videoUrl, options = {}) {
  if (videoUrl.startsWith("data:")) {
    const [meta, base64] = videoUrl.split(",");
    if (!base64) throw new Error("invalid data url");
    const mimeType = meta.match(/data:(.*?);base64/i)?.[1] || "video/mp4";
    return { base64, mimeType };
  }

  const tryFlowOriginalDownload = async () => {
    const flowTabId = (await queryFlowTabs())[0]?.id;
    if (!Number.isInteger(flowTabId)) return null;
    const tab = await chrome.tabs.get(flowTabId).catch(() => null);
    if (!isFlowProjectUrl(tab?.url || "")) return null;
    return captureFlowOriginalDownload(flowTabId, options.mediaLabel || "");
  };

  if (videoUrl.startsWith("blob:")) {
    try {
      const file = await fetchVideoBase64FromFlowTab(videoUrl);
      assertMediaBlobResponse(file.mimeType, file.base64);
      return file;
    } catch (error) {
      const captured = await tryFlowOriginalDownload().catch(() => null);
      if (captured?.base64) return captured;
      return recordVideoBase64FromFlowTab(videoUrl, error.message);
    }
  }

  try {
    const videoRes = await fetch(videoUrl, { credentials: "include" });
    if (!videoRes.ok) throw new Error(`HTTP ${videoRes.status}`);
    const videoBlob = await videoRes.blob();
    const base64 = await blobToBase64(videoBlob);
    assertMediaBlobResponse(videoBlob.type, base64);
    return {
      base64,
      mimeType: videoBlob.type
    };
  } catch (error) {
    try {
      const file = await fetchVideoBase64FromFlowTab(videoUrl, error.message);
      assertMediaBlobResponse(file.mimeType, file.base64);
      return file;
    } catch (flowFetchError) {
      const captured = await tryFlowOriginalDownload().catch(() => null);
      if (captured?.base64) return captured;
      return recordVideoBase64FromFlowTab(videoUrl, flowFetchError.message || error.message);
    }
  }
}

function assertTikTokPostMetadata({ caption = "", hashtags = [], productUrl = "" } = {}) {
  const missing = [];
  if (!String(productUrl || "").trim()) missing.push("productUrl");
  if (missing.length) {
    throw new Error(`ห้ามโพสต์: ข้อมูลโพสต์ไม่ครบ (${missing.join(", ")})`);
  }
}

async function fetchFlowStoryClip({ url, tabId, label } = {}, sender) {
  if (!sender.url?.startsWith(chrome.runtime.getURL("")) || !Number.isInteger(tabId)) throw new Error("Missing the Flow story clip's original tab");
  const tab = await chrome.tabs.get(tabId);
  if (!isFlowProjectUrl(tab.url || "")) throw new Error("The Flow clip's project is no longer open");
  if (url) {
    const source = new URL(url);
    const host = source.hostname;
    const playbackBlob = source.protocol === "blob:" && source.origin === new URL(tab.url).origin;
    const allowedHost = host === "flow.google.com" || host === "flow-content.google" || host.endsWith(".flow-content.google")
      || host.endsWith(".googleusercontent.com") || host.endsWith(".googlevideo.com") || host === "storage.googleapis.com";
    if (playbackBlob || (source.protocol === "https:" && allowedHost)) {
      const file = await fetchVideoBase64FromFlowTab(url, "", tabId).catch(() => null);
      if (file?.mimeType?.startsWith("video/")) return file;
    }
  }
  // Flow's player URL can support video playback without being fetchable.
  // Use the official Original size action and read the exact file it creates.
  return captureFlowOriginalDownload(tabId, label);
}

function matchFlowVideoThumbnail(nodes, label = "") {
  const thumbs = nodes.filter(node => node.backendDOMNodeId
    && /^(?:generated video(?: thumbnail)?|ภาพขนาดย่อของวิดีโอที่สร้าง|วิดีโอที่สร้าง)$/i.test(axText(node)));
  if (thumbs.length === 1) return thumbs[0];
  const expected = String(label).trim().toLowerCase();
  if (!expected || thumbs.length === 0) return null;
  const byId = new Map(nodes.map(node => [node.nodeId, node]));
  const thumbIds = new Set(thumbs.map(node => node.nodeId));
  const match = thumbs.filter(thumb => {
    let ancestor = byId.get(thumb.parentId);
    for (let depth = 0; ancestor && depth < 5; depth++, ancestor = byId.get(ancestor.parentId)) {
      const tree = [ancestor];
      for (const node of tree) {
        for (const childId of node.childIds || []) {
          const child = byId.get(childId);
          if (child) tree.push(child);
        }
      }
      if (tree.filter(node => thumbIds.has(node.nodeId)).length !== 1) break;
      if (tree.some(node => axText(node).toLowerCase() === expected)) return true;
    }
    return false;
  });
  return match.length === 1 ? match[0] : null;
}

async function captureFlowOriginalDownload(tabId, label) {
  const token = `__tvcVideoDownload_${crypto.randomUUID()}`;
  const runInPage = (func, args) => chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func, args });
  const waitForAction = async (pattern, description, timeoutMs = 6000) => {
    const limit = Date.now() + timeoutMs;
    while (Date.now() < limit) {
      const node = (await getFlowAXTree(tabId)).find(item => item.backendDOMNodeId && pattern.test(axText(item))
        && !item.properties?.some(property => property.name === "disabled" && property.value?.value === true));
      if (node) return node;
      await delay(200);
    }
    throw new Error(`Could not find ${description} for the generated Flow clip`);
  };
  const target = { tabId };
  try {
    await ensureDebuggerAttached(tabId);
    const thumb = matchFlowVideoThumbnail(await getFlowAXTree(tabId), label);
    if (!thumb) throw new Error("Could not identify the exact Flow clip to download");

    // Hover the video tile on the grid and open its More options / context menu
    // directly instead of clicking into the clip detail view.
    await chrome.debugger.sendCommand(target, "DOM.scrollIntoViewIfNeeded", {
      backendNodeId: thumb.backendDOMNodeId
    }).catch(() => {});
    await delay(150);
    const thumbCenter = await getAXNodeCenter(tabId, thumb);
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseMoved", x: thumbCenter.x, y: thumbCenter.y, button: "none"
    });
    await delay(300);

    const nodes = await getFlowAXTree(tabId);
    const moreCandidates = nodes.filter(node => {
      const text = axText(node).toLowerCase();
      return node.backendDOMNodeId
        && String(node?.role?.value || "").toLowerCase().includes("button")
        && /^(?:more options|more_vert|ตัวเลือกเพิ่มเติม)$/i.test(text);
    });
    const positionedMore = await Promise.all(moreCandidates.map(async node => ({
      node,
      center: await getAXNodeCenter(tabId, node).catch(() => null)
    })));
    const moreOptions = positionedMore
      .filter(item => item.center)
      .sort((a, b) => (
        Math.hypot(a.center.x - thumbCenter.x, a.center.y - thumbCenter.y)
        - Math.hypot(b.center.x - thumbCenter.x, b.center.y - thumbCenter.y)
      ))[0]?.node || null;

    if (moreOptions) {
      await clickAXNode(tabId, moreOptions);
      await delay(200);
    } else {
      await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
        type: "mousePressed", x: thumbCenter.x, y: thumbCenter.y, button: "right", clickCount: 1
      });
      await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
        type: "mouseReleased", x: thumbCenter.x, y: thumbCenter.y, button: "right", clickCount: 1
      });
      await delay(250);
    }

    const downloadItem = await waitForAction(/^download(?:\s+media)?$|^ดาวน์โหลด(?:สื่อ)?$/i, "the Download menu item");
    const downloadCenter = await getAXNodeCenter(tabId, downloadItem).catch(() => null);
    if (downloadCenter) {
      await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
        type: "mouseMoved", x: downloadCenter.x, y: downloadCenter.y, button: "none"
      });
      await delay(350);
    }
    let original = await waitForAction(/^720p\b.*(?:original size|ขนาดเดิม)/i, "the 720p original download", 1800).catch(() => null);
    if (!original) {
      await clickAXNode(tabId, downloadItem);
      original = await waitForAction(/^720p\b.*(?:original size|ขนาดเดิม)/i, "the 720p original download", 6000);
    }

    await runInPage((key) => {
      const create = URL.createObjectURL;
      const click = HTMLAnchorElement.prototype.click;
      let finish;
      const promise = new Promise(resolve => { finish = resolve; });
      const entry = { promise, close };
      const timeout = setTimeout(() => close(null), 25000);
      function close(blob) {
        clearTimeout(timeout);
        if (URL.createObjectURL === capture) URL.createObjectURL = create;
        if (HTMLAnchorElement.prototype.click === captureAnchor) HTMLAnchorElement.prototype.click = click;
        finish(blob);
      }
      function inspect(blob) {
        if (blob instanceof Blob && blob.size >= 12) {
          blob.slice(4, 8).text().then(tag => { if (tag === "ftyp") close(blob); }).catch(() => {});
        }
      }
      function capture(value) {
        const objectUrl = Reflect.apply(create, this, [value]);
        inspect(value);
        return objectUrl;
      }
      function captureAnchor() {
        if (this.href.startsWith(`blob:${location.origin}/`) && /\.mp4$/i.test(this.download)) {
          fetch(this.href).then(response => response.blob()).then(inspect).catch(() => {});
          // Suppress Flow's duplicate browser download; the extension saves the
          // captured MP4 to the configured output folder/filename itself.
          return;
        }
        return Reflect.apply(click, this, []);
      }
      URL.createObjectURL = capture;
      HTMLAnchorElement.prototype.click = captureAnchor;
      window[key] = entry;
    }, [token]);
    // Activate the exact menu item. Mouse movement can dismiss the original
    // size submenu before a coordinate click reaches its option.
    const resolved = await chrome.debugger.sendCommand(target, "DOM.resolveNode", { backendNodeId: original.backendDOMNodeId });
    if (!resolved?.object?.objectId) throw new Error("Flow's original download action is no longer open");
    const click = await chrome.debugger.sendCommand(target, "Runtime.callFunctionOn", {
      objectId: resolved.object.objectId,
      functionDeclaration: 'function () { (this.closest?.("button, [role=menuitem]") || this).click(); }',
      userGesture: true,
    });
    if (click?.exceptionDetails) throw new Error("Could not activate Flow's 720p original download action");
    const [download] = await runInPage(async (key) => {
      const blob = await window[key]?.promise;
      return blob ? new Uint8Array(await blob.arrayBuffer()).toBase64() : "";
    }, [token]);
    if (!download?.result) throw new Error("Flow did not provide its original MP4 after downloading");
    return { base64: download.result, mimeType: "video/mp4" };
  } finally {
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
      type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27
    }).catch(() => {});
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
      type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27
    }).catch(() => {});
    await runInPage((key) => {
      window[key]?.close(null);
      delete window[key];
    }, [token]).catch(() => {});
    await detachDebuggerTab(tabId);
  }
}

async function fetchVideoBase64FromFlowTab(videoUrl, previousError = "", fetchFromTabId) {
  const flowTabId = fetchFromTabId ?? (await queryFlowTabs())[0]?.id;
  if (!Number.isInteger(flowTabId)) {
    throw new Error(previousError
      ? `ดาวน์โหลดวิดีโอล้มเหลว: ${previousError}`
      : "ตรวจพบ blob URL แต่ไม่พบหน้าเว็บ Google Flow ที่เปิดอยู่เพื่อดึงไฟล์");
  }

  
  // รัน script ใน MAIN world เพื่อให้สามารถดึงข้อมูล blob URL ที่สร้างในเพจจริงได้ตรงๆ
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: flowTabId },
      world: "MAIN",
      func: async (url) => {
        try {
          const res = await fetch(url);
          if (!res.ok) throw new Error("HTTP " + res.status);
          const blob = await res.blob();
          return new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              resolve({
                ok: true,
                base64: reader.result.split(",")[1],
                mimeType: blob.type
              });
            };
            reader.onerror = (e) => resolve({ ok: false, error: e.message });
            reader.readAsDataURL(blob);
          });
        } catch (e) {
          return { ok: false, error: e.message };
        }
      },
      args: [videoUrl]
    });
    
    if (results && results[0] && results[0].result && results[0].result.ok) {
      const data = results[0].result;
      return { base64: data.base64, mimeType: data.mimeType || "video/mp4" };
    }
    
    if (results && results[0] && results[0].result && results[0].result.error) {
      console.warn("fetchVideoBase64FromFlowTab MAIN world returned error:", results[0].result.error);
    }
  } catch (err) {
    console.error("fetchVideoBase64FromFlowTab MAIN world failed:", err);
  }

  // Fallback: ใช้การส่งข้อความหา content script แบบเดิม
  await ensureFlowContentScript(flowTabId);
  const res = await chrome.tabs.sendMessage(flowTabId, {
    type: "FLOW_FETCH_BLOB_BASE64",
    url: videoUrl
  });

  if (!res?.ok) {
    const detail = res?.error || previousError || "ไม่ทราบสาเหตุ";
    throw new Error("ดาวน์โหลดวิดีโอผ่านหน้า Google Flow ล้มเหลว: " + detail);
  }

  return { base64: res.base64, mimeType: res.mimeType || "video/mp4" };
}

async function recordVideoBase64FromFlowTab(videoUrl, previousError = "") {
  const flowTabs = await queryFlowTabs();
  if (!flowTabs.length) {
    throw new Error(previousError
      ? `บันทึกวิดีโอจากหน้า Google Flow ไม่สำเร็จ: ${previousError}`
      : "ไม่พบหน้าเว็บ Google Flow ที่เปิดอยู่เพื่อบันทึกวิดีโอ");
  }

  const flowTabId = flowTabs[0].id;
  await ensureFlowContentScript(flowTabId);
  const res = await chrome.tabs.sendMessage(flowTabId, {
    type: "FLOW_RECORD_VIDEO_BASE64",
    url: videoUrl
  });

  if (!res?.ok) {
    const detail = res?.error || previousError || "ไม่ทราบสาเหตุ";
    throw new Error("บันทึกวิดีโอผ่านหน้า Google Flow ล้มเหลว: " + detail);
  }

  return { base64: res.base64, mimeType: res.mimeType || "video/webm" };
}

async function transferVideoDataUrl(tabId, dataUrl) {
  const maxChunkSize = 512 * 1024;
  const key = `tiktok-video-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const totalChunks = Math.ceil(dataUrl.length / maxChunkSize);

  const init = await chrome.tabs.sendMessage(tabId, {
    type: "CHUNK_INIT",
    payload: { key, totalChunks, totalSize: dataUrl.length }
  });
  if (!init?.ok) throw new Error(init?.error || "เริ่มส่งวิดีโอแบบ chunk ไม่สำเร็จ");

  for (let index = 0; index < totalChunks; index += 1) {
    const data = dataUrl.slice(index * maxChunkSize, (index + 1) * maxChunkSize);
    const pushed = await chrome.tabs.sendMessage(tabId, {
      type: "CHUNK_PUSH",
      payload: { key, index, data }
    });
    if (!pushed?.ok) {
      throw new Error(pushed?.error || `ส่งวิดีโอ chunk ${index + 1}/${totalChunks} ไม่สำเร็จ`);
    }
  }

  const done = await chrome.tabs.sendMessage(tabId, {
    type: "CHUNK_DONE",
    payload: { key }
  });
  if (!done?.ok) throw new Error(done?.error || "ประกอบวิดีโอจาก chunk ไม่สำเร็จ");

  return `chunked:${key}`;
}

function buildTikTokVideoFilename(productInfo = {}) {
  const rawId = productInfo.productId || productInfo.id || productInfo.name || "product";
  const safeId = String(rawId).replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "product";
  const date = new Date().toISOString().slice(0, 10);
  return `${safeId}_${date}_tiktok.mp4`;
}

async function ensureTikTokStudioContentScript(tabId) {
  for (let i = 0; i < 8; i += 1) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, { type: "TIKTOK_STUDIO_PING" });
      if (res?.pong) return true;
    } catch (_) {}

    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content/tiktok-studio-automation.js"]
      });
    } catch (_) {}
    await sleep(400);
  }
  return false;
}

async function openTikTokStudioUploadTab() {
  const uploadTabs = [
    ...(await chrome.tabs.query({ url: "https://www.tiktok.com/tiktokstudio/upload*" })),
    ...(await chrome.tabs.query({ url: "https://www.tiktok.com/tiktok-studio/upload*" })),
  ];

  let tab = uploadTabs[0];
  if (tab) {
    const [state] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => Boolean(document.querySelector('[contenteditable="true"]')) });
    if (state?.result) {
      // Preserve the unfinished upload; each retry needs an empty upload form.
      tab = await chrome.tabs.create({ url: TIKTOK_STUDIO_UPLOAD_URL, active: true });
      await waitForTabComplete(tab.id);
    }
    await chrome.tabs.update(tab.id, { active: true });
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_) {}
    await chrome.storage.local.set({ activeTikTokTabId: tab.id });
    await ensureDebuggerAttached(tab.id).catch(() => {});
    return tab.id;
  }

  const studioTabs = [
    ...(await chrome.tabs.query({ url: "https://www.tiktok.com/tiktokstudio/*" })),
    ...(await chrome.tabs.query({ url: "https://www.tiktok.com/tiktok-studio/*" })),
  ];

  tab = studioTabs[0];
  if (tab) {
    await chrome.tabs.update(tab.id, { url: TIKTOK_STUDIO_UPLOAD_URL, active: true });
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_) {}
    await waitForTabComplete(tab.id);
    await sleep(3000);
    await chrome.storage.local.set({ activeTikTokTabId: tab.id });
    await ensureDebuggerAttached(tab.id).catch(() => {});
    return tab.id;
  }

  const newTab = await chrome.tabs.create({ url: TIKTOK_STUDIO_UPLOAD_URL, active: true });
  await waitForTabComplete(newTab.id);
  await sleep(1500);

  const checkTab = await chrome.tabs.get(newTab.id).catch(() => null);
  if (checkTab?.url && (/login|passport/i.test(checkTab.url))) {
    await notify("TikTok Studio", "กรุณาเข้าสู่ระบบ (Login) TikTok ในแท็บที่เปิดขึ้นมาก่อนดำเนินการ");
    throw new Error("ยังไม่ได้เข้าสู่ระบบ TikTok (กรุณา Login ในแท็บที่เปิดขึ้นมา)");
  }

  await chrome.storage.local.set({ activeTikTokTabId: newTab.id });
  await ensureDebuggerAttached(newTab.id).catch(() => {});
  return newTab.id;
}

async function handleTikTokDone(payload = {}) {
  console.log("TikTok Done:", payload);
  const stored = await chrome.storage.local.get("activeTikTokTabId");
  if (stored.activeTikTokTabId) {
    await detachDebuggerTab(stored.activeTikTokTabId);
  }
  await chrome.storage.local.remove("activeTikTokTabId");
  if (payload.jobId) {
    await chrome.storage.local.set({ [`tiktokJob:${payload.jobId}`]: payload });
  }
  if (payload.stopped) {
    await notify("TikTok Automation", "หยุดการอัปโหลด TikTok แล้ว");
    return { ok: true };
  }
  if (payload.success) {
    const msg = payload.posted
      ? "โพสต์ TikTok สำเร็จแล้ว ✅"
      : (payload.fallback ? `บันทึกร่างแทน (${payload.reason || "บางขั้นตอนไม่สำเร็จ"})` : "บันทึกร่าง TikTok สำเร็จแล้ว ✅");
    await notify("TikTok Automation", msg);
  } else {
    await notify("TikTok Automation", "ล้มเหลว: " + (payload.error || "ไม่ทราบสาเหตุ"));
  }
  return { ok: true };
}

const FACEBOOK_REELS_CREATE_URL = "https://www.facebook.com/reels/create";
const FACEBOOK_ME_REELS_URL = "https://www.facebook.com/me/reels";

async function sendFacebookReel(payload = {}) {
  const runVersion = facebookStopVersion;
  await chrome.storage.local.set({ facebookStopRequested: false });

  const videoUrl = payload.videoUrl || "";
  if (!videoUrl) throw new Error("ไม่พบไฟล์วิดีโอสำหรับโพสต์ Facebook Reels");

  const tabId = await openFacebookReelsCreateTab();
  await chrome.storage.local.set({ activeFacebookTabId: tabId });

  try {
    await notify("Facebook Reels", "กำลังเตรียมไฟล์วิดีโอสำหรับอัปโหลด Facebook Reels...");
    const preparedVideo = await retryVideoPreparation(videoUrl);
    assertRunNotStopped(runVersion, facebookStopVersion);

    const base64Data = preparedVideo.base64;
    const mimeType = preparedVideo.mimeType || "video/mp4";

    const ready = await ensureFacebookReelsContentScript(tabId);
    if (!ready) {
      throw new Error("ไม่สามารถเชื่อมต่อสคริปต์หน้า Facebook Reels ได้ ลองรีเฟรชหน้าแล้วลองใหม่");
    }

    await notify("Facebook Reels", "กำลังอัปโหลดวิดีโอและกรอกแคปชั่นบน Facebook Reels...");
    const dataUrl = `data:${mimeType};base64,${base64Data}`;
    const videoPayloadUrl = await transferVideoDataUrl(tabId, dataUrl);
    assertRunNotStopped(runVersion, facebookStopVersion);

    const response = await chrome.tabs.sendMessage(tabId, {
      type: "FACEBOOK_UPLOAD_REEL",
      payload: {
        jobId: payload.jobId || "",
        videoUrl: videoPayloadUrl,
        filename: payload.filename || "shopee_reel.mp4",
        caption: payload.caption || "",
        hashtags: Array.isArray(payload.hashtags) ? payload.hashtags : [],
        productUrl: payload.productUrl || "",
        productName: payload.productName || "",
        linkPlacement: payload.linkPlacement || "both",
        firstComment: payload.firstComment || "",
        scheduleTime: payload.scheduleTime || ""
      }
    });

    if (!response?.ok) {
      throw new Error(response?.error || "เริ่มอัปโหลด Facebook Reels ไม่สำเร็จ");
    }
    if (runVersion !== facebookStopVersion) {
      await chrome.tabs.sendMessage(tabId, { type: "FACEBOOK_STOP" }).catch(() => {});
      throw createBackgroundStopError();
    }

    return { ok: true, started: true, tabId };
  } catch (err) {
    await chrome.storage.local.remove("activeFacebookTabId");
    await detachDebuggerTab(tabId).catch(() => {});
    throw err;
  }
}

async function openFacebookReelsCreateTab() {
  const existing = await chrome.tabs.query({ url: "https://www.facebook.com/reels/create*" });
  let tab = existing[0];
  if (tab) {
    await chrome.tabs.update(tab.id, { url: FACEBOOK_REELS_CREATE_URL, active: true });
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_) {}
    await waitForTabComplete(tab.id);
    await sleep(1800);
  } else {
    tab = await chrome.tabs.create({ url: FACEBOOK_REELS_CREATE_URL, active: true });
    await waitForTabComplete(tab.id);
    await sleep(2200);
  }

  const checkTab = await chrome.tabs.get(tab.id).catch(() => null);
  if (checkTab?.url && /\/login(?:[/?#]|$)|checkpoint/i.test(checkTab.url)) {
    await notify("Facebook Reels", "กรุณาเข้าสู่ระบบ Facebook ในแท็บที่เปิดขึ้นมาก่อนดำเนินการ");
    throw new Error("ยังไม่ได้เข้าสู่ระบบ Facebook (กรุณา Login ในแท็บที่เปิดขึ้นมา)");
  }

  await chrome.storage.local.set({ activeFacebookTabId: tab.id });
  await ensureDebuggerAttached(tab.id).catch(() => {});
  return tab.id;
}

async function ensureFacebookReelsContentScript(tabId) {
  for (let i = 0; i < 8; i += 1) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, { type: "FACEBOOK_PING" });
      if (res?.pong) return true;
    } catch (_) {}

    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content/facebook-reels-automation.js"]
      });
    } catch (_) {}
    await sleep(400);
  }
  return false;
}

async function handleFacebookReelPublished(payload = {}, sender) {
  const tabId = sender?.tab?.id || (await chrome.storage.local.get("activeFacebookTabId")).activeFacebookTabId;
  const jobId = payload.jobId || "";
  const firstComment = String(payload.firstComment || "").trim();
  const runVersion = facebookStopVersion;

  if (!firstComment || !tabId) {
    return handleFacebookDone({
      success: true,
      posted: true,
      scheduled: Boolean(payload.scheduled),
      scheduleTime: payload.scheduleTime || "",
      commentPosted: false,
      jobId
    });
  }

  // รันการเปิดคลิป Reels ล่าสุดและโพสต์คอมเมนต์แรกใน background โดยไม่บล็อก sendResponse
  (async () => {
    try {
      await notify("Facebook Reels", "โพสต์คลิปแล้ว กำลังรอ Facebook ประมวลผลเพื่อแปะลิงก์ในคอมเมนต์แรก...");
      await sleep(5000);
      assertRunNotStopped(runVersion, facebookStopVersion);

      let currentTab = await chrome.tabs.get(tabId).catch(() => null);
      let currentUrl = currentTab?.url || "";

      // ถ้า Facebook ยังไม่ได้พาไปหน้า /reel/<id> ให้ไปหน้าโปรไฟล์ Reels ของบัญชีปัจจุบันเพื่อเปิดคลิปล่าสุด
      if (!/facebook\.com\/reel\/\d+/i.test(currentUrl)) {
        await chrome.tabs.update(tabId, { url: FACEBOOK_ME_REELS_URL, active: true });
        await waitForTabComplete(tabId);
        await sleep(3000);
      }

      assertRunNotStopped(runVersion, facebookStopVersion);
      const ready = await ensureFacebookReelsContentScript(tabId);
      if (!ready) {
        throw new Error("เชื่อมต่อสคริปต์หน้า Facebook Reels สำหรับคอมเมนต์ไม่สำเร็จ");
      }

      const commentResult = await chrome.tabs.sendMessage(tabId, {
        type: "FACEBOOK_POST_FIRST_COMMENT",
        payload: {
          jobId,
          commentText: firstComment,
          maxWaitMs: 75000
        }
      });

      if (commentResult?.ok && commentResult?.commentPosted) {
        await handleFacebookDone({
          success: true,
          posted: true,
          commentPosted: true,
          reelUrl: commentResult.reelUrl || currentUrl,
          jobId
        });
      } else {
        await handleFacebookDone({
          success: true,
          posted: true,
          commentPosted: false,
          commentWarning: commentResult?.error || "โพสต์คลิปแล้ว แต่ยังไม่พบช่องคอมเมนต์ (คลิปอาจยังประมวลผลอยู่)",
          reelUrl: commentResult?.reelUrl || currentUrl,
          jobId
        });
      }
    } catch (err) {
      if (err?.code === "STOP_REQUESTED") {
        await handleFacebookDone({ success: true, stopped: true, jobId });
        return;
      }
      await handleFacebookDone({
        success: true,
        posted: true,
        commentPosted: false,
        commentWarning: err?.message || String(err),
        jobId
      });
    }
  })();

  return { ok: true, awaitingComment: true };
}

async function handleFacebookDone(payload = {}) {
  console.log("Facebook Reels Done:", payload);
  const stored = await chrome.storage.local.get("activeFacebookTabId");
  if (stored.activeFacebookTabId) {
    await detachDebuggerTab(stored.activeFacebookTabId);
  }
  await chrome.storage.local.remove("activeFacebookTabId");
  if (payload.jobId) {
    await chrome.storage.local.set({ [`facebookJob:${payload.jobId}`]: payload });
  }
  if (payload.stopped) {
    await notify("Facebook Reels", "หยุดการโพสต์ Facebook Reels แล้ว");
    return { ok: true };
  }
  if (payload.success) {
    const msg = payload.scheduled
      ? `ตั้งเวลาโพสต์ Facebook Reels สำเร็จแล้ว ✅${payload.scheduleTime ? ` (${payload.scheduleTime.replace("T", " ")})` : ""}`
      : (payload.commentPosted
          ? "โพสต์ Facebook Reels + แปะลิงก์คอมเมนต์แรกสำเร็จ ✅"
          : (payload.commentWarning
              ? `โพสต์ Facebook Reels สำเร็จ ✅ (แจ้งเตือนคอมเมนต์: ${payload.commentWarning})`
              : "โพสต์ Facebook Reels สำเร็จแล้ว ✅"));
    await notify("Facebook Reels", msg);
  } else {
    await notify("Facebook Reels", "โพสต์ Facebook ล้มเหลว: " + (payload.error || "ไม่ทราบสาเหตุ"));
  }
  return { ok: true };
}

async function notify(title, message) {
  try { await chrome.notifications.create({ type: "basic", iconUrl: "assets/icon128.png", title, message }); } catch { }
}

function normalizeHashtags(value) {
  const rawTags = Array.isArray(value)
    ? value.flatMap((tag) => String(tag || "").split(/[\s,]+/))
    : String(value || "").split(/[\s,]+/);
  const seen = new Set();
  const tags = [];

  for (const rawTag of rawTags) {
    const cleaned = String(rawTag || "").trim().replace(/\s+/g, "").replace(/^#+/, "");
    if (!cleaned) continue;

    if (/^tiktokshp$/i.test(cleaned)) continue;
    const tag = `#${/^tiktokshop$/i.test(cleaned) ? "TikTokShop" : cleaned}`;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;

    seen.add(key);
    tags.push(tag);
    if (tags.length >= 5) break;
  }

  return tags;
}

// ─── Tab Active Watchdog ──────────────────────────────────────────
setInterval(async () => {
  try {
    const { settings = {} } = await chrome.storage.sync.get("settings");
    const focusTabs = settings.focusTabs === true;

    const data = await chrome.storage.local.get(["activeFlowTabId", "activeTikTokTabId"]);
    
    if (data.activeFlowTabId && focusTabs) {
      try {
        const tab = await chrome.tabs.get(Number(data.activeFlowTabId));
        if (!tab.active) {
          await chrome.tabs.update(tab.id, { active: true });
          try { await chrome.windows.update(tab.windowId, { focused: true }); } catch (_) {}
          console.log("[Watchdog] Pulling active Google Flow tab to foreground (ID:", tab.id, ")");
        }
      } catch (err) {
        // Tab no longer exists, clear it
        await chrome.storage.local.remove("activeFlowTabId");
      }
    }
    
    if (data.activeTikTokTabId) {
      try {
        const tab = await chrome.tabs.get(Number(data.activeTikTokTabId));
        if (!tab.active) {
          await chrome.tabs.update(tab.id, { active: true });
          try { await chrome.windows.update(tab.windowId, { focused: true }); } catch (_) {}
          console.log("[Watchdog] Pulling active TikTok Studio tab to foreground (ID:", tab.id, ")");
        }
      } catch (err) {
        // Tab no longer exists, clear it
        await chrome.storage.local.remove("activeTikTokTabId");
      }
    }
  } catch (e) {
    console.error("[Watchdog] Error in active tab watchdog:", e);
  }
}, 5000);
