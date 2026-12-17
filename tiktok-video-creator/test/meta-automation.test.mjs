import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildImagePrompt, buildVideoPrompt, getDefaultSettings } from '../modules/prompt-builder.js';

const source = await readFile(new URL('../content/meta-automation.js', import.meta.url), 'utf8');
function load(name, next, dependencies = {}) {
  const start = source.indexOf(`function ${name}(`);
  const asyncStart = source.slice(start - 6, start) === 'async ' ? start - 6 : start;
  const body = source.slice(asyncStart, source.indexOf(next, start));
  return new Function(...Object.keys(dependencies), `${body};return ${name};`)(...Object.values(dependencies));
}
const failure = load('generationFailure', '\n  async function waitFor');
const prepareMetaVideoPrompt = load('prepareMetaVideoPrompt', '\n  async function generate');
const metaLocationDirection = load('metaLocationDirection', '\n  async function generate');
const multipartVideoDirection = load('multipartVideoDirection', '\n  async function selectThinkingMode');

test('Meta uploads each reference separately and waits for every attachment', async () => {
  const attachments = [];
  const input = {
    files: [],
    dispatchEvent() { attachments.push(this.files[0].name); },
  };
  const upload = load('upload', '\n  async function enterPrompt', {
    document: { querySelector: () => input, querySelectorAll: () => attachments.map(() => ({})) },
    visible: () => true,
    fetch: async () => ({ blob: async () => ({ type: 'image/png' }) }),
    DataTransfer: class { items = { add: file => { this.files = [file]; } }; },
    File: class { constructor(_parts, name) { this.name = name; } },
    Event: class {},
    waitFor: async (find, description) => { if (!find()) throw Error(description); },
    composer: () => ({}),
    pause: async () => {},
  });
  await upload(['first', 'second']);
  assert.deepEqual(attachments, ['product-reference-1.png', 'product-reference-2.png']);
});

test('Meta video-only generation keeps all selected references', async () => {
  const references = ['first', 'second'];
  let uploaded;
  const run = load('run', '\n  chrome.runtime.onMessage', {
    newChat: async () => {},
    generateWithRetry: async (kind, _prompt, images) => { uploaded = { kind, images }; return 'video-url'; },
    chrome: { storage: { local: { set: async () => {} } }, runtime: { sendMessage: async () => {} } },
    location: { href: 'https://www.meta.ai/' },
  });
  await run({ phase: 'video', jobId: 'test', prompt: 'prompt', references });
  assert.deepEqual(uploaded, { kind: 'video', images: references });
});

test('Meta phone film installation overrides generic presenter direction', async () => {
  let submitted;
  const halt = new Error('captured prompt');
  const generate = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: { querySelectorAll: () => [] },
    prepareMetaVideoPrompt: prompt => prompt, metaLocationDirection: () => '',
    enterPrompt: async prompt => { submitted = prompt; throw halt; },
  });
  await assert.rejects(generate('video', 'META PHONE FILM INSTALLATION: Apply the film.', []), halt);
  assert.match(submitted, /physical application/);
  assert.doesNotMatch(submitted, /META SALES SHOT PRIORITY|PRESENTER DELIVERY/);
});

test('Meta submits Fashion Selfie without replacing the model with a product-only presenter', async () => {
  const stylePrompt = buildVideoPrompt(
    { name: 'เสื้อโปโลถัก', category: 'แฟชั่น' },
    { ...getDefaultSettings(), videoStyle: 'fashion-selfie', generationProvider: 'meta-ai', videoDuration: 10, metaMultiScene: true, audioMode: 'music_only' }
  );
  let submitted;
  const halt = new Error('captured prompt');
  const generate = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: { querySelectorAll: () => [] },
    prepareMetaVideoPrompt, metaLocationDirection,
    enterPrompt: async prompt => { submitted = prompt; throw halt; },
  });
  await assert.rejects(generate('video', stylePrompt, []), halt);
  assert.match(submitted, /FASHION SELFIE HIGHEST PRIORITY:[\s\S]*smartphone over the face/i);
  assert.match(submitted, /one NEW fictional adult Thai female fashion model WEARING/i);
  assert.match(submitted, /natural dark jet-black hair[\s\S]*No blonde, golden, honey-blonde/i);
  assert.match(submitted, /FASHION SELFIE PRESENTER:/);
  assert.match(submitted, /different hairstyle, hair color, body appearance, and underlying facial identity/i);
  assert.match(submitted, /gorgeous, scenic, photogenic new location[\s\S]*visibly different from the reference photo's background/i);
  assert.match(submitted, /CAMERA DISTANCE LOCK[\s\S]*NEVER shoot too close[\s\S]*waist-up/i);
  assert.match(submitted, /META SELFIE LOCATION PRIORITY:[\s\S]*gorgeous, photogenic, clearly recognizable location/i);
  assert.match(submitted, /uploaded image supplies ONLY the garment design:[\s\S]*exact type, silhouette, fabric, cut, colors, pattern, print/i);
  assert.doesNotMatch(submitted, /PRODUCT-ONLY MANDATE|META SALES SHOT PRIORITY|PRESENTER DELIVERY: Speak/);
});

