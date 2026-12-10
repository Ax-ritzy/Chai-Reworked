const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createDomSandbox } = require('./helpers/domSandbox');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function listJsFiles(relDir) {
  const dir = path.join(ROOT, relDir);
  return fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => path.join(relDir, f));
}

describe('Frontend static, syntax, asset, and CSS integrity', () => {
  it('all public/js/*.js files parse cleanly without syntax errors', () => {
    const files = listJsFiles('public/js');
    assert.ok(files.length >= 6, 'Expected at least 6 files in public/js');
    for (const rel of files) {
      const code = readRepoFile(rel);
      assert.doesNotThrow(() => new vm.Script(code, { filename: rel }), `Syntax error in ${rel}`);
    }
  });

  it('inline <script> blocks in index.html, shop.html, and chai-lounge.html parse cleanly', () => {
    for (const htmlFile of ['index.html', 'shop.html', 'chai-lounge.html']) {
      const html = readRepoFile(htmlFile);
      const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
      for (const m of inlineScripts) {
        assert.doesNotThrow(
          () => new vm.Script(m[1], { filename: `${htmlFile}#inline` }),
          `Inline script syntax error in ${htmlFile}`
        );
      }
    }
  });

  it('all local src/href assets in index.html, shop.html, and chai-lounge.html exist on disk', () => {
    for (const htmlFile of ['index.html', 'shop.html', 'chai-lounge.html']) {
      const html = readRepoFile(htmlFile);
      const refs = [...html.matchAll(/(?:src|href)=["']([^"']+)["']/gi)].map((m) => m[1]);
      for (const ref of refs) {
        if (
          !ref ||
          ref.startsWith('#') ||
          ref.startsWith('http://') ||
          ref.startsWith('https://') ||
          ref.startsWith('mailto:') ||
          ref.startsWith('data:')
        ) {
          continue;
        }
        const cleanRef = ref.split('#')[0].split('?')[0];
        if (!cleanRef) continue;
        const target = path.join(ROOT, cleanRef);
        assert.ok(fs.existsSync(target), `Missing asset referenced in ${htmlFile}: ${ref}`);
      }
    }
  });

  it('index.html contains all critical DOM IDs expected by JS modules and has no duplicate IDs', () => {
    const html = readRepoFile('index.html');
    const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]);
    const counts = new Map();
    for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
    const duplicates = [...counts.entries()].filter(([, c]) => c > 1).map(([id]) => id);
    assert.deepEqual(duplicates, [], `Duplicate IDs in index.html: ${duplicates.join(', ')}`);

    const requiredIds = [
      'themeColorMeta', 'themeLabel', 'mobileThemeLabel', 'heroPortrait',
      'navToggle', 'mobileDrawer', 'chaiToast', 'copyInviteBtn', 'navIndex', 'navBubble',
      'navAuth', 'mobileNavAuth', 'authModal', 'authClose', 'authStatus', 'discordLogin',
      'payModal', 'modalItem', 'modalPrice', 'modalClose', 'modalUpiRow', 'upiHandleText',
      'proofBox', 'proofDropLabel', 'proofFile', 'proofFileName', 'proofPreviewWrap',
      'proofPreviewImg', 'proofSend', 'proofSliderFill', 'proofSliderLabel', 'proofSliderKnob',
      'proofStatus', 'stepPay', 'stepProof',
      'statOnline', 'statMembers', 'heroLiveCount', 'roleGroups', 'memberSearch',
      'vcLiveGrid', 'vcLiveSummary', 'chaiRitual', 'ritualVideoStage', 'ritualVideo',
      'replayRitualBtn', 'footerReplayRitualBtn', 'shopGrid', 'brewTitle', 'brewNote',
      'brewReadoutMain', 'vinylToggle', 'vinylState',
    ];
    for (const reqId of requiredIds) {
      assert.ok(counts.has(reqId), `Missing required element #${reqId} in index.html`);
    }

    const legacyHtml = readRepoFile('chai-lounge.html');
    const legacyIds = [...legacyHtml.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]);
    const legacyCounts = new Map();
    for (const id of legacyIds) legacyCounts.set(id, (legacyCounts.get(id) || 0) + 1);
    const legacyDupes = [...legacyCounts.entries()].filter(([, c]) => c > 1).map(([id]) => id);
    assert.deepEqual(legacyDupes, [], `Duplicate IDs in chai-lounge.html: ${legacyDupes.join(', ')}`);
    for (const reqId of ['pomoDisplay', 'pomoToggle', 'pomoReset', 'navAuth', 'payModal', 'authModal', 'roleGroups']) {
      assert.ok(legacyCounts.has(reqId), `Missing required element #${reqId} in chai-lounge.html`);
    }
  });

  it('shop.html redirects cleanly to index.html#shop and shop buttons define required metadata', () => {
    const shopHtml = readRepoFile('shop.html');
    assert.match(shopHtml, /index\.html#shop/);

    const indexHtml = readRepoFile('index.html');
    const buyBtns = [...indexHtml.matchAll(/<button[^>]*class="[^"]*\bbuy-btn\b[^"]*"[^>]*>/g)].map((m) => m[0]);
    assert.equal(buyBtns.length, 3, 'Expected 3 shop tier buy buttons in index.html');
    for (const tag of buyBtns) {
      assert.match(tag, /data-item-id="[^"]+"/);
      assert.match(tag, /data-item="[^"]+"/);
      assert.match(tag, /data-price="[^"]+"/);
    }
  });

  it('CSS files have balanced braces and tokens.css defines dark and milk themes', () => {
    const cssFiles = fs.readdirSync(path.join(ROOT, 'public/styles')).filter((f) => f.endsWith('.css'));
    assert.ok(cssFiles.includes('tokens.css'));
    assert.ok(cssFiles.includes('lounge.css'));
    assert.ok(cssFiles.includes('ritual.css'));

    for (const f of cssFiles) {
      const raw = readRepoFile(path.join('public/styles', f))
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""');
      let depth = 0;
      for (const ch of raw) {
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        assert.ok(depth >= 0, `Unmatched closing brace in public/styles/${f}`);
      }
      assert.equal(depth, 0, `Unclosed brace in public/styles/${f}`);
    }

    const tokens = readRepoFile('public/styles/tokens.css');
    assert.match(tokens, /:root\[data-theme="dark"\]/);
    assert.match(tokens, /:root\[data-theme="milk"\]/);

    // Legacy page CSS integrity (#14 item #5)
    assert.ok(cssFiles.includes('legacy-lounge.css'), 'public/styles/legacy-lounge.css must exist');
    const legacyHtml = readRepoFile('chai-lounge.html');
    assert.match(legacyHtml, /public\/styles\/legacy-lounge\.css/);
    const legacyCss = readRepoFile('public/styles/legacy-lounge.css');
    for (const sel of ['.hero', '.discord-console', '.ticker-band', '.bento-grid', '.shop-spotlight', '.shop-subgrid', '.proof-box']) {
      assert.ok(legacyCss.includes(sel), `legacy-lounge.css should style ${sel}`);
    }

    // View Transitions overlay must not block rapid clicks (#20)
    for (const cssFile of ['public/styles/lounge.css', 'public/styles/base.css']) {
      const css = readRepoFile(cssFile);
      assert.match(
        css,
        /::view-transition[\s\S]*?::view-transition-new\(root\)\s*\{[^}]*pointer-events:\s*none/i,
        `${cssFile} must set pointer-events: none on ::view-transition pseudo-elements`
      );
    }
  });
});

