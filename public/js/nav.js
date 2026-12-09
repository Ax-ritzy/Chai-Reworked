// Chai Lounge — Navigation, Liquid Glass Bubble Scrollspy, Mobile Drawer & Toast
(function () {
  var navToggle = document.getElementById('navToggle');
  var drawer = document.getElementById('mobileDrawer');
  var toastEl = document.getElementById('chaiToast');
  var toastTimer = null;

  window.chaiToast = function (message, isError) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.className = 'toast show' + (isError ? ' err' : '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('show');
    }, 2800);
  };

  function setDrawerOpen(open) {
    if (!drawer || !navToggle) return;
    drawer.classList.toggle('open', open);
    if (open) drawer.removeAttribute('hidden');
    else drawer.setAttribute('hidden', '');
    navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    navToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    if (navToggle.classList.contains('nav-menu-btn')) {
      navToggle.textContent = open ? 'Close' : 'Menu';
    }
  }

  if (navToggle && drawer) {
    navToggle.addEventListener('click', function () {
      var isOpen = drawer.classList.contains('open');
      setDrawerOpen(!isOpen);
    });

    drawer.querySelectorAll('a').forEach(function (link) {
      link.addEventListener('click', function () {
        setDrawerOpen(false);
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && drawer.classList.contains('open')) {
        setDrawerOpen(false);
        navToggle.focus();
      }
    });
  }

  // Copy Discord invite button
  var copyInviteBtn = document.getElementById('copyInviteBtn');
  if (copyInviteBtn) {
    copyInviteBtn.addEventListener('click', function () {
      var inviteUrl = 'https://discord.gg/U5NhJ76Rxc';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(inviteUrl).then(function () {
          window.chaiToast('Invite link copied: discord.gg/U5NhJ76Rxc');
        }).catch(function () {
          window.chaiToast('Invite: discord.gg/U5NhJ76Rxc');
        });
      } else {
        window.chaiToast('Invite: discord.gg/U5NhJ76Rxc');
      }
    });
  }

  // Outer Liquid Glass Capsule + Layered Corner-Fade View Controller
  var reduceMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var navIndexEl = document.getElementById('navIndex');
  var navBubbleEl = document.getElementById('navBubble');
  var navLinks = Array.prototype.slice.call(document.querySelectorAll('.nav-index a'));
  var viewOrder = ['intro', 'brewing', 'menu', 'notes', 'shop'];
  var currentViewId = 'intro';
  var activeTransitionAnims = [];
  var transitionCleanupTimer = null;
  var transitionToken = 0;

  function moveNavBubble(targetId, instant) {
    if (!navLinks.length) return;
    currentViewId = targetId || 'intro';
    var activeLink = null;
    navLinks.forEach(function (a) {
      var match = a.getAttribute('href') === '#' + currentViewId;
      a.classList.toggle('is-current', match);
      if (match) activeLink = a;
    });
    if (navBubbleEl && activeLink && navIndexEl && navIndexEl.offsetParent !== null) {
      var navRect = navIndexEl.getBoundingClientRect();
      var linkRect = activeLink.getBoundingClientRect();
      var x = linkRect.left - navRect.left - navIndexEl.clientLeft;
      var w = linkRect.width;
      if (instant) {
        navBubbleEl.style.transition = 'none';
      }
      navBubbleEl.style.width = w.toFixed(2) + 'px';
      navBubbleEl.style.transform = 'translate3d(' + x.toFixed(2) + 'px, 0, 0)';
      navBubbleEl.style.opacity = '1';
      if (instant) {
        void navBubbleEl.offsetWidth;
        navBubbleEl.style.transition = '';
      }
    }
  }

  function getViewLayer(viewId) {
    return document.querySelector('.view-layer[data-view="' + viewId + '"]');
  }

  function clearLayerStyles(layer) {
    if (!layer) return;
    layer.classList.remove('is-leaving', 'is-entering');
    layer.style.position = '';
    layer.style.top = '';
    layer.style.left = '';
    layer.style.width = '';
    layer.style.zIndex = '';
    layer.style.opacity = '';
    layer.style.transform = '';
    layer.style.clipPath = '';
    layer.style.pointerEvents = '';
  }

  function settleAllLayers(keepViewId) {
    if (transitionCleanupTimer) {
      clearTimeout(transitionCleanupTimer);
      transitionCleanupTimer = null;
    }
    while (activeTransitionAnims.length) {
      var anim = activeTransitionAnims.pop();
      try { anim.cancel(); } catch (e) {}
    }
    document.querySelectorAll('.view-layer').forEach(function (layer) {
      var vid = layer.getAttribute('data-view');
      clearLayerStyles(layer);
      if (vid === keepViewId) {
        layer.removeAttribute('hidden');
        layer.classList.add('is-active-view');
      } else {
        layer.classList.remove('is-active-view');
        layer.setAttribute('hidden', '');
      }
    });
  }

  function viewIdFromHash(rawHash) {
    var cleaned = String(rawHash || '').replace(/^#/, '');
    if (!cleaned || cleaned === 'top') return 'intro';
    if (cleaned === 'noticeboard') return 'notes';
    return viewOrder.indexOf(cleaned) !== -1 ? cleaned : null;
  }

  function syncUrlHash(targetId) {
    if (!window.history || !window.history.pushState) return;
    var nextHash = targetId === 'intro' ? '#intro' : ('#' + targetId);
    if (window.location.hash !== nextHash) {
      try {
        window.history.pushState(null, '', nextHash);
      } catch (e) {}
    }
  }

  function switchView(targetId, opts) {
    opts = opts || {};
    var toLayer = getViewLayer(targetId);
    var targetIdx = viewOrder.indexOf(targetId);
    if (!toLayer || targetIdx === -1) return false;

    setDrawerOpen(false);
    var instant = Boolean(opts.instant || reduceMotion);

    if (targetId === currentViewId) {
      settleAllLayers(currentViewId);
      if (opts.scrollToTop !== false && window.scrollY > 0) {
        window.scrollTo({ top: 0, behavior: instant ? 'auto' : 'smooth' });
      }
      moveNavBubble(currentViewId, true);
      if (opts.updateHash) syncUrlHash(targetId);
      return true;
    }

    settleAllLayers(currentViewId);

    var fromId = currentViewId;
    var fromIdx = viewOrder.indexOf(fromId);
    var fromLayer = getViewLayer(fromId);
    var fromRect = fromLayer ? fromLayer.getBoundingClientRect() : null;

    currentViewId = targetId;
    if (opts.updateHash !== false) syncUrlHash(targetId);
    moveNavBubble(targetId, instant);

    if (instant || !fromLayer || !fromRect || typeof toLayer.animate !== 'function') {
      settleAllLayers(targetId);
      if (opts.scrollToTop !== false) window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
      if (typeof window.chaiOnViewSwitch === 'function') window.chaiOnViewSwitch(toLayer, targetId);
      return true;
    }

    var myToken = ++transitionToken;
    var forward = targetIdx >= fromIdx;
    var isCompact = window.innerWidth <= 820;

    if (isCompact) {
      clearLayerStyles(fromLayer);
      fromLayer.classList.remove('is-active-view');
      fromLayer.setAttribute('hidden', '');

      toLayer.removeAttribute('hidden');
      toLayer.classList.add('is-active-view', 'is-entering');
      if (opts.scrollToTop !== false) {
        window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
      }
      if (typeof window.chaiOnViewSwitch === 'function') window.chaiOnViewSwitch(toLayer, targetId);

      var compactAnim = toLayer.animate([
        { opacity: 0.2, transform: 'translate3d(' + (forward ? 16 : -16) + 'px, 8px, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' }
      ], {
        duration: 210,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'both'
      });
      activeTransitionAnims.push(compactAnim);

      function finishCompact() {
        if (myToken !== transitionToken) return;
        settleAllLayers(targetId);
      }
      compactAnim.onfinish = finishCompact;
      transitionCleanupTimer = setTimeout(finishCompact, 260);
      return true;
    }

    fromLayer.classList.remove('is-active-view');
    fromLayer.classList.add('is-leaving');
    fromLayer.style.top = fromRect.top + 'px';
    fromLayer.style.left = fromRect.left + 'px';
    fromLayer.style.width = fromRect.width + 'px';

    toLayer.removeAttribute('hidden');
    toLayer.classList.add('is-active-view', 'is-entering');
    if (opts.scrollToTop !== false) {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }
    if (typeof window.chaiOnViewSwitch === 'function') window.chaiOnViewSwitch(toLayer, targetId);

    var stageH = Math.max(window.innerHeight, toLayer.offsetHeight || window.innerHeight);
    var cornerY = Math.max(240, Math.min(window.innerHeight - 64, toLayer.offsetHeight || window.innerHeight));
    var origin = forward ? ('100% ' + cornerY + 'px') : ('0% ' + cornerY + 'px');
    var maxRadius = Math.ceil(Math.hypot(window.innerWidth, stageH)) + 140;
    var enterX = forward ? 44 : -44;
    var leaveX = forward ? -24 : 24;

    var leaveAnim = fromLayer.animate([
      { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
      { opacity: 0, transform: 'translate3d(' + leaveX + 'px, -12px, 0) scale(0.985)' }
    ], {
      duration: 260,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'both'
    });

    leaveAnim.onfinish = function () {
      if (myToken !== transitionToken) return;
      clearLayerStyles(fromLayer);
      fromLayer.classList.remove('is-active-view');
      fromLayer.setAttribute('hidden', '');
    };

    var enterAnim = toLayer.animate([
      {
        opacity: 0.08,
        transform: 'translate3d(' + enterX + 'px, 24px, 0)',
        clipPath: 'circle(42px at ' + origin + ')'
      },
      {
        opacity: 1,
        transform: 'translate3d(0, 0, 0)',
        clipPath: 'circle(' + maxRadius + 'px at ' + origin + ')'
      }
    ], {
      duration: 420,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'both'
    });

    activeTransitionAnims.push(leaveAnim, enterAnim);

    function finishTransition() {
      if (myToken !== transitionToken) return;
      settleAllLayers(targetId);
    }

    enterAnim.onfinish = finishTransition;
    transitionCleanupTimer = setTimeout(finishTransition, 490);
    return true;
  }

  window.chaiSwitchView = switchView;

  document.addEventListener('click', function (e) {
    var anchor = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (!anchor) return;
    var href = anchor.getAttribute('href') || '';
    if (anchor.classList.contains('scroll-cue') && href === '#intro') {
      e.preventDefault();
      if (currentViewId !== 'intro') {
        switchView('intro', { instant: true, updateHash: true, scrollToTop: false });
      }
      var introTarget = document.getElementById('intro');
      if (introTarget) {
        introTarget.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      }
      return;
    }
    var viewId = viewIdFromHash(href);
    if (!viewId) return;
    e.preventDefault();
    switchView(viewId, { updateHash: true, scrollToTop: true });
  });

  function syncFromLocationHash() {
    var nextId = viewIdFromHash(window.location.hash) || 'intro';
    if (nextId !== currentViewId) {
      switchView(nextId, { updateHash: false, scrollToTop: true });
    }
  }

  window.addEventListener('hashchange', syncFromLocationHash);
  window.addEventListener('popstate', syncFromLocationHash);

  window.addEventListener('resize', function () {
    moveNavBubble(currentViewId, true);
  }, { passive: true });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () {
      moveNavBubble(currentViewId, true);
    }).catch(function () {});
  }

  var initialHashView = viewIdFromHash(window.location.hash);
  switchView(initialHashView || 'intro', {
    instant: true,
    updateHash: false,
    scrollToTop: Boolean(initialHashView && initialHashView !== 'intro')
  });
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(function () {
      moveNavBubble(currentViewId, true);
    });
  }

  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }
})();