test('Meta Fashion Selfie clamps close-up and medium shots to at least half-body and uses scenic locations', async () => {
  for (const cameraFraming of ['close_up', 'medium_shot', 'half_body', 'Auto']) {
    for (const metaMultiScene of [true, false]) {
      const stylePrompt = buildVideoPrompt(
        { name: 'เสื้อเชิ้ตลินินแขนยาว', category: 'แฟชั่น' },
        { ...getDefaultSettings(), videoStyle: 'fashion-selfie', cameraFraming, generationProvider: 'meta-ai', videoDuration: 10, metaMultiScene, audioMode: 'music_only' }
      );
      let submitted;
      const halt = new Error('captured prompt');
      const generate = load('generate', '\n  async function newChat', {
        report: async () => {}, upload: async () => {}, responseMedia: () => [],
        document: { querySelectorAll: () => [] },
        prepareMetaVideoPrompt, metaLocationDirection,
        enterPrompt: async prompt => { submitted = prompt; throw halt; },
      });
      await assert.rejects(generate('video', stylePrompt, []), halt);
      assert.match(submitted, /CAMERA DISTANCE LOCK[\s\S]*(?:half-body|full-body)[\s\S]*NEVER a tight close-up/i, `${cameraFraming} multi=${metaMultiScene}`);
      assert.match(submitted, /META FASHION SELFIE CAMERA DISTANCE LOCK[\s\S]*AT LEAST half-body/i, `${cameraFraming} multi=${metaMultiScene}`);
      assert.match(submitted, /META SELFIE LOCATION PRIORITY:[\s\S]*(?:garden cafe terrace|boutique resort veranda|Parisian-style architectural atrium|botanical glasshouse conservatory|rooftop garden terrace|Mediterranean sunlit villa courtyard|designer cafe courtyard|luxury hotel lobby atrium)/i, `${cameraFraming} multi=${metaMultiScene}`);
      assert.match(submitted, /META FASHION SELFIE SCENIC LOCATION LOCK/i, `${cameraFraming} multi=${metaMultiScene}`);
      assert.doesNotMatch(submitted, /framed from the chest or shoulders upward|framed from the top of the head to mid-torso/i, `${cameraFraming} should never be closer than half-body`);
    }
  }
});

test('Meta Fashion Selfie image changes the person and setting while keeping the garment', async () => {
  const stylePrompt = buildImagePrompt(
    { name: 'เสื้อโปโลถัก', category: 'แฟชั่น' },
    { ...getDefaultSettings(), videoStyle: 'fashion-selfie', generationProvider: 'meta-ai' }
  );
  let submitted;
  const halt = new Error('captured prompt');
  const generate = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: { querySelectorAll: () => [] },
    prepareMetaVideoPrompt, metaLocationDirection,
    enterPrompt: async prompt => { submitted = prompt; throw halt; },
  });
  await assert.rejects(generate('image', stylePrompt, []), halt);
  assert.match(submitted, /FASHION SELFIE IMAGE PRIORITY:[\s\S]*different hairstyle, hair color, body appearance, and underlying facial identity/i);
  assert.match(submitted, /one new fictional adult Thai female fashion model wearing/i);
  assert.match(submitted, /natural dark jet-black hair[\s\S]*No blonde, golden, honey-blonde/i);
  assert.match(submitted, /gorgeous, scenic, photogenic new location and background[\s\S]*visibly different from the reference photo; copy only the garment/i);
  assert.match(submitted, /CAMERA DISTANCE LOCK[\s\S]*at minimum a spacious waist-up half-body shot/i);
  assert.match(submitted, /META SELFIE LOCATION PRIORITY:/i);
});

test('Meta still honors an explicit product-only presenter', async () => {
  const stylePrompt = buildVideoPrompt(
    { name: 'แก้วน้ำ', category: 'ของใช้' },
    { ...getDefaultSettings(), videoStyle: 'review', presenter: 'none', generationProvider: 'meta-ai', videoDuration: 10 }
  );
  let submitted;
  const halt = new Error('captured prompt');
  const generate = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: { querySelectorAll: () => [] },
    prepareMetaVideoPrompt, metaLocationDirection,
    enterPrompt: async prompt => { submitted = prompt; throw halt; },
  });
  await assert.rejects(generate('video', stylePrompt, []), halt);
  assert.match(submitted, /PRODUCT-ONLY MANDATE/);
});

test('Meta keeps the selected living room in every scene', () => {
  const prompt = "SELECTED BACKGROUND LOCATION LOCK: Use exactly the user's selected Modern Living Room background. Do not replace it.\nLocation setting: Place the product in a brand new, realistic Modern Living Room background location.";
  assert.match(metaLocationDirection(prompt), /Every scene.*Modern Living Room/);
  assert.match(metaLocationDirection(prompt), /Show enough room context/);
  const imageDirection = metaLocationDirection(prompt, 'image');
  assert.match(imageDirection, /sofa, coffee table, textured rug/);
  assert.match(imageDirection, /replace its original background, people, signage/);
});

test('temporary Meta error is retryable but try again later is not', () => {
  assert.equal(failure('Something went wrong. Please try again.').retryable, true);
  assert.equal(failure('Please try again later').retryable, false);
});

test('generation retries once in a new chat with the same prompt and references', async () => {
  const references = ['data:image/png;base64,reference'];
  const events = [];
  let attempts = 0;
  const retry = load('generateWithRetry', '\n  async function run', {
    generate: async (...args) => {
      events.push(args);
      if (++attempts === 1) throw failure('Something went wrong. Please try again.');
      return 'video-result';
    },
    check: () => {}, report: async stage => events.push(stage),
    pause: async () => {}, newChat: async () => events.push('new-chat'),
  });
  assert.equal(await retry('video','prompt',references), 'video-result');
  assert.deepEqual(events, [['video','prompt',references,1], 'retrying-video', 'new-chat', ['video','prompt',references,1]]);
});

test('Meta requests three parts and waits for the joined video instead of returning a 10s preview', async () => {
  const preview = { element: { readyState: 4, duration: 10 }, url: 'blob:preview' };
  // This is how the live export appeared when Chrome could not play its codec.
  const joined = { element: { readyState: 0, duration: NaN }, url: 'https://cdn.fbsbx.com/test.mp4' };
  const response = { innerText: 'Rendering your video' };
  let submitted = '';
  let polls = 0;
  const requested = [];
  const generate = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {},
    responseMedia: () => submitted ? (polls++ === 0 ? [preview] : [preview, joined]) : [],
    prepareMetaVideoPrompt, metaLocationDirection, multipartVideoDirection, selectThinkingMode: async () => {},
    document: { querySelectorAll: selector => submitted && selector.includes('Meta AI response') ? [response] : [] },
    enterPrompt: async text => { submitted = text; },
    waitFor: async find => await find() || await find() || assert.fail('expected the joined video'),
    generationFailure: failure,
    check: () => {},
    chrome: { runtime: { sendMessage: async message => { requested.push(message); return { ok: true, videoUrl: 'joined-video' }; } } },
  });
  assert.equal(await generate('video', 'Product video', [], 3), 'joined-video');
  assert.deepEqual(requested, [{ type: 'META_FETCH_JOINED_VIDEO', payload: { url: joined.url, duration: 30 } }]);
  assert.match(submitted, /exactly 3 distinct consecutive 10-second parts/);
  assert.match(submitted, /Part 3: 20–30s/);
  assert.match(submitted, /ONE downloadable 30-second vertical 9:16 MP4/);
});