describe('Frontend JS behavior in simulated DOM', () => {
  it('theme.js applies initial theme, toggles dark <-> milk, updates hero image, meta, labels, and aria state', () => {
    const sb = createDomSandbox({ localStorageData: { chai_theme: 'milk' }, reducedMotion: true });
    try {
      const meta = sb.addEl('meta', { id: 'themeColorMeta', content: '#0e0804' }, sb.head);
      const label = sb.addEl('span', { id: 'themeLabel', textContent: 'Black Tea' });
      const mobileLabel = sb.addEl('span', { id: 'mobileThemeLabel', textContent: 'Black Tea' });
      const heroFig = sb.addEl('figure', { id: 'heroPortrait' });
      const heroImg = sb.addEl('img', { src: 'public/assets/hero-kettle.jpg' }, heroFig);
      const switchBtn = sb.addEl('button', { class: 'brew-toggle', type: 'button', 'aria-pressed': 'false' });

      const toasts = [];
      sb.window.chaiToast = (msg) => toasts.push(msg);

      sb.runScript('public/js/theme.js');
      sb.emitDoc('DOMContentLoaded');

      assert.equal(sb.document.documentElement.getAttribute('data-theme'), 'milk');
      assert.equal(meta.getAttribute('content'), '#ead8bc');
      assert.equal(label.textContent, 'Milk Chai');
      assert.equal(mobileLabel.textContent, 'Milk Chai');
      assert.equal(heroImg.getAttribute('src'), 'public/assets/hero-kettle-light.jpg');
      assert.equal(switchBtn.getAttribute('aria-pressed'), 'true');

      // Toggle back to dark
      switchBtn.click();
      assert.equal(sb.document.documentElement.getAttribute('data-theme'), 'dark');
      assert.equal(meta.getAttribute('content'), '#0e0804');
      assert.equal(label.textContent, 'Black Tea');
      assert.equal(heroImg.getAttribute('src'), 'public/assets/hero-kettle.jpg');
      assert.equal(switchBtn.getAttribute('aria-pressed'), 'false');
      assert.equal(sb.localStorage.getItem('chai_theme'), 'dark');
      assert.ok(toasts.some((t) => /Black Tea/i.test(t)));

      // Toggle back to milk
      switchBtn.click();
      assert.equal(sb.document.documentElement.getAttribute('data-theme'), 'milk');
      assert.equal(sb.localStorage.getItem('chai_theme'), 'milk');
      assert.ok(toasts.some((t) => /Milk Chai/i.test(t)));
    } finally {
      sb.cleanup();
    }
  });

  it('members.js renders roles, escapes XSS, sanitizes avatars/colors, filters by role chip, and normalizes fancy Unicode fonts/homoglyphs', async () => {
    const mockMembersPayload = {
      onlineCount: 6,
      groups: [
        {
          roleId: 'r1',
          roleName: '<script>alert(1)</script> Kettle Keeper',
          color: 'javascript:alert(1)', // malicious color should fall back
          members: [
            { username: '𝐂𝐡𝐚𝐢𝐁𝐨𝐥𝐝', avatar: 'https://cdn.discordapp.com/avatars/1/a.png', status: 'online' },
            { username: '𝕱𝖗𝖆𝖐𝖙𝖚𝖗User', avatar: 'javascript:alert(1)', status: 'idle' },
            { username: 'Café_Éclair', avatar: 'https://cdn.discordapp.com/avatars/2/b.png', status: 'dnd' },
            { username: '<img src=x onerror=alert(1)>', avatar: '', status: 'online' },
            { username: 'ᴄʜᴀɪ_sᴍᴀʟʟ', avatar: '', status: 'online' },
            { username: '🅲🅷🅰🅸_🅑🅞🅧\u200Bαlphа', avatar: '', status: 'online' },
          ],
        },
        {
          roleId: 'r2',
          roleName: 'Night Owls',
          color: '#70df8a',
          members: [
            { username: 'owl_regular', avatar: '', status: 'online' },
          ],
        },
      ],
    };

    const sb = createDomSandbox({
      url: 'http://localhost:3000/',
      fetchImpl: async (url) => {
        if (String(url).includes('discord.com/api/v9/invites')) {
          return { ok: true, status: 200, json: async () => ({ approximate_presence_count: 19, approximate_member_count: 420 }) };
        }
        if (String(url).includes('/api/members')) {
          return { ok: true, status: 200, json: async () => mockMembersPayload };
        }
        if (String(url).includes('/api/voice-channels')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              channels: [{ id: 'vc1', name: 'Sulaimani <VC>', memberCount: 2, userLimit: 5, members: [{ username: 'a', avatar: '', muted: true }] }],
              totalActiveVcs: 1,
              totalInVoice: 2,
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    try {
      sb.addEl('span', { id: 'statOnline', textContent: '…' });
      sb.addEl('span', { id: 'statMembers', textContent: '…' });
      const heroLiveEl = sb.addEl('span', { id: 'heroLiveCount', textContent: '42' });
      const groupsEl = sb.addEl('div', { id: 'roleGroups' });
      const roleFiltersEl = sb.addEl('div', { id: 'roleFilters' });
      const headCountEl = sb.addEl('span', { id: 'onlineHeadCount' });
      const headLabelEl = sb.addEl('span', { id: 'onlineHeadLabel' });
      const searchEl = sb.addEl('input', { id: 'memberSearch', type: 'search' });
      const vcGrid = sb.addEl('div', { id: 'vcLiveGrid' });
      const vcSummary = sb.addEl('span', { id: 'vcLiveSummary' });

      sb.runScript('public/js/members.js');
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(heroLiveEl.textContent, '6', 'index.html #heroLiveCount should use bot online count when bot is online');
      assert.equal(headCountEl.textContent, '6');
      assert.equal(headLabelEl.textContent, 'Online in server');
      assert.ok(!groupsEl.innerHTML.includes('<script>'), 'Role name must be HTML-escaped');
      assert.ok(!groupsEl.innerHTML.includes('<img src=x'), 'Username must be HTML-escaped');
      assert.ok(!groupsEl.innerHTML.includes('javascript:alert'), 'Unsafe avatar URL and color must be blocked');
      assert.match(groupsEl.innerHTML, /#dfab3f/);
      assert.match(roleFiltersEl.innerHTML, /Night Owls/);
      assert.match(vcSummary.textContent, /1 active VC/);
      assert.match(vcGrid.innerHTML, /Sulaimani &lt;VC&gt;/);

      // Search with plain ASCII against Mathematical Bold, Fraktur, diacritics, Small Caps, Squared/Negative Circled, zero-width & Greek/Cyrillic homoglyphs
      assert.equal(typeof sb.window.chaiNormalizeSearch, 'function');
      assert.equal(sb.window.chaiNormalizeSearch('ᴄʜᴀɪ_sᴍᴀʟʟ'), 'chai_small');
      assert.equal(sb.window.chaiNormalizeSearch('🅲🅷🅰🅸_🅑🅞🅧\u200Bαlphа'), 'chai_boxalpha');

      searchEl.dispatchEvent({ type: 'input', target: { value: 'chaibold' } });
      assert.match(groupsEl.innerHTML, /𝐂𝐡𝐚𝐢𝐁𝐨𝐥𝐝/);
      assert.ok(!groupsEl.innerHTML.includes('Café_Éclair'));

      searchEl.dispatchEvent({ type: 'input', target: { value: 'fraktur' } });
      assert.match(groupsEl.innerHTML, /𝕱𝖗𝖆𝖐𝖙𝖚𝖗User/);

      searchEl.dispatchEvent({ type: 'input', target: { value: 'cafe_eclair' } });
      assert.match(groupsEl.innerHTML, /Café_Éclair/);

      searchEl.dispatchEvent({ type: 'input', target: { value: 'chai_small' } });
      assert.match(groupsEl.innerHTML, /ᴄʜᴀɪ_sᴍᴀʟʟ/);

      searchEl.dispatchEvent({ type: 'input', target: { value: 'chai_boxalpha' } });
      assert.match(groupsEl.innerHTML, /🅲🅷🅰🅸_🅑🅞🅧/);

      searchEl.dispatchEvent({ type: 'input', target: { value: 'nonexistent_xyz' } });
      assert.match(groupsEl.innerHTML, /No matching regulars online/);
    } finally {
      sb.cleanup();
    }
  });

  it('shop.js handles auth return hash, logged-out buy guard, order creation, and proof file validation', async () => {
    const calls = [];
    const sb = createDomSandbox({
      url: 'http://localhost:3000/#shop',
      fetchImpl: async (url, opts) => {
        calls.push({ url: String(url), opts });
        if (String(url).endsWith('/api/config')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              payeeName: 'Prajeesh P',
              discordOAuthReady: true,
              prices: { regulars_badge: 9900, vip_voice_access: 14900 },
            }),
          };
        }
        if (String(url).endsWith('/api/visit')) {
          return { ok: true, status: 200, json: async () => ({ ok: true, returning: false }) };
        }
        if (String(url).endsWith('/api/auth/me')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ user: { displayName: 'chai_buyer', discordUserId: '777' } }),
          };
        }
        if (String(url).endsWith('/api/create-order')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ orderId: 'order_test_1', itemName: 'Godlike Regulars Pass', amount: 9900, currency: 'INR' }),
          };
        }
        if (String(url).endsWith('/api/payment-proof')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, verified: true, status: 'proof_submitted', manualReviewRequired: true, roleGranted: false, utr: '123456789012', roleGrantError: null }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    try {
      const payModal = sb.addEl('div', { id: 'payModal', class: 'modal-overlay' });
      const modalItem = sb.addEl('h3', { id: 'modalItem' }, payModal);
      const modalPrice = sb.addEl('p', { id: 'modalPrice' }, payModal);
      sb.addEl('button', { id: 'modalClose', type: 'button' }, payModal);
      sb.addEl('div', { id: 'modalUpiRow', class: 'hidden' }, payModal);
      const upiHandleText = sb.addEl('span', { id: 'upiHandleText' }, payModal);
      sb.addEl('div', { id: 'proofBox' }, payModal);
      sb.addEl('label', { id: 'proofDropLabel' }, payModal);
      const proofFile = sb.addEl('input', { id: 'proofFile', type: 'file' }, payModal);
      const proofFileName = sb.addEl('span', { id: 'proofFileName' }, payModal);
      sb.addEl('div', { id: 'proofPreviewWrap' }, payModal);
      sb.addEl('img', { id: 'proofPreviewImg' }, payModal);
      const proofSend = sb.addEl('div', { id: 'proofSend', class: 'proof-slider', role: 'slider' }, payModal);
      proofSend.offsetWidth = 300;
      proofSend.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 48, right: 300, bottom: 48 });
      sb.addEl('div', { id: 'proofSliderFill', class: 'proof-slider-fill' }, proofSend);
      const proofSliderLabel = sb.addEl('span', { id: 'proofSliderLabel', class: 'proof-slider-label', textContent: 'Slide to send proof' }, proofSend);
      const proofSliderKnob = sb.addEl('div', { id: 'proofSliderKnob', class: 'proof-slider-knob' }, proofSend);
      proofSliderKnob.offsetWidth = 40;
      proofSliderKnob.getBoundingClientRect = () => ({ left: 3, top: 3, width: 40, height: 40, right: 43, bottom: 43 });
      const proofStatus = sb.addEl('p', { id: 'proofStatus' }, payModal);
      sb.addEl('span', { id: 'stepPay' }, payModal);
      sb.addEl('span', { id: 'stepProof' }, payModal);

      const authModal = sb.addEl('div', { id: 'authModal', class: 'modal-overlay' });
      sb.addEl('button', { id: 'authClose', type: 'button' }, authModal);
      sb.addEl('p', { id: 'authStatus' }, authModal);
      sb.addEl('a', { id: 'discordLogin', href: '#' }, authModal);
      const navAuth = sb.addEl('button', { id: 'navAuth', class: 'nav-auth-link nav-discord', type: 'button' });
      sb.addEl('button', { id: 'mobileNavAuth', class: 'nav-auth-link nav-discord', type: 'button' });

      const buyBtn = sb.addEl('button', {
        class: 'btn-architectural buy-btn',
        'data-item-id': 'regulars_badge',
        'data-item': 'Godlike Regulars Pass',
        'data-price': '₹99',
        textContent: 'Claim Godlike Regulars Pass · ₹99',
      });
      const vipItem = sb.addEl('div', { class: 'shop-item' });
      const vipBtn = sb.addEl('button', {
        class: 'btn-architectural buy-btn',
        'data-item-id': 'vip_voice_access',
        'data-item': 'VIP Voice Access',
        'data-price': '₹1',
        textContent: 'Claim VIP Voice Access · ₹1',
      }, vipItem);
      const vipRosterRole = sb.addEl('span', { class: 'wb-roster-role', textContent: '◈ VIP Voice · ₹1' }, vipItem);

      sb.runScript('public/js/shop.js');
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(upiHandleText.textContent, 'Prajeesh P');
      assert.equal(vipBtn.getAttribute('data-price'), '₹149');
      assert.equal(vipBtn.textContent, 'Claim VIP Voice Access · ₹149');
      assert.equal(vipRosterRole.textContent, '◈ VIP Voice · ₹149');
      assert.ok(navAuth.classList.contains('nav-auth-link'), 'navAuth must preserve nav-auth-link class');

      // Logged-out click opens authModal and saves pending item
      buyBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(authModal.classList.contains('open'));
      assert.equal(sb.sessionStorage.getItem('chai_pending_item'), 'regulars_badge');

      // Simulate logged-in token and re-click
      authModal.classList.remove('open');
      sb.localStorage.setItem('chai_token', 'deadbeef1234');
      buyBtn.click();
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(payModal.classList.contains('open'));
      assert.equal(modalItem.textContent, 'Godlike Regulars Pass');
      assert.equal(modalPrice.textContent, '₹99');
      assert.ok(navAuth.classList.contains('nav-auth-link'), 'navAuth must keep nav-auth-link when signed in');

      // Accept valid PNG, then select invalid file -> must clear stale selectedFile
      proofFile.files = [{ name: 'receipt.png', type: 'image/png', size: 2048 }];
      proofFile.dispatchEvent({ type: 'change' });
      assert.equal(proofFileName.textContent, 'receipt.png');

      proofFile.files = [{ name: 'notes.txt', type: 'text/plain', size: 100 }];
      proofFile.dispatchEvent({ type: 'change' });
      assert.match(proofStatus.textContent, /PNG, JPG, WebP, or GIF/i);

      // Reject SVG image (XSS vector)
      proofFile.files = [{ name: 'vector.svg', type: 'image/svg+xml', size: 200 }];
      proofFile.dispatchEvent({ type: 'change' });
      assert.match(proofStatus.textContent, /PNG, JPG, WebP, or GIF/i);

      // Swiping proofSend all the way right with no valid file must NOT upload stale receipt.png
      proofSend.dispatchEvent({ type: 'pointerdown', pointerId: 1, button: 0, clientX: 20 });
      proofSend.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 280 });
      assert.match(proofStatus.textContent, /Attach your payment screenshot first/i);

      // Reject > 5 MB file
      proofFile.files = [{ name: 'huge.png', type: 'image/png', size: 6 * 1024 * 1024 }];
      proofFile.dispatchEvent({ type: 'change' });
      assert.match(proofStatus.textContent, /over 5 MB/i);

      // Accept valid PNG: tap without sliding and partial 50% swipe must NOT submit
      proofFile.files = [{ name: 'receipt.png', type: 'image/png', size: 2048 }];
      proofFile.dispatchEvent({ type: 'change' });
      assert.equal(proofFileName.textContent, 'receipt.png');

      let proofPosted = false;
      const origFetch = sb.window.fetch;
      sb.window.fetch = async (u, o) => {
        if (String(u).includes('/api/payment-proof')) proofPosted = true;
        return origFetch(u, o);
      };

      // Tap without drag (< 6px) must nudge, not submit
      proofSend.dispatchEvent({ type: 'pointerdown', pointerId: 2, button: 0, clientX: 20 });
      proofSend.dispatchEvent({ type: 'pointerup', pointerId: 2, clientX: 22 });
      assert.equal(proofPosted, false);
      assert.match(proofStatus.textContent, /Slide all the way right/i);
      assert.equal(proofSend.getAttribute('aria-valuenow'), '0');

      // Partial 50% swipe must spring back and NOT submit
      proofSend.dispatchEvent({ type: 'pointerdown', pointerId: 3, button: 0, clientX: 20 });
      proofSend.dispatchEvent({ type: 'pointermove', pointerId: 3, clientX: 146 });
      assert.equal(proofPosted, false);
      proofSend.dispatchEvent({ type: 'pointerup', pointerId: 3, clientX: 146 });
      assert.equal(proofPosted, false);
      assert.equal(proofSend.getAttribute('aria-valuenow'), '0');

      // Complete 100% swipe submits proof. OCR never grants perks on its own, so the slider must NOT lock as verified.
      proofSend.dispatchEvent({ type: 'pointerdown', pointerId: 4, button: 0, clientX: 20 });
      proofSend.dispatchEvent({ type: 'pointermove', pointerId: 4, clientX: 280 });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(proofPosted, true);
      assert.equal(proofSend.classList.contains('is-done'), false);
      assert.notEqual(proofSliderLabel.textContent, 'Verified · Perks active');
      assert.match(proofStatus.textContent, /confirmation/i);
      assert.doesNotMatch(proofStatus.textContent, /verified automatically|perks are now active/i);
    } finally {
      sb.cleanup();
    }
  });

  it('nav.js, lounge-ui.js, and ritual.js handle navigation, brew tabs, FLIP accordion, tier sync, and reduced-motion ritual', () => {
    const sb = createDomSandbox({ url: 'http://localhost:3000/#shop', reducedMotion: true });
    try {
      const navToggle = sb.addEl('button', { id: 'navToggle', type: 'button', 'aria-expanded': 'false', textContent: 'Menu' });
      const drawer = sb.addEl('div', { id: 'mobileDrawer', hidden: '' });
      sb.addEl('div', { id: 'chaiToast' });
      const navIndex = sb.addEl('nav', { id: 'navIndex', class: 'nav-index' });
      sb.addEl('span', { id: 'navBubble' }, navIndex);
      const linkIntro = sb.addEl('a', { href: '#intro' }, navIndex);
      const linkShop = sb.addEl('a', { href: '#shop' }, navIndex);

      let lucideCreated = false;
      sb.window.lucide = { createIcons: () => { lucideCreated = true; } };

      const vIntro = sb.addEl('div', { class: 'view-layer', 'data-view': 'intro' });
      const vNotes = sb.addEl('div', { class: 'view-layer', 'data-view': 'notes', hidden: '' });
      const vShop = sb.addEl('div', { class: 'view-layer', 'data-view': 'shop', hidden: '' });
      sb.addEl('section', { id: 'noticeboard' }, vNotes);

      // Lounge UI elements
      const brewTitle = sb.addEl('h3', { id: 'brewTitle' });
      const brewNote = sb.addEl('p', { id: 'brewNote' });
      sb.addEl('div', { id: 'brewReadoutMain' });
      const tabCutting = sb.addEl('button', { class: 'brew-tab', 'data-brew': 'cutting', 'aria-selected': 'false' });

      const vinylBtn = sb.addEl('button', { id: 'vinylToggle', 'aria-pressed': 'false' });
      const vinylState = sb.addEl('small', { id: 'vinylState', textContent: 'Playing rain & kettle clink' });

      const shopGrid = sb.addEl('div', { id: 'shopGrid' });
      const item1 = sb.addEl('div', { class: 'shop-item', 'data-order': '1' }, shopGrid);
      const trig1 = sb.addEl('button', { class: 'shop-row-trigger', 'aria-expanded': 'false' }, item1);
      const pill1 = sb.addEl('span', { class: 'shop-more-pill', textContent: 'More info' }, trig1);
      const details1 = sb.addEl('div', { class: 'shop-details', hidden: '' }, item1);

      const wb = sb.addEl('div', { class: 'tier-workbench' }, details1);
      const nameInput = sb.addEl('input', { class: 'tier-name-input', value: 'chai_regular' }, wb);
      const preview = sb.addEl('div', { class: 'tier-preview' }, wb);
      const tierName = sb.addEl('strong', { class: 'tier-name' }, preview);
      const tierAvatar = sb.addEl('span', { class: 'tier-avatar' }, preview);
      const vipDot = sb.addEl('button', { class: 'shade-dot', 'data-tint': 'vip', 'aria-pressed': 'false' }, wb);

      // Ritual elements
      const ritualOverlay = sb.addEl('div', { id: 'chaiRitual' });
      const ritualVideo = sb.addEl('video', { id: 'ritualVideo' }, ritualOverlay);

      sb.runScript('public/js/nav.js');
      sb.runScript('public/js/lounge-ui.js');
      sb.runScript('public/js/ritual.js');

      // Initial hash #shop should activate shop view & call lucide.createIcons
      assert.equal(lucideCreated, true, 'nav.js should invoke lucide.createIcons()');
      assert.ok(vShop.classList.contains('is-active-view'));
      assert.ok(!vShop.hasAttribute('hidden'));
      assert.ok(vIntro.hasAttribute('hidden'));
      assert.ok(linkShop.classList.contains('is-current'));
      assert.ok(!linkIntro.classList.contains('is-current'));

      // #noticeboard hash should resolve to notes view
      sb.location.hash = '#noticeboard';
      sb.emitWin('hashchange');
      assert.ok(vNotes.classList.contains('is-active-view'));
      assert.ok(!vNotes.hasAttribute('hidden'));

      // Mobile drawer open/close via click and Escape
      navToggle.click();
      assert.ok(!drawer.hasAttribute('hidden'));
      assert.equal(navToggle.getAttribute('aria-expanded'), 'true');
      sb.emitDoc('keydown', { key: 'Escape' });
      assert.ok(drawer.hasAttribute('hidden'));
      assert.equal(navToggle.getAttribute('aria-expanded'), 'false');

      // Brew tab switch
      tabCutting.click();
      assert.equal(brewTitle.textContent, 'Bombay Cutting Chai');
      assert.match(brewNote.textContent, /#elaichi-chat/);

      // Turntable toggle
      vinylBtn.click();
      assert.equal(vinylBtn.getAttribute('aria-pressed'), 'true');
      assert.equal(vinylState.textContent, 'Ambience paused');

      // Shop FLIP accordion expand & collapse
      trig1.click();
      assert.ok(item1.classList.contains('is-open'));
      assert.equal(trig1.getAttribute('aria-expanded'), 'true');
      assert.equal(pill1.textContent, 'Less info');
      assert.ok(!details1.hasAttribute('hidden'));
      trig1.click();
      assert.ok(!item1.classList.contains('is-open'));
      assert.ok(details1.hasAttribute('hidden'));

      // Tier name sync & shade dot
      nameInput.value = '@late_owl';
      nameInput.dispatchEvent({ type: 'input' });
      assert.equal(tierName.textContent, '@late_owl');
      assert.equal(tierAvatar.textContent, 'L');

      vipDot.click();
      assert.equal(preview.style.getPropertyValue('--preview-color'), 'var(--vip)');
      assert.equal(vipDot.getAttribute('aria-pressed'), 'true');

      // Ritual enforces silence and stays hidden under reduced-motion
      assert.equal(ritualVideo.muted, true);
      assert.equal(ritualVideo.volume, 0);
      assert.ok(ritualOverlay.hasAttribute('hidden'));
    } finally {
      sb.cleanup();
    }
  });

  it('theme.js rapid toggle with active ViewTransition alternates synchronously without dropping clicks (#14 #3)', async () => {
    const sb = createDomSandbox({ localStorageData: { chai_theme: 'dark' }, reducedMotion: false });
    try {
      sb.addEl('meta', { id: 'themeColorMeta', content: '#0e0804' }, sb.head);
      const label = sb.addEl('span', { id: 'themeLabel', textContent: 'Black Tea' });
      const switchBtn = sb.addEl('button', { id: 'navThemeSwitch', class: 'brew-toggle', type: 'button', 'aria-pressed': 'false' });

      sb.document.documentElement.animate = () => ({ cancel() {} });
      let vtCount = 0;
      let skippedCount = 0;
      let lastFinished = Promise.resolve();
      const pendingCallbacks = [];
      sb.document.startViewTransition = (cb) => {
        vtCount += 1;
        let resolveReady;
        let resolveFinished;
        const ready = new Promise((r) => { resolveReady = r; });
        const finished = new Promise((r) => { resolveFinished = r; });
        lastFinished = finished;
        const timerId = setTimeout(() => {
          cb();
          resolveReady();
          setTimeout(() => resolveFinished(), 5);
        }, 10);
        pendingCallbacks.push(() => {
          clearTimeout(timerId);
          // Per View Transitions spec, skipTransition still invokes updateCallback
          cb();
          resolveFinished();
        });
        return {
          ready,
          finished,
          skipTransition() {
            skippedCount += 1;
            const fn = pendingCallbacks.shift();
            if (fn) setTimeout(fn, 5);
          },
        };
      };

      sb.runScript('public/js/theme.js');
      sb.emitDoc('DOMContentLoaded');

      // Rapid double click before first transition finishes: dark -> milk -> dark
      switchBtn.click();
      switchBtn.click();
      assert.equal(vtCount, 1);
      assert.equal(skippedCount, 1);
      assert.equal(sb.document.documentElement.getAttribute('data-theme'), 'dark');
      assert.equal(label.textContent, 'Black Tea');
      assert.ok(!sb.document.documentElement.classList.contains('is-theme-spreading'));

      // Even after the skipped transition's stale updateCallback runs, theme must stay dark (#20)
      await lastFinished;
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(sb.document.documentElement.getAttribute('data-theme'), 'dark');
      assert.equal(label.textContent, 'Black Tea');

      // Third click should smoothly start next transition to milk
      switchBtn.click();
      await lastFinished;
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(sb.document.documentElement.getAttribute('data-theme'), 'milk');
      assert.equal(label.textContent, 'Milk Chai');

      // Blink retargeted pointerdown + paired click on <html> during active ViewTransition (#25)
      switchBtn.click(); // milk -> dark (activeTransition now in flight)
      sb.emitDoc('pointerdown', {
        button: 0,
        clientX: 50,
        clientY: 20,
        target: sb.document.documentElement,
        preventDefault() {},
        stopPropagation() {},
      });
      assert.equal(sb.document.documentElement.getAttribute('data-theme'), 'milk', 'Capture pointerdown should toggle immediately');
      // Paired click at same coordinates must be suppressed (no double-toggle)
      sb.emitDoc('click', {
        clientX: 50,
        clientY: 20,
        target: sb.document.documentElement,
        preventDefault() {},
        stopPropagation() {},
      });
      assert.equal(sb.document.documentElement.getAttribute('data-theme'), 'milk', 'Paired click must not double-toggle');

      // Retargeted click alone while activeTransition is active also toggles cleanly
      switchBtn.click(); // milk -> dark (activeTransition in flight)
      sb.emitDoc('click', {
        clientX: 50,
        clientY: 20,
        target: sb.document.documentElement,
        preventDefault() {},
        stopPropagation() {},
      });
      assert.equal(sb.document.documentElement.getAttribute('data-theme'), 'milk');
    } finally {
      sb.cleanup();
    }
  });

  it('members.js deduplicates initial fetches, guards against re-init, and matches FㄥΣXY + handle/globalName (#14 #1 & #4)', async () => {
    const fetchCounts = { counts: 0, members: 0, vc: 0 };
    const sb = createDomSandbox({
      url: 'http://localhost:3000/',
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes('discord.com/api/v9/invites')) {
          fetchCounts.counts += 1;
          return { ok: true, status: 200, json: async () => ({ approximate_presence_count: 10, approximate_member_count: 100 }) };
        }
        if (u.includes('/api/members')) {
          fetchCounts.members += 1;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              onlineCount: 2,
              groups: [{
                roleId: 'r1',
                roleName: 'Staff',
                color: '#dfab3f',
                members: [
                  { username: 'FㄥΣXY', displayName: 'FㄥΣXY', globalName: 'Flexxy', handle: 'flexxy_gg', avatar: '', status: 'online' },
                  { username: 'TeaKettle', displayName: 'TeaKettle', globalName: 'Kettle Master', handle: 'kettle99', avatar: '', status: 'idle' },
                ],
              }],
            }),
          };
        }
        if (u.includes('/api/voice-channels')) {
          fetchCounts.vc += 1;
          return { ok: true, status: 200, json: async () => ({ channels: [], totalActiveVcs: 0, totalInVoice: 0 }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    try {
      sb.addEl('span', { id: 'statOnline' });
      sb.addEl('span', { id: 'statMembers' });
      sb.addEl('span', { id: 'heroLiveCount' });
      const groupsEl = sb.addEl('div', { id: 'roleGroups' });
      sb.addEl('div', { id: 'roleFilters' });
      sb.addEl('span', { id: 'onlineHeadCount' });
      sb.addEl('span', { id: 'onlineHeadLabel' });
      const searchEl = sb.addEl('input', { id: 'memberSearch', type: 'search' });
      sb.addEl('div', { id: 'vcLiveGrid' });
      sb.addEl('span', { id: 'vcLiveSummary' });

      sb.runScript('public/js/members.js');
      // Re-running script on same window must be ignored by __chaiMembersInitialized
      sb.runScript('public/js/members.js');
      await new Promise((r) => setTimeout(r, 40));

      assert.equal(fetchCounts.counts, 1, 'Expected single initial invite count request');
      assert.equal(fetchCounts.members, 1, 'Expected single initial /api/members request');
      assert.equal(fetchCounts.vc, 1, 'Expected single initial /api/voice-channels request');

      assert.equal(sb.window.chaiNormalizeSearch('FㄥΣXY'), 'flexy');
      assert.equal(sb.window.chaiMatchesMemberSearch({ username: 'FㄥΣXY' }, 'Flexxy'), true);

      // Search "Flexxy" matches "FㄥΣXY" even without globalName/handle
      searchEl.dispatchEvent({ type: 'input', target: { value: 'Flexxy' } });
      assert.match(groupsEl.innerHTML, /FㄥΣXY/);
      assert.ok(!groupsEl.innerHTML.includes('TeaKettle'));

      // Search by handle "kettle99" matches "TeaKettle"
      searchEl.dispatchEvent({ type: 'input', target: { value: 'kettle99' } });
      assert.match(groupsEl.innerHTML, /TeaKettle/);
      assert.ok(!groupsEl.innerHTML.includes('FㄥΣXY'));
    } finally {
      sb.cleanup();
    }
  });

  it('members.js falls back to Discord invite count in #heroLiveCount when bot roster is offline', async () => {
    const sb = createDomSandbox({
      url: 'http://localhost:3000/',
      fetchImpl: async (url) => {
        if (String(url).includes('discord.com/api/v9/invites')) {
          return { ok: true, status: 200, json: async () => ({ approximate_presence_count: 19, approximate_member_count: 420 }) };
        }
        return { ok: false, status: 503, json: async () => ({ error: 'discord bot starting up' }) };
      },
    });
    try {
      const statOnline = sb.addEl('span', { id: 'statOnline', textContent: '…' });
      const statMembers = sb.addEl('span', { id: 'statMembers', textContent: '…' });
      const heroLiveEl = sb.addEl('span', { id: 'heroLiveCount', textContent: '…' });
      sb.addEl('div', { id: 'roleGroups' });
      sb.addEl('div', { id: 'roleFilters' });
      const headCountEl = sb.addEl('span', { id: 'onlineHeadCount' });
      const headLabelEl = sb.addEl('span', { id: 'onlineHeadLabel' });
      sb.addEl('div', { id: 'vcLiveGrid' });
      sb.addEl('span', { id: 'vcLiveSummary' });

      sb.runScript('public/js/members.js');
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(heroLiveEl.textContent, '19', 'Fallback should use Discord invite online count when bot is offline');
      assert.equal(statOnline.textContent, '19');
      assert.equal(statMembers.textContent, '420');
      assert.equal(headCountEl.textContent, '19');
      assert.equal(headLabelEl.textContent, 'Online via Discord · Bot roster offline');
    } finally {
      sb.cleanup();
    }
  });

  it('nav.js mobile (390x844) chapter transition immediately hides leaving view without overlap (#14 #2)', () => {
    const sb = createDomSandbox({ url: 'http://localhost:3000/#notes', reducedMotion: false });
    try {
      sb.window.innerWidth = 390;
      sb.window.innerHeight = 844;
      const scrollCalls = [];
      sb.window.scrollTo = (arg) => scrollCalls.push(arg);

      sb.addEl('button', { id: 'navToggle', type: 'button', 'aria-expanded': 'false' });
      sb.addEl('div', { id: 'mobileDrawer', hidden: '' });
      const vIntro = sb.addEl('div', { class: 'view-layer', 'data-view': 'intro', hidden: '' });
      const vNotes = sb.addEl('div', { class: 'view-layer', 'data-view': 'notes', hidden: '' });

      for (const el of [vIntro, vNotes]) {
        el.animate = () => ({ onfinish: null, cancel() {} });
      }

      sb.runScript('public/js/nav.js');
      assert.ok(vNotes.classList.contains('is-active-view'));
      assert.ok(!vNotes.hasAttribute('hidden'));

      // Switch back from #notes to #intro on mobile viewport
      sb.window.chaiSwitchView('intro', { updateHash: true, scrollToTop: true });
      assert.ok(vNotes.hasAttribute('hidden'), 'Leaving view #notes must be hidden immediately on compact viewport');
      assert.ok(!vNotes.classList.contains('is-leaving'), 'Leaving view must not linger with is-leaving on compact viewport');
      assert.ok(!vNotes.classList.contains('is-active-view'));
      assert.ok(vIntro.classList.contains('is-active-view'));
      assert.ok(!vIntro.hasAttribute('hidden'));
      assert.ok(scrollCalls.some((c) => c && c.behavior === 'auto' && c.top === 0));
    } finally {
      sb.cleanup();
    }
  });

  it('motion.js & ritual.js implement /Wordlightup letter glow, photo dim-to-light hover, scroll blur reveal, and post-reveal blur wave', async () => {
    const sb = createDomSandbox({ url: 'http://localhost:3000/', reducedMotion: false });
    try {
      const masthead = sb.addEl('header', { id: 'masthead' });
      const viewIntro = sb.addEl('div', { id: 'view-intro', class: 'view-layer is-active-view' });
      const heroCanvas = sb.addEl('div', { class: 'hero-canvas' }, viewIntro);
      sb.addEl('div', { class: 'hero-meta-bar' }, heroCanvas);
      const heroDisplay = sb.addEl('h1', { class: 'hero-display' }, heroCanvas);
      const heroLine = sb.addEl('span', { class: 'hero-line hero-line--top' }, heroDisplay);
      sb.addEl('strong', { textContent: 'PULL UP' }, heroLine);
      const heroPortrait = sb.addEl('figure', { id: 'heroPortrait', class: 'hero-portrait' }, heroCanvas);
      sb.addEl('img', { src: 'public/assets/hero-kettle.jpg' }, heroPortrait);
      const heroFloor = sb.addEl('div', { class: 'hero-floor' }, heroCanvas);
      const copyCol = sb.addEl('div', { class: 'hero-copy-col' }, heroFloor);
      sb.addEl('p', { textContent: 'Hot cups.' }, copyCol);

      const introSec = sb.addEl('section', { id: 'intro' }, viewIntro);
      const introSpread = sb.addEl('div', { class: 'intro-spread' }, introSec);
      const introStmt = sb.addEl('div', { class: 'intro-statement' }, introSpread);
      const introTitle = sb.addEl('h2', { id: 'intro-title', textContent: 'Every mood' }, introStmt);
      const offscreenStat = sb.addEl('div', { class: 'stat-datum' }, introStmt);
      offscreenStat.getBoundingClientRect = () => ({ left: 0, top: 1800, width: 140, height: 60, right: 140, bottom: 1860 });

      const photoPlate = sb.addEl('figure', { class: 'counter-photo-frame photo-plate' }, introSpread);
      photoPlate.getBoundingClientRect = () => ({ left: 100, top: 200, width: 400, height: 225, right: 500, bottom: 425 });
      const copyBtn = sb.addEl('button', { class: 'copy-inline' }, introSec);
      copyBtn.getBoundingClientRect = () => ({ left: 20, top: 1850, width: 140, height: 44, right: 160, bottom: 1894 });

      const ritualOverlay = sb.addEl('div', { id: 'chaiRitual' });
      sb.addEl('video', { id: 'ritualVideo' }, ritualOverlay);
      sb.sessionStorage.setItem('chai_ritual_seen', '1');

      const animateCalls = [];
      const attachAnimSpy = (el) => {
        el.animate = (keyframes, opts) => {
          animateCalls.push({ id: el.id || el.className, keyframes, opts });
          return { onfinish: null, cancel() {} };
        };
      };
      const ctaRow = sb.addEl('div', { class: 'hero-cta-row' }, copyCol);
      const ticketBtn = sb.addEl('a', { class: 'ticket' }, ctaRow);
      [masthead, heroPortrait, ticketBtn].forEach(attachAnimSpy);

      let observedTargets = [];
      let unobservedTargets = [];
      const ioCallbacks = [];
      sb.window.IntersectionObserver = class FakeIO {
        constructor(cb) { ioCallbacks.push(cb); }
        observe(el) { observedTargets.push(el); }
        unobserve(el) { unobservedTargets.push(el); }
      };
      const emitIO = (entries) => ioCallbacks.forEach((cb) => cb(entries));

      sb.runScript('public/js/motion.js');

      // 1. Scroll blur-to-visible + button zoom-to-position loop (unified live rect source of truth + button observer)
      assert.equal(offscreenStat.getAttribute('data-scroll-blur'), 'pending');
      assert.equal(copyBtn.getAttribute('data-btn-zoom'), 'pending');
      assert.ok(observedTargets.includes(offscreenStat));
      assert.ok(observedTargets.includes(copyBtn));

      // Move offscreenStat into viewport -> lerp converges smoothly to visible
      offscreenStat.getBoundingClientRect = () => ({ left: 0, top: 200, width: 140, height: 60, right: 140, bottom: 260 });
      sb.emitWin('scroll');
      await new Promise((r) => setTimeout(r, 480));
      assert.equal(offscreenStat.getAttribute('data-scroll-blur'), 'visible');

      // Move back offscreen -> lerp converges smoothly back to pending
      offscreenStat.getBoundingClientRect = () => ({ left: 0, top: 1800, width: 140, height: 60, right: 140, bottom: 1860 });
      sb.emitWin('scroll');
      await new Promise((r) => setTimeout(r, 480));
      assert.equal(offscreenStat.getAttribute('data-scroll-blur'), 'pending');

      // Near viewport bottom edge -> progressive partial blur --scroll-vis (0 < vis < 1)
      offscreenStat.getBoundingClientRect = () => ({ left: 0, top: 730, width: 140, height: 140, right: 140, bottom: 870 });
      sb.emitWin('scroll');
      await new Promise((r) => setTimeout(r, 120));
      const partialVis = Number(offscreenStat.style.getPropertyValue('--scroll-vis'));
      assert.ok(partialVis > 0 && partialVis < 1, 'Element near viewport edge must show minimal partial blur fade before fully leaving');

      // Button observer loops pending -> visible -> pending -> visible without unobserving
      emitIO([{ isIntersecting: true, target: copyBtn }]);
      assert.equal(copyBtn.getAttribute('data-btn-zoom'), 'visible');
      emitIO([{ isIntersecting: false, target: copyBtn }]);
      assert.equal(copyBtn.getAttribute('data-btn-zoom'), 'pending');
      emitIO([{ isIntersecting: true, target: copyBtn }]);
      assert.equal(copyBtn.getAttribute('data-btn-zoom'), 'visible');
      assert.equal(unobservedTargets.length, 0, 'Observer must keep watching targets for continuous loop');

      assert.equal(sb.window.chaiPlayGlowFlow(introTitle), true);
      assert.equal(introTitle.getAttribute('data-glow-flowed'), '1');
      assert.equal(Number(introTitle.querySelectorAll('.wl-ch')[0].style.getPropertyValue('--wl-glow') || 0), 0);
      assert.equal(sb.window.chaiPlayGlowFlow(introTitle), false, 'Glow flow must be a one-time animation per wording');

      // 2. Section image dim-to-light hover spotlight updates CSS vars
      photoPlate.dispatchEvent({ type: 'pointerenter' });
      photoPlate.dispatchEvent({ type: 'pointermove', clientX: 250, clientY: 310 });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(photoPlate.classList.contains('is-photo-lit'));
      assert.equal(photoPlate.style.getPropertyValue('--img-mx'), '150px');
      assert.equal(photoPlate.style.getPropertyValue('--img-my'), '110px');
      photoPlate.dispatchEvent({ type: 'pointerleave' });
      assert.ok(!photoPlate.classList.contains('is-photo-lit'));

      // 3. /Wordlightup splits words/letters cleanly and illuminates ONLY letters within compact ~3-4 char cursor radius (not whole words)
      const introTitleLong = introTitle;
      assert.equal(introTitleLong.textContent, 'Every mood');
      const wordSpans = introTitleLong.querySelectorAll('.wl-word');
      const chSpans = introTitleLong.querySelectorAll('.wl-ch');
      assert.equal(wordSpans.length, 2);
      assert.equal(chSpans.length, 9);
      chSpans.forEach((ch, idx) => {
        ch.getBoundingClientRect = () => ({ left: 20 + idx * 28, top: 40, width: 22, height: 36, right: 42 + idx * 28, bottom: 76 });
      });
      introSpread.dispatchEvent({ type: 'pointerenter' });
      introSpread.dispatchEvent({ type: 'pointermove', clientX: 31, clientY: 58 });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(Number(chSpans[0].style.getPropertyValue('--wl-glow')) > 0.7, 'Letter directly under cursor should light up');
      assert.equal(Number(chSpans[chSpans.length - 1].style.getPropertyValue('--wl-glow') || 0), 0, 'Distant letters outside compact radius must stay unlit');
      assert.ok(!wordSpans[0].classList.contains('is-word-lit'), 'Whole-word class must NOT light up the entire word');

      // 4. Wave of blur to clear & button zoom-to-position run on Page Introduction after reveal
      heroDisplay.querySelectorAll('.wl-word').forEach(attachAnimSpy);
      sb.runScript('public/js/ritual.js');
      const heroBlurWaves = animateCalls.filter(
        (c) => Array.isArray(c.keyframes) && c.keyframes.some((kf) => String(kf.filter || '').includes('blur('))
      );
      const btnZoomAnims = animateCalls.filter(
        (c) => c.id === 'ticket' && Array.isArray(c.keyframes) && c.keyframes.some((kf) => String(kf.transform || '').includes('scale('))
      );
      assert.ok(heroBlurWaves.length >= 2, 'Expected staggered blur-to-clear wave keyframes after reveal');
      assert.ok(btnZoomAnims.length >= 1, 'Expected slow fade + zoom-to-position keyframes on buttons');
    } finally {
      sb.cleanup();
    }
  });

  it('members.js retries /api/voice-channels after 100ms on transient 503 instead of waiting 10s', async () => {
    let vcCalls = 0;
    const sb = createDomSandbox({
      url: 'http://localhost:3000/#brewing',
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes('/api/voice-channels')) {
          vcCalls += 1;
          if (vcCalls === 1) {
            return { ok: false, status: 503, json: async () => ({ error: 'discord bot starting up' }) };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              channels: [{ id: '1', name: 'lounge-1', memberCount: 2, userLimit: 10 }],
              totalActiveVcs: 1,
              totalInVoice: 2,
            }),
          };
        }
        if (u.includes('/api/members')) {
          return { ok: true, status: 200, json: async () => ({ groups: [], onlineCount: 0, totalCount: 0 }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    try {
      const vcGrid = sb.addEl('div', { id: 'vcLiveGrid' });
      const vcSummary = sb.addEl('span', { id: 'vcLiveSummary' });

      sb.runScript('public/js/members.js');
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(vcCalls, 1);
      assert.equal(vcSummary.textContent, 'Checking live voice channels…');
      assert.ok(!vcGrid.innerHTML.includes('Could not load live voice channels'));

      await new Promise((r) => setTimeout(r, 140));
      assert.equal(vcCalls, 2);
      assert.equal(vcSummary.textContent, '1 active VC · 2 in voice');
      assert.match(vcGrid.innerHTML, /lounge-1/);
    } finally {
      sb.cleanup();
    }
  });
});
