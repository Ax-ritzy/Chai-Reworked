// Chai Lounge — Discord OAuth Login, Shop Checkout & UPI Proof Upload
(function () {
  var BACKEND_URL = window.CHAI_BACKEND_URL || (
    location.protocol === 'file:'
      ? 'http://localhost:3000'
      : ((location.hostname === 'localhost' || location.hostname === '127.0.0.1') && ['5500', '5501', '8080', '5173', '4173'].indexOf(location.port) !== -1
          ? 'http://localhost:3000'
          : location.origin)
  );

  var TOKEN_KEY = 'chai_token';
  var PENDING_KEY = 'chai_pending_item';
  var RETURN_SHOP_KEY = 'chai_return_shop';

  var modal = document.getElementById('payModal');
  var modalItem = document.getElementById('modalItem');
  var modalPrice = document.getElementById('modalPrice');
  var closeBtn = document.getElementById('modalClose');
  var modalUpiRow = document.getElementById('modalUpiRow');
  var upiHandleText = document.getElementById('upiHandleText');
  var proofBox = document.getElementById('proofBox');
  var proofDropLabel = document.getElementById('proofDropLabel');
  var proofFile = document.getElementById('proofFile');
  var proofFileName = document.getElementById('proofFileName');
  var proofPreviewWrap = document.getElementById('proofPreviewWrap');
  var proofPreviewImg = document.getElementById('proofPreviewImg');
  var proofSend = document.getElementById('proofSend');
  var proofStatus = document.getElementById('proofStatus');
  var stepPay = document.getElementById('stepPay');
  var stepProof = document.getElementById('stepProof');

  var authModal = document.getElementById('authModal');
  var authClose = document.getElementById('authClose');
  var authStatus = document.getElementById('authStatus');
  var discordLogin = document.getElementById('discordLogin');
  var navAuth = document.getElementById('navAuth');
  var mobileNavAuth = document.getElementById('mobileNavAuth');

  var currentOrderId = null;
  var currentUser = null;
  var selectedFile = null;
  var configuredPayeeName = 'Prajeesh P';
  var discordOAuthReady = null;
  var lastModalTrigger = null;
  var checkoutInFlight = false;

  var configPromise = null;
  function loadServerConfig() {
    if (!backendConfigured()) {
      discordOAuthReady = false;
      return Promise.resolve({ discordOAuthReady: false });
    }
    if (configPromise) return configPromise;
    configPromise = fetch(BACKEND_URL + '/api/config')
      .then(function (res) {
        if (!res.ok) {
          configPromise = null;
          return {};
        }
        return res.json();
      })
      .then(function (cfg) {
        if (cfg && cfg.payeeName) {
          configuredPayeeName = cfg.payeeName;
        }
        if (upiHandleText) upiHandleText.textContent = configuredPayeeName;
        if (modalUpiRow) modalUpiRow.classList.remove('hidden');
        if (cfg && typeof cfg.discordOAuthReady === 'boolean') {
          discordOAuthReady = cfg.discordOAuthReady;
        }
        return cfg || {};
      })
      .catch(function () {
        configPromise = null;
        return {};
      });
    return configPromise;
  }

  function backendConfigured() {
    return BACKEND_URL && BACKEND_URL.indexOf('your-backend.example.com') === -1;
  }
  function getToken() { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } }
  function setToken(t) { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) {} }
  function getPending() { try { return sessionStorage.getItem(PENDING_KEY); } catch (e) { return null; } }
  function setPending(v) { try { v ? sessionStorage.setItem(PENDING_KEY, v) : sessionStorage.removeItem(PENDING_KEY); } catch (e) {} }
  function popReturnShop() {
    try {
      var val = sessionStorage.getItem(RETURN_SHOP_KEY);
      sessionStorage.removeItem(RETURN_SHOP_KEY);
      return val === '1';
    } catch (e) { return false; }
  }
  function markReturnShop(on) {
    try { on ? sessionStorage.setItem(RETURN_SHOP_KEY, '1') : sessionStorage.removeItem(RETURN_SHOP_KEY); } catch (e) {}
  }

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    var t = getToken();
    if (t) opts.headers.Authorization = 'Bearer ' + t;
    return fetch(BACKEND_URL + path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        body.__status = res.status;
        return body;
      });
    });
  }

  function setAuthStatus(text) {
    if (authStatus) authStatus.textContent = text || '';
  }

  var DISCORD_SVG = '<svg width="17" height="13" viewBox="0 0 71 55" fill="currentColor" aria-hidden="true"><path d="M60.1 4.9A58.5 58.5 0 0 0 45.5.4a40.7 40.7 0 0 0-1.8 3.7 54 54 0 0 0-16.2 0A37.5 37.5 0 0 0 25.7.4 58.4 58.4 0 0 0 11 4.9C1.7 18.9-.8 32.5.4 45.9a58.9 58.9 0 0 0 18 9.1 44 44 0 0 0 3.9-6.3 38 38 0 0 1-6.1-2.9l1.5-1.2a42 42 0 0 0 36.2 0l1.5 1.2a38.4 38.4 0 0 1-6.1 2.9 43 43 0 0 0 3.9 6.3 58.7 58.7 0 0 0 18-9.1C72.4 30.3 68.9 16.8 60.1 4.9ZM23.7 37.6c-3.5 0-6.4-3.2-6.4-7.2s2.8-7.2 6.4-7.2 6.5 3.2 6.4 7.2c0 4-2.8 7.2-6.4 7.2Zm23.6 0c-3.5 0-6.4-3.2-6.4-7.2s2.8-7.2 6.4-7.2 6.5 3.2 6.4 7.2c0 4-2.8 7.2-6.4 7.2Z"/></svg>';

  function applyAuthButton(btn) {
    if (!btn) return;
    var isDesktopIconOnly = btn === navAuth;
    btn.classList.add('nav-discord');
    if (currentUser) {
      btn.classList.add('signed-in');
      if (isDesktopIconOnly) {
        btn.innerHTML = DISCORD_SVG;
        btn.setAttribute('aria-label', 'Signed in as @' + currentUser.displayName + '. Click to log out');
        btn.setAttribute('title', '@' + currentUser.displayName + ' · log out');
      } else {
        btn.textContent = '@' + currentUser.displayName + ' · log out';
      }
      btn.dataset.mode = 'logout';
    } else {
      btn.classList.remove('signed-in');
      if (isDesktopIconOnly) {
        btn.innerHTML = DISCORD_SVG;
        btn.setAttribute('aria-label', 'Login with Discord');
        btn.setAttribute('title', 'Login with Discord');
      } else {
        btn.innerHTML = DISCORD_SVG + '<span class="nav-discord-label">Login with Discord</span>';
      }
      btn.dataset.mode = 'login';
    }
  }

  function renderNav() {
    applyAuthButton(navAuth);
    applyAuthButton(mobileNavAuth);
  }

  function openAuth(message) {
    if (document.activeElement && document.activeElement !== document.body) {
      lastModalTrigger = document.activeElement;
    }
    setAuthStatus(message || '');
    if (authModal) {
      authModal.classList.add('open');
      if (discordLogin) discordLogin.focus();
    }
  }
  function closeAuth(restoreFocus) {
    if (authModal && authModal.classList.contains('open')) {
      authModal.classList.remove('open');
      if (restoreFocus !== false && lastModalTrigger && typeof lastModalTrigger.focus === 'function') {
        try { lastModalTrigger.focus(); } catch (e) {}
      }
    }
  }

  function loginUrl() {
    var url = BACKEND_URL + '/api/auth/discord/login';
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      url += '?return_to=' + encodeURIComponent(location.origin + location.pathname + location.search);
    }
    return url;
  }

  // Handle OAuth return (#chai_token=... or #auth_error=...)
  (function handleReturn() {
    var h = location.hash || '';
    var tokenMatch = h.match(/chai_token=([0-9a-f]+)/);
    var errMatch = h.match(/auth_error=([a-z_]+)/);
    if (!tokenMatch && !errMatch) return;
    if (tokenMatch) setToken(tokenMatch[1]);

    var restoreShop = popReturnShop();
    history.replaceState(null, '', location.pathname + location.search + (restoreShop ? '#shop' : ''));
    if (restoreShop) window.dispatchEvent(new Event('hashchange'));

    if (errMatch) {
      if (errMatch[1] === 'denied' || errMatch[1] === 'not_member') setPending(null);
      var msgs = {
        denied: 'Login cancelled.',
        not_member: 'You need to be a member of the Chai server to buy.',
        expired: 'That login link expired — try again.',
        token: 'Discord token exchange failed — try logging in again.',
        profile: 'Could not read your Discord profile — try again.',
        server: 'Login hit a server error — please try again.'
      };
      openAuth(msgs[errMatch[1]] || 'Login failed — try again.');
    }
  })();

  function findBuyButtonByItemId(itemId) {
    if (!itemId) return null;
    var buttons = document.querySelectorAll('.buy-btn[data-item-id]');
    for (var i = 0; i < buttons.length; i++) {
      if (buttons[i].getAttribute('data-item-id') === itemId) return buttons[i];
    }
    return null;
  }

  function checkSession() {
    renderNav();
    if (!backendConfigured() || !getToken()) {
      currentUser = null;
      renderNav();
      return;
    }
    api('/api/auth/me').then(function (body) {
      currentUser = body.user || null;
      if (!currentUser) setToken(null);
      renderNav();
      var pending = getPending();
      if (currentUser && pending) {
        setPending(null);
        var btn = findBuyButtonByItemId(pending);
        if (btn) startCheckout(btn);
      }
    }).catch(function () { renderNav(); });
  }

  var OAUTH_SETUP_MSG =
    'Discord OAuth2 is not configured on this server yet. Add DISCORD_CLIENT_ID to .env and restart the server.';

  function proceedToDiscordLogin() {
    if (!backendConfigured()) {
      openAuth('Login is not connected yet.');
      return;
    }
    if (discordOAuthReady === true) {
      if (location.hash === '#shop' || document.body.classList.contains('shop-only')) markReturnShop(true);
      location.href = loginUrl();
      return;
    }
    if (discordOAuthReady === false) {
      openAuth(OAUTH_SETUP_MSG);
      if (window.chaiToast) window.chaiToast('Add DISCORD_CLIENT_ID to .env', true);
      return;
    }
    loadServerConfig().then(function (cfg) {
      var ready = cfg && typeof cfg.discordOAuthReady === 'boolean' ? cfg.discordOAuthReady : discordOAuthReady;
      if (ready === false) {
        openAuth(OAUTH_SETUP_MSG);
        if (window.chaiToast) window.chaiToast('Add DISCORD_CLIENT_ID to .env', true);
        return;
      }
      if (location.hash === '#shop' || document.body.classList.contains('shop-only')) markReturnShop(true);
      location.href = loginUrl();
    });
  }

  if (discordLogin) {
    if (backendConfigured()) discordLogin.href = loginUrl();
    discordLogin.addEventListener('click', function (e) {
      e.preventDefault();
      proceedToDiscordLogin();
    });
  }
  if (authClose) authClose.addEventListener('click', function () { setPending(null); closeAuth(); });
  if (authModal) authModal.addEventListener('click', function (e) { if (e.target === authModal) { setPending(null); closeAuth(); } });

  function handleNavAuthClick(btn) {
    if (!btn) return;
    btn.addEventListener('click', function () {
      if (btn.dataset.mode === 'logout') {
        api('/api/auth/logout', { method: 'POST' }).finally(function () {
          setToken(null);
          currentUser = null;
          renderNav();
          if (window.chaiToast) window.chaiToast('Logged out of Chai Lounge.');
        });
        return;
      }
      proceedToDiscordLogin();
    });
  }
  handleNavAuthClick(navAuth);
  handleNavAuthClick(mobileNavAuth);

  // Load recipient display name & Discord OAuth readiness from server config
  loadServerConfig();

  function resetSelectedFile() {
    selectedFile = null;
    if (proofFile) proofFile.value = '';
    if (proofFileName) proofFileName.textContent = 'Attach or drop payment screenshot';
    if (proofPreviewWrap) proofPreviewWrap.classList.remove('visible');
    if (proofPreviewImg) proofPreviewImg.removeAttribute('src');
    if (stepPay) stepPay.classList.add('active');
    if (stepProof) stepProof.classList.remove('active');
  }

  var ALLOWED_PROOF_MIMES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];

  function isAllowedProofMime(mime) {
    return ALLOWED_PROOF_MIMES.indexOf(String(mime || '').toLowerCase()) !== -1;
  }

  function selectFile(f) {
    if (!f) { resetSelectedFile(); return; }
    if (!isAllowedProofMime(f.type)) {
      resetSelectedFile();
      setProofStatus('Please select a PNG, JPG, WebP, or GIF screenshot.', 'err');
      return;
    }
    if (f.size > 5 * 1024 * 1024) {
      resetSelectedFile();
      setProofStatus('Screenshot is over 5 MB — please choose a smaller image.', 'err');
      return;
    }
    selectedFile = f;
    if (proofFileName) proofFileName.textContent = f.name;
    setProofStatus('', '');
    if (stepPay) stepPay.classList.remove('active');
    if (stepProof) stepProof.classList.add('active');

    var previewReader = new FileReader();
    previewReader.onload = function () {
      if (proofPreviewImg && proofPreviewWrap) {
        proofPreviewImg.src = String(previewReader.result);
        proofPreviewWrap.classList.add('visible');
      }
    };
    previewReader.readAsDataURL(f);
  }

  function openPayModal(itemName, priceText, orderId) {
    if (document.activeElement && document.activeElement !== document.body) {
      lastModalTrigger = document.activeElement;
    }
    if (modalItem) modalItem.textContent = itemName;
    if (modalPrice) modalPrice.textContent = priceText;
    currentOrderId = orderId;
    if (proofSend) proofSend.disabled = false;
    resetSelectedFile();
    setProofStatus('', '');
    if (modal) modal.classList.add('open');
    if (closeBtn) closeBtn.focus();
  }

  function setProofStatus(text, cls) {
    if (!proofStatus) return;
    proofStatus.textContent = text;
    proofStatus.className = 'proof-status' + (cls ? ' ' + cls : '');
  }

  if (proofFile) {
    proofFile.addEventListener('change', function () {
      selectFile(proofFile.files[0]);
    });
  }

  if (proofDropLabel) {
    ['dragenter', 'dragover'].forEach(function (ev) {
      proofDropLabel.addEventListener(ev, function (e) {
        e.preventDefault();
        proofDropLabel.classList.add('drag-over');
      });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      proofDropLabel.addEventListener(ev, function (e) {
        e.preventDefault();
        proofDropLabel.classList.remove('drag-over');
      });
    });
    proofDropLabel.addEventListener('drop', function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) selectFile(f);
    });
  }

  if (proofSend) {
    proofSend.addEventListener('click', function () {
      var f = selectedFile || (proofFile && proofFile.files[0]);
      if (!currentOrderId) { setProofStatus('Start a purchase first.', 'err'); return; }
      if (!f) { setProofStatus('Attach your payment screenshot first.', 'err'); return; }
      if (!isAllowedProofMime(f.type)) { setProofStatus('Please select a PNG, JPG, WebP, or GIF screenshot.', 'err'); return; }
      if (f.size > 5 * 1024 * 1024) { setProofStatus('Screenshot is over 5 MB — please send a smaller image.', 'err'); return; }
      if (!backendConfigured()) {
        setProofStatus('Proof upload is not connected yet — post the screenshot in #payment-proof on Discord.', 'err');
        return;
      }

      proofSend.disabled = true;
      setProofStatus('Verifying & uploading payment proof…', '');
      var activeOrderId = currentOrderId;
      var reader = new FileReader();
      reader.onload = async function () {
        var fulfilledCleanly = false;
        try {
          var base64 = String(reader.result || '').split(',')[1];
          if (!base64) {
            setProofStatus("Couldn't read that file — try a different screenshot.", 'err');
            return;
          }
          var body = await api('/api/payment-proof', {
            method: 'POST',
            body: JSON.stringify({ orderId: activeOrderId, mimeType: f.type, data: base64 })
          });
          if (body.__status === 401) {
            setToken(null);
            currentUser = null;
            renderNav();
            setProofStatus('Your login expired — log in with Discord again.', 'err');
            return;
          }
          if (body.__status >= 400) {
            var err = new Error(body.error || 'upload failed');
            err.serverMessage = body.error || null;
            throw err;
          }
          resetSelectedFile();
          if (body.verified && body.status === 'fulfilled') {
            var utrNote = body.utr ? ' (UTR ' + body.utr + ')' : '';
            if (body.roleGrantError) {
              setProofStatus('Payment verified' + utrNote + ', but role assignment reported: ' + body.roleGrantError, 'err');
            } else {
              fulfilledCleanly = true;
              setProofStatus('Payment verified automatically' + utrNote + ' — your role & perks are now active on Discord!', 'ok');
              if (window.chaiToast) window.chaiToast('Payment verified & role assigned on Discord!');
            }
          } else {
            var reason = Array.isArray(body.verificationFailures) && body.verificationFailures.length
              ? ' (' + body.verificationFailures[0] + ')'
              : '';
            setProofStatus('Proof sent to Discord Payment Logs for confirmation' + reason + '.', 'ok');
            if (window.chaiToast) window.chaiToast('Payment proof sent to Payment Logs!');
            pollOrderUntilConfirmed(activeOrderId);
          }
        } catch (err) {
          var msg = (err && err.serverMessage)
            ? ('Upload failed: ' + err.serverMessage)
            : "Couldn't send that one — try again, or post it in #payment-proof on Discord.";
          setProofStatus(msg, 'err');
        } finally {
          proofSend.disabled = fulfilledCleanly;
        }
      };
      reader.onerror = function () {
        proofSend.disabled = false;
        setProofStatus("Couldn't read that file — try a different screenshot.", 'err');
      };
      reader.readAsDataURL(f);
    });
  }

  var pollTimer = null;
  function stopOrderPoll() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }
  function pollOrderUntilConfirmed(orderId) {
    stopOrderPoll();
    var ticks = 0;
    pollTimer = setInterval(async function () {
      ticks += 1;
      if (!modal || !modal.classList.contains('open') || ticks > 60) {
        stopOrderPoll();
        return;
      }
      try {
        var st = await api('/api/order-status/' + encodeURIComponent(orderId));
        if (st && st.status === 'fulfilled') {
          stopOrderPoll();
          setProofStatus(
            st.roleGrantError
              ? 'Payment confirmed, but role assignment reported: ' + st.roleGrantError
              : 'Payment confirmed! Your role & perks are now active on Discord.',
            st.roleGrantError ? 'err' : 'ok'
          );
          if (!st.roleGrantError && window.chaiToast) window.chaiToast('Role & perks activated on Discord!');
        } else if (st && (st.status === 'revoked' || st.status === 'rejected')) {
          stopOrderPoll();
          setProofStatus('This payment was ' + st.status + ' by an administrator.', 'err');
        }
      } catch (e) { /* keep polling */ }
    }, 3000);
  }

  function closeModal(restoreFocus) {
    stopOrderPoll();
    if (modal && modal.classList.contains('open')) {
      modal.classList.remove('open');
      if (restoreFocus !== false && lastModalTrigger && typeof lastModalTrigger.focus === 'function') {
        try { lastModalTrigger.focus(); } catch (e) {}
      }
    }
  }
  if (closeBtn) closeBtn.addEventListener('click', closeModal);
  if (modal) modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeModal(); closeAuth(); }
  });

  var youpiSdkPromises = {};

  function getGatewayConfig() {
    return loadServerConfig();
  }

  function hydrateShopPrices(prices) {
    if (!prices || typeof prices !== 'object') return;
    document.querySelectorAll('.buy-btn[data-item-id]').forEach(function (btn) {
      var id = btn.getAttribute('data-item-id');
      var paise = Number(prices[id]);
      if (!Number.isFinite(paise) || paise <= 0) return;
      var formatted = '₹' + (paise / 100).toLocaleString('en-IN');
      btn.setAttribute('data-price', formatted);
      if (/₹[\d,]+/.test(btn.textContent)) {
        btn.textContent = btn.textContent.replace(/₹[\d,]+/g, formatted);
      }
      var card = btn.closest('.shop-item, .shop-card');
      if (card) {
        var rowPrice = card.querySelector('.shop-row-price span:first-child, .shop-price .amount');
        if (rowPrice) rowPrice.textContent = formatted;
        var rosterRole = card.querySelector('.wb-roster-role');
        if (rosterRole && /₹[\d,]+/.test(rosterRole.textContent)) {
          rosterRole.textContent = rosterRole.textContent.replace(/₹[\d,]+/g, formatted);
        }
      }
    });
  }

  function loadYoupiSdk(portalOrigin) {
    if (window.Youpi && typeof window.Youpi.pay === 'function') {
      return Promise.resolve(window.Youpi);
    }
    var base = String(portalOrigin || '').replace(/\/+$/, '');
    if (!base) return Promise.reject(new Error('YouPI checkout URL missing'));
    if (youpiSdkPromises[base]) return youpiSdkPromises[base];

    youpiSdkPromises[base] = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = base + '/youpi.js';
      script.async = true;
      script.onload = function () {
        if (window.Youpi && typeof window.Youpi.pay === 'function') {
          resolve(window.Youpi);
        } else {
          reject(new Error('YouPI SDK did not expose Youpi.pay'));
        }
      };
      script.onerror = function () {
        delete youpiSdkPromises[base];
        reject(new Error('Could not load YouPI SDK from ' + base + '/youpi.js'));
      };
      document.head.appendChild(script);
    });
    return youpiSdkPromises[base];
  }

  async function pollOrderFulfillment(orderId, itemName) {
    for (var i = 0; i < 8; i++) {
      await new Promise(function (r) { setTimeout(r, 1200); });
      try {
        var st = await api('/api/order-status/' + encodeURIComponent(orderId));
        if (st && st.status === 'fulfilled') {
          if (window.chaiToast) window.chaiToast(itemName + ' activated on Discord!');
          return true;
        }
      } catch {}
    }
    return false;
  }

  async function startManualFallback(btn, itemId) {
    var body = await api('/api/create-order', { method: 'POST', body: JSON.stringify({ itemId: itemId }) });
    if (body.__status === 401) {
      setToken(null);
      currentUser = null;
      renderNav();
      setPending(itemId);
      markReturnShop(location.hash === '#shop' || document.body.classList.contains('shop-only'));
      openAuth('');
      return;
    }
    if (body.__status >= 400) {
      if (window.chaiToast) window.chaiToast(body.error || 'Could not start checkout.', true);
      return;
    }
    openPayModal(body.itemName, '₹' + (body.amount / 100).toLocaleString('en-IN'), body.orderId);
  }

  async function startCheckout(btn) {
    if (checkoutInFlight) return;
    var itemId = btn.getAttribute('data-item-id');
    if (!backendConfigured()) {
      openPayModal(btn.getAttribute('data-item'), btn.getAttribute('data-price'), null);
      return;
    }
    if (!getToken()) {
      setPending(itemId);
      markReturnShop(location.hash === '#shop' || document.body.classList.contains('shop-only'));
      openAuth('');
      return;
    }

    checkoutInFlight = true;
    try {
      await startManualFallback(btn, itemId);
    } finally {
      checkoutInFlight = false;
    }
  }

  getGatewayConfig().then(function (cfg) {
    if (cfg && cfg.prices) hydrateShopPrices(cfg.prices);
  });

  document.querySelectorAll('.buy-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      startCheckout(btn).catch(function (err) {
        console.error(err);
        if (window.chaiToast) window.chaiToast(err.message || 'Something went wrong — try again.', true);
      });
    });
  });

  function trackVisit() {
    if (!backendConfigured()) return;
    var headers = { 'Content-Type': 'application/json' };
    var t = getToken();
    if (t) headers.Authorization = 'Bearer ' + t;
    fetch(BACKEND_URL + '/api/visit', {
      method: 'POST',
      credentials: 'include',
      headers: headers,
      body: JSON.stringify({ path: location.pathname || '/' })
    }).catch(function () {});
  }

  checkSession();
  trackVisit();
})();