test('retry stops after two failures and does not retry quota or cancellation', async () => {
  for (const [error, stopped, expected] of [
    [failure('Something went wrong. Please try again.'), false, 2],
    [failure('You reached your limit.'), false, 1],
    [failure('Something went wrong. Please try again.'), true, 1],
  ]) {
    let attempts = 0;
    const retry = load('generateWithRetry', '\n  async function run', {
      generate: async () => {attempts++; throw error;},
      check: () => {if (stopped) throw Error('Meta AI generation stopped');},
      report: async () => {}, pause: async () => {}, newChat: async () => {},
    });
    await assert.rejects(retry('video','prompt',[]), stopped ? /generation stopped/ : error);
    assert.equal(attempts, expected);
  }
});

test('Meta quota, security and account failures are actionable and non-retryable', () => {
  for (const [text, code] of [
    ['The video generation quota is temporarily exhausted right now.', 'META_QUOTA'],
    ['Upgrade to do more. You reached your limit. Get Meta One Core or wait until tomorrow.', 'META_QUOTA'],
    ['Your request was blocked by our security system.', 'META_SECURITY_BLOCK'],
    ['Video generation is not available to you', 'META_UNAVAILABLE'],
  ]) {
    const error = failure(text);
    assert.equal(error.code, code);
    assert.equal(error.retryable, false);
    assert.ok(error.message.includes(text));
  }
  assert.equal(failure('Animating boots in water'), null);
  assert.equal(failure("Here is your 10-second vertical product video."), null);
});

test('home-page submission follows only its new conversation and sends once', async () => {
  const prompt = 'Create a vertical product photo of the reference boots.';
  const location = { pathname: '/' };
  const oldLink = { href: 'https://www.meta.ai/prompt/old', textContent: prompt, click() { throw Error('Old conversation clicked'); } };
  const unrelated = { href: 'https://www.meta.ai/prompt/unrelated', textContent: 'Something else', click() { throw Error('Unrelated conversation clicked'); } };
  let links = [oldLink];
  let message;
  let sends = 0;
  let historyClicks = 0;
  const editor = { textContent: prompt, focus() {}, dispatchEvent() {} };
  const jobLink = { href: 'https://www.meta.ai/prompt/new', textContent: prompt, click() { historyClicks++; location.pathname = '/prompt/new'; message = {textContent:prompt}; } };
  const enter = load('enterPrompt', '\n  const mediaUrl', {
    conversationLinks: () => links,
    composer: () => editor,
    pause: async () => {},
    DataTransfer: class { setData() {} },
    ClipboardEvent: class {},
    chrome: {runtime:{sendMessage(message) {assert.equal(message.type, 'META_INSERT_TEXT'); return {ok:true};}}},
    button: () => ({send:true}),
    click: async () => {sends++; links = [oldLink, unrelated, jobLink];},
    document: { querySelectorAll: selector => selector.includes('Your message') && message ? [message] : [] },
    location,
    label: element => element.textContent,
    generationFailure: failure,
    waitFor: async find => {for (let i=0;i<5;i++) {const result=find();if(result)return result;} throw Error('Condition never met');},
  });
  await enter(prompt);
  assert.equal(sends, 1);
  assert.equal(historyClicks, 1);
  assert.equal(location.pathname, '/prompt/new');
});

test('enterPrompt never clicks the Thinking/กำลังคิด mode dropdown as Send and falls back to Enter', async () => {
  const prompt = 'Create a vertical fashion selfie video.';
  const location = { pathname: '/' };
  let message;
  const clicked = [];
  const sentMessages = [];
  const editor = { textContent: prompt, focus() {}, dispatchEvent() {} };
  const thinkingBtn = {
    textContent: 'กำลังคิด',
    disabled: false,
    getAttribute: name => ({ 'data-testid': 'composer-mode-dropdown-button', 'aria-haspopup': 'menu', 'aria-label': 'กำลังคิด' }[name] || null),
    closest: () => ({}),
    querySelector: () => ({}),
  };
  const enter = load('enterPrompt', '\n  const mediaUrl', {
    conversationLinks: () => [],
    composer: () => editor,
    visible: () => true,
    pause: async () => {},
    DataTransfer: class { setData() {} },
    ClipboardEvent: class {},
    chrome: {
      runtime: {
        sendMessage(msg) {
          sentMessages.push(msg.type);
          if (msg.type === 'META_PRESS_ENTER') {
            location.pathname = '/prompt/entered';
            message = { textContent: prompt };
          }
          return { ok: true };
        }
      }
    },
    button: () => null,
    click: async el => { clicked.push(el); },
    document: {
      querySelector: () => null,
      querySelectorAll: selector => {
        if (selector.includes('Your message')) return message ? [message] : [];
        if (selector.includes('button')) return [thinkingBtn];
        return [];
      },
    },
    location,
    label: element => element.getAttribute?.('aria-label') || element.textContent || '',
    generationFailure: failure,
    waitFor: async (find, desc) => {
      const result = await find();
      if (result) return result;
      throw Error(`timed out: ${desc}`);
    },
  });
  await enter(prompt);
  assert.deepEqual(clicked, []);
  assert.deepEqual(sentMessages, ['META_INSERT_TEXT', 'META_PRESS_ENTER']);
  assert.equal(location.pathname, '/prompt/entered');
});

test('selectThinkingMode recognizes Thai กำลังคิด label without timing out', async () => {
  let modeLabel = 'รวดเร็ว';
  const clicks = [];
  const modeButton = {
    getAttribute: () => null,
    get textContent() { return modeLabel; },
  };
  const thinkOption = {
    textContent: 'กำลังคิด',
    getAttribute: () => null,
  };
  const selectThinking = load('selectThinkingMode', '\n  function metaLocationDirection', {
    document: {
      querySelector: sel => {
        if (sel.includes('composer-mode-dropdown-button')) return modeButton;
        if (sel.includes('composer-mode-option-think_hard')) return thinkOption;
        return null;
      },
      querySelectorAll: () => [],
    },
    visible: () => true,
    label: el => el?.textContent || '',
    click: async el => {
      clicks.push(el);
      if (el === thinkOption) modeLabel = 'กำลังคิด';
    },
    waitFor: async (find, desc) => {
      const res = await find();
      if (res) return res;
      throw Error(`timed out: ${desc}`);
    },
  });
  await selectThinking();
  assert.deepEqual(clicks, [modeButton, thinkOption]);
});

test('Meta sales video uses front-facing wide-medium-close shots while images remain single-frame', async () => {
  for (const kind of ['image', 'video']) {
    let submitted;
    const halt = new Error('captured submission');
    const generate = load('generate', '\n  async function newChat', {
      prepareMetaVideoPrompt, metaLocationDirection,
      report: async () => {}, upload: async () => {},
      responseMedia: () => [], document: {querySelectorAll: () => []},
      enterPrompt: async prompt => {submitted = prompt; throw halt;},
    });
    await assert.rejects(generate(kind, 'Original product and audio instructions', []), error => error === halt);
    assert.ok(submitted.includes('Original product and audio instructions'));
    if (kind === 'video') {
      assert.match(submitted, /^Generate an actual VIDEO/);
      assert.match(submitted, /PRESENTER DELIVERY: Speak the Thai review normally on camera/);
      assert.match(submitted, /Do not laugh or add laughter at the end/);
      assert.match(submitted, /visible adult presenter is selected, that presenter speaks the Thai review on camera in their own voice/);
      assert.match(submitted, /correct tones, vowels and final consonants, complete word endings/);
      assert.match(submitted, /voice clearly above music/);
      assert.match(submitted, /three sequential full-frame front-facing scenes/);
      assert.match(submitted, /0–3s WIDE.*3–6s MEDIUM.*6–10s CLOSE/);
      assert.match(submitted, /No oblique or three-quarter angles, orbit, side views, or product rotation/);
      assert.match(submitted, /moving the camera closer, never by enlarging the product/);
      assert.match(submitted, /Keep true scale against hands and body/);
      assert.match(submitted, /Continue one narration smoothly without restarting/);
      assert.match(submitted, /overrides conflicting shot-count and camera directions/);
    } else {
      assert.doesNotMatch(submitted, /META SALES SHOT/);
      assert.match(submitted, /Output a vertical 9:16 image/);
      assert.match(submitted, /create a new fictional Thai presenter with a different face and a calm, natural friendly expression/);
    }
  }
});

test('Meta single-scene video completes speech before the calm final hold', async () => {
  let submitted;
  const halt = new Error('captured submission');
  const generate = load('generate', '\n  async function newChat', {
    prepareMetaVideoPrompt, metaLocationDirection,
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: {querySelectorAll: () => []},
    enterPrompt: async prompt => {submitted = prompt; throw halt;},
  });
  await assert.rejects(generate('video', 'META 10-SECOND SINGLE-SCENE PLAN: one scene', []), error => error === halt);
  assert.match(submitted, /META SINGLE-SCENE PRIORITY:[^\n]*presenter calmly completing the spoken review before the final silent hold/);
  assert.doesNotMatch(submitted, /200g pouch/);
});


test('Meta removes obsolete eight-second scene and orbit instructions without losing product or audio rules', () => {
  const legacy = [
    'MANDATORY VIDEO FORMAT: vertical 9:16 exactly 10 seconds',
    'MANDATORY TWO-SCENE EDIT: Render exactly 2 scenes in 8s',
    'This video must consist of two sequential scenes:',
    '- Scene 1 (Showcase): A 360-degree rotation',
    '- Scene 2 (Detail Zoom): A close-up zoom',
    'Subtle Slow Zoom In; legacy camera movement',
    'RETAIL COFFEE SCALE: 200g compact retail pouch',
    'Preserve product label and colors.',
    'Carry the same sentence across every visual cut, including 2.5s, 5s and 7.5s when present.',
    'Music-only mode: no speech.',
  ].join('\n');
  const cleaned = prepareMetaVideoPrompt(legacy);
  assert.doesNotMatch(cleaned, /8s|360-degree|Scene 1|Scene 2|MANDATORY VIDEO FORMAT|2\.5s/);
  assert.match(cleaned, /RETAIL COFFEE SCALE: 200g/);
  assert.match(cleaned, /Preserve product label and colors/);
  assert.match(cleaned, /Carry the same sentence across every visual cut/);
  assert.match(cleaned, /Music-only mode: no speech/);
});

test('Meta automatically submits ทำใหม่ when Something went wrong occurs', async () => {
  const enteredPrompts = [];
  const reportedStages = [];
  let responseCount = 0;

  const badResponse = { innerText: 'Something went wrong. Please try again.' };
  const goodVideo = { element: { readyState: 4, duration: 10, videoWidth: 720, videoHeight: 1280 }, url: 'blob:video' };

  const generate = load('generate', '\n  async function newChat', {
    waitFor: async find => {
      for (let i = 0; i < 5; i++) {
        const res = await find();
        if (res) return res;
      }
      throw Error('timed out in test');
    },
    prepareMetaVideoPrompt, metaLocationDirection,
    report: async stage => reportedStages.push(stage),
    upload: async () => {},
    responseMedia: () => responseCount >= 2 ? [goodVideo] : [],
    document: {
      querySelectorAll: sel => {
        if (sel.includes('Meta AI response')) {
          if (responseCount === 1) return [badResponse];
          if (responseCount >= 2) return [badResponse, { innerText: 'Here is your video' }];
          return [];
        }
        return [];
      }
    },
    enterPrompt: async text => {
      enteredPrompts.push(text);
      responseCount++;
    },
    blobData: async () => 'data:video/mp4;base64,result',
    fetch: async () => ({ ok: true, blob: async () => ({ type: 'video/mp4' }) }),
    pause: async () => {},
    check: () => {},
    generationFailure: failure,
  });

  const result = await generate('video', 'test prompt', []);
  assert.equal(result, 'data:video/mp4;base64,result');
  assert.ok(enteredPrompts.includes('ทำใหม่'));
  assert.ok(reportedStages.some(s => s.includes('redo-attempt')));
});

test('Meta waits for new response after submitting ทำใหม่ on Thai/English error without throwing on stale failure', async () => {
  const enteredPrompts = [];
  let pollStep = 0;
  let initialSent = false;
  let redoSent = false;

  const thaiBadResponse = { innerText: 'เกิดข้อผิดพลาด โปรดลองอีกครั้ง' };
  const staleErrorAlert = { innerText: 'Something went wrong' };
  const newResponse = { innerText: 'นี่คือวิดีโอของคุณ' };
  const goodVideo = { element: { readyState: 4, duration: 10, videoWidth: 720, videoHeight: 1280 }, url: 'blob:video-fixed' };

  const generate = load('generate', '\n  async function newChat', {
    waitFor: async find => {
      for (let i = 0; i < 8; i++) {
        pollStep = i;
        const res = await find();
        if (res) return res;
      }
      throw Error('timed out in test');
    },
    prepareMetaVideoPrompt, metaLocationDirection,
    report: async () => {},
    upload: async () => {},
    responseMedia: () => (redoSent && pollStep >= 3) ? [goodVideo] : [],
    document: {
      querySelectorAll: sel => {
        if (sel.includes('Meta AI response')) {
          if (!initialSent) return [];
          if (!redoSent) return [thaiBadResponse];
          // Polls 1-2 right after "ทำใหม่": Meta has NOT rendered the new response yet, only the old failed one exists!
          if (pollStep < 3) return [thaiBadResponse];
          return [thaiBadResponse, newResponse];
        }
        if (sel.includes('role="alert"')) {
          return initialSent ? [staleErrorAlert] : [];
        }
        return [];
      }
    },
    enterPrompt: async text => {
      enteredPrompts.push(text);
      if (text === 'ทำใหม่') redoSent = true;
      else initialSent = true;
    },
    blobData: async () => 'data:video/mp4;base64,fixed',
    fetch: async () => ({ ok: true, blob: async () => ({ type: 'video/mp4' }) }),
    pause: async () => {},
    check: () => {},
    generationFailure: failure,
  });

  const result = await generate('video', 'test prompt', []);
  assert.equal(result, 'data:video/mp4;base64,fixed');
  assert.deepEqual(enteredPrompts.filter(p => p === 'ทำใหม่'), ['ทำใหม่']);
});

test('enterPrompt ignores stale error alerts already present on screen when submitting ทำใหม่', async () => {
  const location = { pathname: '/prompt/existing-chat' };
  const oldMsg = { textContent: 'original prompt' };
  const newMsg = { textContent: 'ทำใหม่' };
  const staleAlert = { innerText: 'Something went wrong. Please try again.' };
  let sent = false;
  const editor = { textContent: 'ทำใหม่', focus() {}, click() {}, dispatchEvent() {} };
  const sendBtn = {
    disabled: false,
    getAttribute: name => (name === 'aria-label' ? 'Send' : null)
  };

  const enter = load('enterPrompt', '\n  const mediaUrl', {
    conversationLinks: () => [],
    composer: () => editor,
    visible: () => true,
    pause: async () => {},
    DataTransfer: class { setData() {} },
    ClipboardEvent: class {},
    chrome: { runtime: { sendMessage: () => ({ ok: true }) } },
    button: () => sendBtn,
    click: async () => { sent = true; },
    document: {
      querySelector: () => null,
      querySelectorAll: sel => {
        if (sel.includes('Your message')) return sent ? [oldMsg, newMsg] : [oldMsg];
        if (sel.includes('role="alert"')) return [staleAlert];
        return [];
      }
    },
    location,
    label: el => el.getAttribute?.('aria-label') || el.textContent || '',
    generationFailure: failure,
    waitFor: async find => {
      for (let i = 0; i < 4; i++) {
        const res = await find();
        if (res) return res;
      }
      throw Error('Condition never met');
    }
  });

  await enter('ทำใหม่');
  assert.equal(sent, true);
});

test('newChat never reloads location.href on first-load home page even with composer placeholder or Thai UI', async () => {
  let reloaded = false;
  const location = {
    pathname: '/',
    get href() { return 'https://www.meta.ai/'; },
    set href(_val) { reloaded = true; }
  };
  const editorWithPlaceholder = { textContent: 'ถามอะไรก็ได้' };
  const newChat = load('newChat', '\n  async function generateWithRetry', {
    waitFor: async find => await find(),
    composer: () => editorWithPlaceholder,
    document: {
      querySelector: sel => sel.includes('Conversation messages') ? {} : null,
      querySelectorAll: () => []
    },
    location,
    visible: () => true,
    label: el => el.textContent || '',
    button: () => null,
    click: async () => { throw Error('should not click New chat when already on clean home page'); },
    pause: async () => {},
  });

  await newChat();
  assert.equal(reloaded, false);
});

test('newChat clicks Thai แชทใหม่ button when starting from an existing conversation without hard reload', async () => {
  let reloaded = false;
  let clickedEl = null;
  const location = {
    pathname: '/prompt/previous-chat',
    get href() { return `https://www.meta.ai${this.pathname}`; },
    set href(_val) { reloaded = true; }
  };
  const thaiNewChatBtn = { textContent: 'แชทใหม่', disabled: false, getAttribute: () => 'แชทใหม่' };
  const newChat = load('newChat', '\n  async function generateWithRetry', {
    waitFor: async find => await find(),
    composer: () => ({ textContent: '' }),
    document: {
      querySelector: () => location.pathname === '/' ? null : {},
      querySelectorAll: sel => sel.includes('button') ? [thaiNewChatBtn] : []
    },
    location,
    visible: () => true,
    label: el => el.getAttribute?.('aria-label') || el.textContent || '',
    button: () => null,
    click: async el => { clickedEl = el; location.pathname = '/'; },
    pause: async () => {},
  });

  await newChat();
  assert.equal(clickedEl, thaiNewChatBtn);
  assert.equal(reloaded, false);
});

test('Meta phone case video and image prompts inject zero Apple logo mandate into direction', async () => {
  let submittedVideo;
  let submittedImage;
  const halt = new Error('captured prompt');
  const generate = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: { querySelectorAll: () => [] },
    prepareMetaVideoPrompt: prompt => prompt, metaLocationDirection: () => '',
    enterPrompt: async prompt => {
      if (!submittedVideo) {
        submittedVideo = prompt;
      } else {
        submittedImage = prompt;
      }
      throw halt;
    },
  });

  await assert.rejects(generate('video', 'รีวิว เคสไอโฟน 16 Pro Max ลายการ์ตูนหมี', []), halt);
  assert.match(submittedVideo, /META PHONE CASE ZERO APPLE LOGO MANDATE/);
  assert.match(submittedVideo, /Apple logo/);
  assert.match(submittedVideo, /generic and 100% unbranded/);

  await assert.rejects(generate('image', 'Product: เคสโทรศัพท์ ลายแมว', []), halt);
  assert.match(submittedImage, /META PHONE CASE ZERO APPLE LOGO MANDATE/);
  assert.match(submittedImage, /Apple logo/);
});

test('Meta video mandates face replacement and new location non-matching reference image', async () => {
  let submitted;
  const halt = new Error('captured prompt');
  const generate = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: { querySelectorAll: () => [] },
    prepareMetaVideoPrompt: prompt => prompt,
    metaLocationDirection,
    enterPrompt: async prompt => { submitted = prompt; throw halt; },
  });

  await assert.rejects(generate('video', 'รีวิว เสื้อผ้าแฟชั่น ผู้หญิง', []), halt);
  assert.match(submitted, /FACE & LOCATION REPLACEMENT \(CRITICAL\)/);
  assert.match(submitted, /completely different face and hairstyle from any person in the reference photo/);
  assert.match(submitted, /never copy, clone, animate, or resemble the source person's face/);
  assert.match(submitted, /setting must also be a completely new location/);
  assert.match(submitted, /never copy, clone, or reuse the background scene, room, or location from the reference photo/);
  assert.match(submitted, /completely discard and replace its original background, room, setting, and location/);
});

test('Meta video casts plus-size model when clothing is for plus-size/curvy wearer', async () => {
  let submitted;
  const halt = new Error('captured prompt');
  const generate = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: { querySelectorAll: () => [] },
    prepareMetaVideoPrompt: prompt => prompt,
    metaLocationDirection,
    enterPrompt: async prompt => { submitted = prompt; throw halt; },
  });

  await assert.rejects(generate('video', 'รีวิว เดรสสาวอวบ ไซส์ใหญ่ 4XL', []), halt);
  assert.match(submitted, /^Generate an actual VIDEO/);
  assert.match(submitted, /PLUS-SIZE BODY: Model must have a realistic plus-size \/ curvy body proportion/);
});


test('Meta candid-activity mode shows real-life use without camera eye contact or on-screen speech', async () => {
  for (const metaMultiScene of [true, false]) {
    let submitted;
    const halt = new Error('captured prompt');
    const generate = load('generate', '\n  async function newChat', {
      report: async () => {}, upload: async () => {}, responseMedia: () => [],
      document: { querySelectorAll: () => [] },
      prepareMetaVideoPrompt, metaLocationDirection,
      enterPrompt: async prompt => { submitted = prompt; throw halt; },
    });
    const prompt = buildVideoPrompt(
      { name: 'แก้วเก็บความเย็นสแตนเลส 750ml', category: 'ของใช้ในบ้าน' },
      { ...getDefaultSettings(), videoStyle: 'candid-activity', presenter: 'woman', generationProvider: 'meta-ai', videoDuration: 10, metaMultiScene, audioMode: 'voiceover' }
    );
    await assert.rejects(generate('video', prompt, []), halt);
    assert.match(submitted, /CANDID REAL-LIFE ACTIVITY MANDATE[\s\S]*NEVER look into the camera[\s\S]*NEVER speak on camera/i);
    assert.match(submitted, /META MANDATORY THAI VOICEOVER LOCK[\s\S]*OFF-SCREEN NATIVE THAI VOICEOVER[\s\S]*DO NOT output a music-only video[\s\S]*100% in natural THAI ONLY/i);
    assert.match(submitted, /CANDID ACTIVITY OFF-SCREEN VOICEOVER PRESENTER[\s\S]*NO eye contact with the camera[\s\S]*OFF-SCREEN NATIVE THAI VOICEOVER/i);
    assert.match(submitted, metaMultiScene ? /three clean candid cuts/i : /one continuous 10-second candid third-person shot/i);
    assert.doesNotMatch(submitted, /META SALES SHOT PRIORITY|PRESENTER DELIVERY: Speak|speaks the Thai review on camera in their own voice|META AUDIO LOCK — INSTRUMENTAL MUSIC ONLY/);
  }
});

test('Meta promo-banner lifts both promotionText and clipText to top priority and allows explicit banner overlay in no-price rule', async () => {
  let submitted;
  const halt = new Error('captured prompt');
  const generate = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: { querySelectorAll: () => [] },
    prepareMetaVideoPrompt, metaLocationDirection,
    enterPrompt: async prompt => { submitted = prompt; throw halt; },
  });
  const prompt = buildVideoPrompt(
    { name: 'เสื้อกันแดดตกปลาแขนยาวมีฮู้ด', category: 'แฟชั่น' },
    {
      ...getDefaultSettings(),
      videoStyle: 'candid-activity',
      presenter: 'man',
      generationProvider: 'meta-ai',
      videoDuration: 10,
      textEnabled: 'true',
      textStyleFont: 'promo-banner',
      promotionText: 'ลด 60%',
      clipText: 'ลุยแดดจัด เย็นสบายทั้งวัน',
    }
  );
  await assert.rejects(generate('video', prompt, []), halt);
  assert.match(submitted, /META ON-SCREEN THAI TEXT OVERLAY PRIORITY[\s\S]*RED-BLACK PROMO BANNER GRAPHIC DESIGN[\s\S]*ลด 60%[\s\S]*ลุยแดดจัด เย็นสบายทั้งวัน/);
  assert.match(submitted, /EXCEPTION FOR EXPLICIT USER BANNER OVERLAY ONLY[\s\S]*STILL NEVER speak any price, baht, or discount in audio/);
});

test('Meta lifts enabled Thai text overlays to the opening prompt across styles and omits them when disabled', async () => {
  for (const videoStyle of ['fashion-selfie', 'candid-activity', 'fashion-hanger-presenter', 'testimonial']) {
    for (const clipText of ['ผ้านุ่ม ใส่สบายมาก', '']) {
      let submittedEnabled;
      let submittedDisabled;
      const halt = new Error('captured prompt');
      const generate = load('generate', '\n  async function newChat', {
        report: async () => {}, upload: async () => {}, responseMedia: () => [],
        document: { querySelectorAll: () => [] },
        prepareMetaVideoPrompt, metaLocationDirection,
        enterPrompt: async prompt => {
          if (!submittedEnabled) submittedEnabled = prompt;
          else submittedDisabled = prompt;
          throw halt;
        },
      });
      const enabledPrompt = buildVideoPrompt(
        { name: 'เสื้อเชิ้ตลินินแขนยาว', category: 'แฟชั่น' },
        { ...getDefaultSettings(), videoStyle, presenter: 'woman', generationProvider: 'meta-ai', videoDuration: 10, textEnabled: 'true', clipText, textPosition: 'Top third', textStyleFont: 'bold-modern' }
      );
      const disabledPrompt = buildVideoPrompt(
        { name: 'เสื้อเชิ้ตลินินแขนยาว', category: 'แฟชั่น' },
        { ...getDefaultSettings(), videoStyle, presenter: 'woman', generationProvider: 'meta-ai', videoDuration: 10, textEnabled: 'false', clipText: 'ไม่ควรแสดง' }
      );
      await assert.rejects(generate('video', enabledPrompt, []), halt);
      await assert.rejects(generate('video', disabledPrompt, []), halt);
      assert.match(submittedEnabled, /META ON-SCREEN THAI TEXT OVERLAY PRIORITY/, `${videoStyle} clipText=${clipText}`);
      if (clipText) {
        assert.match(submittedEnabled, /META ON-SCREEN THAI TEXT OVERLAY PRIORITY[\s\S]*ผ้านุ่ม ใส่สบายมาก/, `${videoStyle}`);
      } else {
        assert.match(submittedEnabled, /META ON-SCREEN THAI TEXT OVERLAY PRIORITY[\s\S]*ONE short, catchy Thai text overlay/i, `${videoStyle}`);
      }
      assert.doesNotMatch(submittedEnabled, /no text,|or added text\.|do not add[^.\n]*or on-screen text/i, `${videoStyle} should not contradict enabled text`);
      assert.doesNotMatch(submittedDisabled, /META ON-SCREEN THAI TEXT OVERLAY PRIORITY|MANDATORY ON-SCREEN THAI TEXT OVERLAY/, `${videoStyle} disabled`);
    }
  }
});

test('Meta enforces mandatory Thai voiceover when voiceover is selected and music-only when music_only is selected', async () => {
  for (const videoStyle of ['fashion-selfie', 'candid-activity', 'hands-only']) {
    let submittedVoiceover;
    let submittedMusic;
    const halt = new Error('captured prompt');
    const generate = load('generate', '\n  async function newChat', {
      report: async () => {}, upload: async () => {}, responseMedia: () => [],
      document: { querySelectorAll: () => [] },
      prepareMetaVideoPrompt, metaLocationDirection,
      enterPrompt: async prompt => {
        if (!submittedVoiceover) submittedVoiceover = prompt;
        else submittedMusic = prompt;
        throw halt;
      },
    });
    const voicePrompt = buildVideoPrompt(
      { name: 'เสื้อเชิ้ตลินินแขนยาว', category: 'แฟชั่น' },
      { ...getDefaultSettings(), videoStyle, presenter: videoStyle === 'hands-only' ? 'hands_only' : 'woman', generationProvider: 'meta-ai', videoDuration: 10, audioMode: 'voiceover' }
    );
    const musicPrompt = buildVideoPrompt(
      { name: 'เสื้อเชิ้ตลินินแขนยาว', category: 'แฟชั่น' },
      { ...getDefaultSettings(), videoStyle, presenter: videoStyle === 'hands-only' ? 'hands_only' : 'woman', generationProvider: 'meta-ai', videoDuration: 10, audioMode: 'music_only' }
    );
    await assert.rejects(generate('video', voicePrompt, []), halt);
    await assert.rejects(generate('video', musicPrompt, []), halt);
    assert.match(submittedVoiceover, /META MANDATORY THAI VOICEOVER LOCK[\s\S]*ห้ามใส่แต่เพลง ห้ามพูดภาษาอังกฤษ ห้ามเงียบ[\s\S]*"ตัวนี้[^"]+"/, `${videoStyle} voiceover`);
    assert.doesNotMatch(submittedVoiceover, /META AUDIO LOCK — INSTRUMENTAL MUSIC ONLY|if narration is needed/i, `${videoStyle} voiceover`);
    assert.match(submittedMusic, /META AUDIO LOCK — INSTRUMENTAL MUSIC ONLY/, `${videoStyle} music_only`);
    assert.doesNotMatch(submittedMusic, /META MANDATORY THAI VOICEOVER LOCK/, `${videoStyle} music_only`);
  }
});

test('Meta hands-only prompts never call for an on-screen presenter', async () => {
  let submitted;
  const halt = new Error('captured prompt');
  const generate = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: { querySelectorAll: () => [] },
    prepareMetaVideoPrompt, metaLocationDirection,
    enterPrompt: async prompt => { submitted = prompt; throw halt; },
  });
  for (const metaMultiScene of [true, false]) {
    const prompt = buildVideoPrompt(
      { name: 'Clear phone case', category: 'Phone accessories' },
      { ...getDefaultSettings(), videoStyle: 'hands-only', generationProvider: 'meta-ai', videoDuration: 10, metaMultiScene }
    );
    await assert.rejects(generate('video', prompt, []), halt);
    assert.match(submitted, /HANDS-ONLY MANDATE/);
    assert.match(submitted, /META PHONE CASE ZERO APPLE LOGO MANDATE/);
    assert.match(submitted, metaMultiScene ? /0–3s WIDE/ : /one continuous/);
    assert.doesNotMatch(submitted, /META PRESENTER AGE|PRESENTER DELIVERY:|with the presenter|presenter movement|newly generated presenter/);
  }
});

test('Meta video and image prompts enforce strict no-price mandate and strip price text from metadata across modes', async () => {
  const pricedProduct = {
    name: 'เสื้อยืดผ้าฝ้าย ราคา 199 บาท ลดราคา 50%',
    originalName: 'เสื้อยืดผ้าฝ้าย ราคา 199 บาท ฿199 ลดราคา 50%',
    price: 199,
    category: 'แฟชั่น',
    highlights: '• เน้นจุดเด่นหลัก ราคา และประโยชน์ที่ลูกค้าจะได้รับ\n• ผ้านุ่ม ใส่สบาย ฿199 ราคาเบาๆ หลักร้อย',
    hooks: ['ราคาเบาๆ หลักร้อยต้องมี', 'ผ้านุ่มใส่สบายทุกวัน'],
  };
  const modes = [
    { label: 'default presenter', settings: { videoStyle: 'review', presenter: 'woman', metaMultiScene: true } },
    { label: 'single-scene presenter', settings: { videoStyle: 'review', presenter: 'woman', metaMultiScene: false } },
    { label: 'fashion-selfie', settings: { videoStyle: 'fashion-selfie', presenter: 'woman', metaMultiScene: true } },
    { label: 'candid-activity', settings: { videoStyle: 'candid-activity', presenter: 'woman', metaMultiScene: true } },
    { label: 'fashion-hanger', settings: { videoStyle: 'fashion-hanger-presenter', presenter: 'woman', metaMultiScene: true } },
    { label: 'hands-only', settings: { videoStyle: 'hands-only', presenter: 'hands_only', metaMultiScene: true } },
    { label: 'product-only', settings: { videoStyle: 'review', presenter: 'none', metaMultiScene: true } },
    { label: 'still-motion', settings: { videoStyle: 'still-motion', presenter: 'none', metaMultiScene: false } },
  ];

  for (const mode of modes) {
    let submitted;
    const halt = new Error('captured prompt');
    const generate = load('generate', '\n  async function newChat', {
      report: async () => {}, upload: async () => {}, responseMedia: () => [],
      document: { querySelectorAll: () => [] },
      prepareMetaVideoPrompt, metaLocationDirection, multipartVideoDirection,
      enterPrompt: async prompt => { submitted = prompt; throw halt; },
    });
    const prompt = buildVideoPrompt(pricedProduct, {
      ...getDefaultSettings(),
      generationProvider: 'meta-ai',
      videoDuration: 10,
      audioMode: 'voiceover',
      ...mode.settings,
    });
    await assert.rejects(generate('video', prompt, []), halt);
    assert.match(submitted, /META STRICT NO-PRICE MANDATE \(ห้ามบอกราคาเด็ดขาด — HIGHEST PRIORITY\)/, mode.label);
    assert.match(submitted, /META 10-SECOND SPEECH OVERRIDE:[^\n]*never mention, guess, or read any price/i, mode.label);
    assert.doesNotMatch(submitted, /199|฿199|ราคาเบาๆ หลักร้อยต้องมี/, `${mode.label} leaked price into prompt`);
  }

  // Image prompt also gets Meta no-price mandate and strips price from product title
  let submittedImage;
  const haltImg = new Error('captured image prompt');
  const generateImg = load('generate', '\n  async function newChat', {
    report: async () => {}, upload: async () => {}, responseMedia: () => [],
    document: { querySelectorAll: () => [] },
    prepareMetaVideoPrompt, metaLocationDirection,
    enterPrompt: async prompt => { submittedImage = prompt; throw haltImg; },
  });
  const imgPrompt = buildImagePrompt(pricedProduct, { ...getDefaultSettings(), generationProvider: 'meta-ai' });
  await assert.rejects(generateImg('image', imgPrompt, []), haltImg);
  assert.match(submittedImage, /META STRICT NO-PRICE MANDATE \(ห้ามแสดงราคาเด็ดขาด\)/);
  assert.doesNotMatch(submittedImage, /199|฿199/);

  // Multipart Meta prompt also enforces no-price rule
  assert.match(multipartVideoDirection(3), /Never speak, guess, read, or display any price/);
});
