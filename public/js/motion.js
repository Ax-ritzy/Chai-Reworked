// Chai Lounge — 60+ FPS Hardware-Accelerated WAAPI Motion & Zero-Reflow GPU Spotlight
(function () {
  var base = 47;
  var tokenEls = [
    document.getElementById('tokenNum'),
    document.getElementById('tokenNum2'),
    document.getElementById('tokenNum3')
  ];
  setInterval(function () {
    base += 1;
    tokenEls.forEach(function (el, i) {
      if (el) el.textContent = String(base + i).padStart(3, '0');
    });
  }, 9000);

  // Zero-reflow GPU-composited pointer spotlight (caches rect on enter, transforms via rAF)
  document.querySelectorAll('.bento-tile, .discord-console, .shop-spotlight, .shop-card').forEach(function (card) {
    card.classList.add('has-spotlight');
    var spot = document.createElement('span');
    spot.className = 'card-spotlight';
    spot.setAttribute('aria-hidden', 'true');
    card.prepend(spot);

    var rect = null;
    var rafId = null;
    var px = 0;
    var py = 0;

    card.addEventListener('pointerenter', function () {
      rect = card.getBoundingClientRect();
    }, { passive: true });

    card.addEventListener('pointermove', function (e) {
      if (!rect) rect = card.getBoundingClientRect();
      px = e.clientX - rect.left;
      py = e.clientY - rect.top;
      if (rafId) return;
      rafId = requestAnimationFrame(function () {
        spot.style.transform = 'translate3d(' + px + 'px,' + py + 'px,0)';
        rafId = null;
      });
    }, { passive: true });

    card.addEventListener('pointerleave', function () {
      rect = null;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }, { passive: true });
    window.addEventListener('scroll', function () { rect = null; }, { passive: true });
  });

  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var a = window.anime;

  // Section image dim-to-light cursor glow (.photo-plate / .counter-photo-frame)
  document.querySelectorAll('.photo-plate').forEach(function (plate) {
    var pRect = null;
    var pRaf = null;
    var px = 0;
    var py = 0;

    plate.addEventListener('pointerenter', function () {
      pRect = plate.getBoundingClientRect();
      plate.classList.add('is-photo-lit');
    }, { passive: true });

    plate.addEventListener('pointermove', function (e) {
      if (!pRect) pRect = plate.getBoundingClientRect();
      px = e.clientX - pRect.left;
      py = e.clientY - pRect.top;
      if (pRaf) return;
      pRaf = requestAnimationFrame(function () {
        plate.style.setProperty('--img-mx', Math.round(px) + 'px');
        plate.style.setProperty('--img-my', Math.round(py) + 'px');
        pRaf = null;
      });
    }, { passive: true });

    plate.addEventListener('pointerleave', function () {
      pRect = null;
      plate.classList.remove('is-photo-lit');
      if (pRaf) {
        cancelAnimationFrame(pRaf);
        pRaf = null;
      }
    }, { passive: true });

    window.addEventListener('scroll', function () { pRect = null; }, { passive: true });
  });

  // /Wordlightup — Localized ~3-4 char cursor-diameter border-edge glow (never lights entire words)
  function getTargetGlowRadius(el) {
    var fontPx = 44;
    if (typeof window.getComputedStyle === 'function' && el) {
      try {
        var parsed = parseFloat(window.getComputedStyle(el).fontSize);
        if (Number.isFinite(parsed) && parsed > 0) fontPx = parsed;
      } catch (e) {}
    }
    // ~3.5 character diameter (~1.8x fontSize diameter -> ~1.0x-1.15x radius)
    return Math.max(34, Math.min(78, Math.round(fontPx * 1.12)));
  }

  function splitTextNodesForWordLightUp(rootEl) {
    if (!rootEl || rootEl.getAttribute('data-wordlightup-ready') === '1') return [];
    var originalText = (rootEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (originalText && !rootEl.getAttribute('aria-label')) {
      rootEl.setAttribute('aria-label', originalText);
    }

    var targetRadius = getTargetGlowRadius(rootEl);
    var chars = [];
    function walk(node) {
      var childNodes = Array.prototype.slice.call(node.childNodes || []);
      childNodes.forEach(function (child) {
        if (child.nodeType === 3) {
          var text = child.nodeValue || '';
          if (!text) return;
          var parts = text.split(/(\s+)/);
          var frag = document.createDocumentFragment();
          parts.forEach(function (part) {
            if (!part) return;
            if (/^\s+$/.test(part)) {
              frag.appendChild(document.createTextNode(part));
              return;
            }
            var wordSpan = document.createElement('span');
            wordSpan.className = 'wl-word';
            wordSpan.setAttribute('aria-hidden', 'true');
            for (var i = 0; i < part.length; i += 1) {
              var ch = part[i];
              var chSpan = document.createElement('span');
              chSpan.className = 'wl-ch';
              chSpan.textContent = ch;
              wordSpan.appendChild(chSpan);
              chars.push({ el: chSpan, radius: targetRadius, cx: 0, cy: 0, glow: 0 });
            }
            frag.appendChild(wordSpan);
          });
          node.replaceChild(frag, child);
        } else if (child.nodeType === 1) {
          walk(child);
        }
      });
    }

    walk(rootEl);
    rootEl.classList.add('wl-target');
    rootEl.setAttribute('data-wordlightup-ready', '1');
    return chars;
  }

  function initWordLightUp(targetSelectorOrEls, zoneEl) {
    var targets = typeof targetSelectorOrEls === 'string'
      ? Array.prototype.slice.call(document.querySelectorAll(targetSelectorOrEls))
      : (Array.isArray(targetSelectorOrEls) ? targetSelectorOrEls : [targetSelectorOrEls]);
    targets = targets.filter(Boolean);
    if (!targets.length) return [];

    var glyphs = [];
    targets.forEach(function (el) {
      glyphs = glyphs.concat(splitTextNodesForWordLightUp(el));
    });
    if (!glyphs.length) return [];

    var host = zoneEl || targets[0].parentElement || targets[0];
    if (!host) return glyphs;

    var rectsDirty = true;
    var pointerActive = false;
    var cursorX = 0;
    var cursorY = 0;
    var rafPending = false;
    var bounds = null;
    var maxRadius = 56;

    function measureGlyphs() {
      var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      glyphs.forEach(function (g) {
        if (typeof g.el.getBoundingClientRect !== 'function') return;
        var r = g.el.getBoundingClientRect();
        g.cx = r.left + r.width / 2;
        g.cy = r.top + r.height / 2;
        if ((g.radius || 50) > maxRadius) maxRadius = g.radius || 50;
        if (r.left < minX) minX = r.left;
        if (r.top < minY) minY = r.top;
        if (r.right > maxX) maxX = r.right;
        if (r.bottom > maxY) maxY = r.bottom;
      });
      bounds = minX <= maxX ? { left: minX, top: minY, right: maxX, bottom: maxY } : null;
      rectsDirty = false;
    }

    function clearZoneGlow() {
      glyphs.forEach(function (g) {
        if (g.glow !== 0) {
          g.glow = 0;
          if (g.el.style && typeof g.el.style.setProperty === 'function') {
            g.el.style.setProperty('--wl-glow', '0');
          }
        }
      });
    }

    function paintGlow() {
      rafPending = false;
      if (!pointerActive) {
        clearZoneGlow();
        return;
      }

      if (rectsDirty) measureGlyphs();
      if (bounds && (
        cursorX < bounds.left - maxRadius ||
        cursorX > bounds.right + maxRadius ||
        cursorY < bounds.top - maxRadius ||
        cursorY > bounds.bottom + maxRadius
      )) {
        clearZoneGlow();
        return;
      }

      glyphs.forEach(function (g) {
        var dx = cursorX - g.cx;
        var dy = cursorY - g.cy;
        var dist = Math.hypot(dx, dy);
        var radius = g.radius || 50;
        var nextGlow = dist < radius ? Math.pow(1 - dist / radius, 1.65) : 0;
        if (Math.abs(nextGlow - g.glow) > 0.02 || (nextGlow === 0 && g.glow !== 0)) {
          g.glow = nextGlow;
          if (g.el.style && typeof g.el.style.setProperty === 'function') {
            g.el.style.setProperty('--wl-glow', nextGlow === 0 ? '0' : nextGlow.toFixed(3));
          }
        }
      });
    }

    function schedulePaint() {
      if (!rafPending) {
        rafPending = true;
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(paintGlow);
        } else {
          paintGlow();
        }
      }
    }

    host.addEventListener('pointerenter', function () {
      rectsDirty = true;
    }, { passive: true });

    host.addEventListener('pointermove', function (e) {
      pointerActive = true;
      cursorX = e.clientX || 0;
      cursorY = e.clientY || 0;
      schedulePaint();
    }, { passive: true });

    host.addEventListener('pointerleave', function () {
      pointerActive = false;
      schedulePaint();
    }, { passive: true });

    dirtyHooks.push(function () { rectsDirty = true; });
    return glyphs;
  }

  var dirtyHooks = [];
  function markAllWordRectsDirty() {
    for (var i = 0; i < dirtyHooks.length; i += 1) dirtyHooks[i]();
  }
  window.addEventListener('scroll', markAllWordRectsDirty, { passive: true });
  window.addEventListener('resize', markAllWordRectsDirty, { passive: true });

  window.chaiWordLightUp = initWordLightUp;

  // One-time Up-to-Bottom Glow Gradient Push-Down Animation across Wordings
  function playGlowFlow(targetOrList) {
    var list = [];
    if (!targetOrList) {
      list = Array.prototype.slice.call(document.querySelectorAll('.wl-target'));
    } else if (typeof targetOrList === 'string') {
      list = Array.prototype.slice.call(document.querySelectorAll(targetOrList));
    } else if (typeof targetOrList.length === 'number' && !targetOrList.nodeType) {
      list = Array.prototype.slice.call(targetOrList);
    } else {
      list = [targetOrList];
    }

    var targets = list.filter(function (el) {
      return el &&
        el.getAttribute('data-glow-flowed') !== '1' &&
        !(el.closest && el.closest('[hidden]'));
    });
    if (!targets.length) return false;

    targets.forEach(function (el) {
      el.setAttribute('data-glow-flowed', '1');
    });
    if (reduced) return false;

    var chars = [];
    var minY = Infinity;
    var maxY = -Infinity;
    targets.forEach(function (el) {
      Array.prototype.slice.call(el.querySelectorAll('.wl-ch')).forEach(function (chEl, idx) {
        var r = typeof chEl.getBoundingClientRect === 'function' ? chEl.getBoundingClientRect() : null;
        var cy = (r && (r.height > 0 || r.top !== 0)) ? (r.top + r.height / 2) : (idx * 8);
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        chars.push({ el: chEl, cy: cy, lastVal: 0 });
      });
    });
    if (!chars.length) return false;

    var spanY = Math.max(maxY - minY, 24);
    chars.forEach(function (c) {
      c.ny = (c.cy - minY) / spanY;
    });

    var DURATION = 1250;
    var BAND = 0.34;
    var startTs = null;

    function step(ts) {
      if (startTs === null) startTs = ts;
      var elapsed = Math.max(0, ts - startTs);
      var t = Math.min(1, elapsed / DURATION);
      // Smooth single up-to-bottom text-fill push wave (-0.26 -> 1.26)
      var eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      var sweepY = -0.26 + eased * 1.52;

      chars.forEach(function (c) {
        var dist = Math.abs(c.ny - sweepY);
        var next = (t >= 1 || dist >= BAND) ? 0 : Math.pow(1 - dist / BAND, 1.55);
        if (Math.abs(next - c.lastVal) > 0.015 || (next === 0 && c.lastVal !== 0)) {
          c.lastVal = next;
          if (c.el.style) {
            if (next === 0 && typeof c.el.style.removeProperty === 'function') {
              c.el.style.removeProperty('--wl-sweep');
            } else if (typeof c.el.style.setProperty === 'function') {
              c.el.style.setProperty('--wl-sweep', next === 0 ? '0' : next.toFixed(3));
            }
          }
        }
      });

      if (t < 1 && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(step);
      }
    }

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(step);
    } else {
      step(DURATION);
    }
    return true;
  }

  window.chaiPlayGlowFlow = playGlowFlow;

  // Apply /Wordlightup across hero intro, Section 01 wording, and editorial headers
  initWordLightUp('.hero-canvas .hero-display, .hero-canvas .hero-copy-col p', document.querySelector('.hero-canvas'));
  initWordLightUp('#intro-title, .intro-lead', document.querySelector('#intro .intro-spread'));
  initWordLightUp('#online-title', document.querySelector('#menu .ledger-head'));
  initWordLightUp('#shop-title, .shop-grid-sub', document.querySelector('#shop .shop-grid-head'));
  initWordLightUp('footer h2', document.querySelector('footer'));

  // Continuous rAF-Lerped Edge-Aware Blur Loop (single source of truth; zero IO race)
  var focalBlurSet = new Set(Array.prototype.slice.call(document.querySelectorAll(
    '.hero-meta-bar, .hero-sculpture, .hero-floor, .chapter-rail, .intro-statement > h2, .intro-statement > .intro-lead, .counter-photo-frame, .stat-datum, .ledger-head, .shop-grid-head'
  )));
  var scrollBlurTargets = Array.prototype.slice.call(document.querySelectorAll(
    '.hero-meta-bar, .hero-sculpture, .hero-floor, .chapter-rail, .intro-statement > h2, .intro-statement > .intro-lead, .counter-photo-frame, .stat-datum, .brew-ledger, .vc-live-header, .vc-live-grid, .ledger-head, .notes-block, .note-row, .shop-grid-head, .shop-row, .bento-tile, .shop-spotlight, .shop-card, footer .wrap'
  ));
  scrollBlurTargets.forEach(function (el) {
    if (focalBlurSet.has(el)) el.setAttribute('data-scroll-focal', '1');
  });

  // Buttons inside sections zoom-to-position + slow fade on entry (and reset offscreen)
  var buttonZoomTargets = Array.prototype.slice.call(document.querySelectorAll(
    '#intro .copy-inline, #intro .brew-tab, #intro .vinyl-strip, .chapter .link-quiet, .chapter .btn-architectural, footer .btn-architectural, footer .ticket, footer .replay-ritual-btn'
  ));

  function isElementInHiddenView(el) {
    var view = el && el.closest ? el.closest('.view-layer') : null;
    if (view) return view.hasAttribute('hidden');
    return Boolean(el && el.closest && el.closest('[hidden]'));
  }

  function setBtnZoom(el, state, delayMs) {
    if (!el) return;
    if (reduced) {
      if (el.style.transitionDelay) el.style.transitionDelay = '';
      if (el.getAttribute('data-btn-zoom') !== 'visible') el.setAttribute('data-btn-zoom', 'visible');
      return;
    }
    if (state === 'visible') {
      if (el.getAttribute('data-btn-zoom') === 'visible') return;
      if (delayMs) el.style.transitionDelay = delayMs + 'ms';
      el.setAttribute('data-btn-zoom', 'visible');
      setTimeout(function () {
        if (el.getAttribute('data-btn-zoom') === 'visible' && el.style.transitionDelay) {
          el.style.transitionDelay = '';
        }
      }, (delayMs || 0) + 900);
    } else if (el.getAttribute('data-btn-zoom') !== 'pending') {
      if (el.style.transitionDelay) el.style.transitionDelay = '';
      el.setAttribute('data-btn-zoom', 'pending');
    }
  }

  function triggerFlowForContainer(containerEl) {
    if (!containerEl) return;
    var flowTargets = [];
    if (containerEl.classList && containerEl.classList.contains('wl-target') && containerEl.getAttribute('data-glow-flowed') !== '1') {
      flowTargets.push(containerEl);
    }
    if (typeof containerEl.querySelectorAll === 'function') {
      Array.prototype.slice.call(containerEl.querySelectorAll('.wl-target:not([data-glow-flowed="1"])')).forEach(function (w) {
        flowTargets.push(w);
      });
    }
    if (flowTargets.length) {
      setTimeout(function () {
        playGlowFlow(flowTargets);
      }, 140);
    }
  }

  function applyBlurState(el, vis) {
    if (!el || !el.style) return;
    var clamped = Math.max(0, Math.min(1, vis));
    if (clamped >= 0.992) {
      if (el.style.getPropertyValue('--scroll-vis')) {
        if (typeof el.style.removeProperty === 'function') el.style.removeProperty('--scroll-vis');
        else el.style.setProperty('--scroll-vis', '1');
      }
      if (el.getAttribute('data-scroll-blur') !== 'visible') {
        el.setAttribute('data-scroll-blur', 'visible');
      }
      triggerFlowForContainer(el);
    } else if (clamped <= 0.015) {
      if (typeof el.style.setProperty === 'function' && el.style.getPropertyValue('--scroll-vis') !== '0.00') {
        el.style.setProperty('--scroll-vis', '0.00');
      }
      if (el.getAttribute('data-scroll-blur') !== 'pending') {
        el.setAttribute('data-scroll-blur', 'pending');
      }
    } else {
      var formatted = clamped.toFixed(2);
      if (typeof el.style.setProperty === 'function' && el.style.getPropertyValue('--scroll-vis') !== formatted) {
        el.style.setProperty('--scroll-vis', formatted);
      }
      if (el.getAttribute('data-scroll-blur') !== 'visible') {
        el.setAttribute('data-scroll-blur', 'visible');
      }
      if (clamped >= 0.45) triggerFlowForContainer(el);
    }
  }

  function computeEdgeVisibilityFromRect(r, vh) {
    if (!r || r.width <= 0 || r.height <= 0) return 0;
    if (r.bottom <= 4 || r.top >= vh) return 0;
    var visiblePx = Math.min(r.bottom, vh) - Math.max(r.top, 48);
    if (visiblePx >= vh * 0.56) return 1;
    var topBand = Math.min(Math.max(r.height * 0.58, 90), vh * 0.3);
    var topVis = r.top >= 52 ? 1 : Math.max(0, Math.min(1, (r.bottom - 38) / topBand));
    var botBand = Math.min(Math.max(r.height * 0.58, 100), vh * 0.3);
    var botVis = r.bottom <= vh + 6 ? 1 : Math.max(0, Math.min(1, (vh - r.top) / botBand));
    var raw = Math.min(topVis, botVis);
    return raw * raw * (3 - 2 * raw);
  }

  var blurStateMap = new WeakMap();
  scrollBlurTargets.forEach(function (el) {
    blurStateMap.set(el, { cur: 1, target: 1 });
  });

  var lerpRafId = null;
  var lastLerpTs = 0;

  function stepBlurLerp(ts) {
    lerpRafId = null;
    if (!lastLerpTs) lastLerpTs = ts || Date.now();
    var nowTs = ts || Date.now();
    var dt = Math.min(48, Math.max(8, nowTs - lastLerpTs));
    lastLerpTs = nowTs;
    // Frame-rate independent exponential smoothing (~0.18 per 16ms frame -> ~320ms silky fade)
    var alpha = 1 - Math.pow(0.81, dt / 16.67);
    var anyPending = false;

    for (var i = 0; i < scrollBlurTargets.length; i += 1) {
      var el = scrollBlurTargets[i];
      var st = blurStateMap.get(el);
      if (!st) continue;
      var diff = st.target - st.cur;
      if (Math.abs(diff) <= 0.015) {
        if (st.cur !== st.target) {
          st.cur = st.target;
          applyBlurState(el, st.cur);
        }
      } else {
        st.cur += diff * alpha;
        applyBlurState(el, st.cur);
        anyPending = true;
      }
    }

    if (anyPending && typeof requestAnimationFrame === 'function') {
      lerpRafId = requestAnimationFrame(stepBlurLerp);
    } else {
      lastLerpTs = 0;
    }
  }

  // Batched READ pass followed by target updates + single rAF lerp
  function syncViewportBlurState(elements, immediate) {
    var vh = window.innerHeight || 900;
    var isRitualOpen = document.documentElement && document.documentElement.classList &&
      document.documentElement.classList.contains('is-ritual-active');

    var measurements = [];
    for (var i = 0; i < elements.length; i += 1) {
      var el = elements[i];
      if (isRitualOpen && el.closest && el.closest('.hero-stage')) continue;
      if (isElementInHiddenView(el)) {
        measurements.push({ el: el, vis: 0, hiddenView: true });
        continue;
      }
      var r = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
      measurements.push({ el: el, vis: computeEdgeVisibilityFromRect(r, vh), hiddenView: false });
    }

    var needsLerp = false;
    for (var j = 0; j < measurements.length; j += 1) {
      var item = measurements[j];
      var st = blurStateMap.get(item.el);
      if (!st) continue;
      st.target = item.vis;
      if (immediate || item.hiddenView || typeof requestAnimationFrame !== 'function') {
        st.cur = item.vis;
        applyBlurState(item.el, st.cur);
      } else if (Math.abs(st.target - st.cur) > 0.015) {
        needsLerp = true;
      } else if (st.cur !== st.target) {
        st.cur = st.target;
        applyBlurState(item.el, st.cur);
      }
    }

    if (needsLerp && !lerpRafId && typeof requestAnimationFrame === 'function') {
      lastLerpTs = 0;
      lerpRafId = requestAnimationFrame(stepBlurLerp);
    }
  }

  function syncButtonZoomState(buttons) {
    var vh = window.innerHeight || 900;
    var measurements = [];
    for (var i = 0; i < buttons.length; i += 1) {
      var btn = buttons[i];
      if (isElementInHiddenView(btn)) {
        measurements.push({ btn: btn, inView: false });
        continue;
      }
      var r = typeof btn.getBoundingClientRect === 'function' ? btn.getBoundingClientRect() : null;
      var inView = Boolean(r && r.width > 0 && r.height > 0 && r.top < vh * 0.96 && r.bottom > 28);
      measurements.push({ btn: btn, inView: inView });
    }
    var idx = 0;
    for (var j = 0; j < measurements.length; j += 1) {
      var m = measurements[j];
      if (m.inView) {
        setBtnZoom(m.btn, 'visible', idx * 55);
        idx += 1;
      } else {
        setBtnZoom(m.btn, 'pending', 0);
      }
    }
  }

  var scrollRafPending = false;
  var scrollSettleTimer = null;
  function flushScrollSync() {
    scrollRafPending = false;
    if (scrollBlurTargets.length) syncViewportBlurState(scrollBlurTargets, false);
    if (buttonZoomTargets.length) syncButtonZoomState(buttonZoomTargets);
  }
  function scheduleScrollSync() {
    if (scrollSettleTimer) clearTimeout(scrollSettleTimer);
    scrollSettleTimer = setTimeout(flushScrollSync, 120);
    if (scrollRafPending) return;
    scrollRafPending = true;
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flushScrollSync);
    else flushScrollSync();
  }

  // Smooth fade-in whenever switching to a new page/view via nav.js
  window.chaiOnViewSwitch = function (toLayer) {
    if (!toLayer || reduced) return;
    var layerTargets = scrollBlurTargets.filter(function (el) { return toLayer.contains(el); });
    var layerButtons = buttonZoomTargets.filter(function (btn) { return toLayer.contains(btn); });
    layerTargets.forEach(function (el) {
      var st = blurStateMap.get(el);
      if (st) { st.cur = 0; st.target = 0; }
      applyBlurState(el, 0);
    });
    layerButtons.forEach(function (btn) {
      setBtnZoom(btn, 'pending', 0);
    });
    var runEnter = function () {
      syncViewportBlurState(layerTargets, false);
      syncButtonZoomState(layerButtons);
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function () { requestAnimationFrame(runEnter); });
    } else {
      runEnter();
    }
  };

  if (scrollBlurTargets.length) {
    if (reduced) {
      scrollBlurTargets.forEach(function (el) {
        var st = blurStateMap.get(el);
        if (st) { st.cur = 1; st.target = 1; }
        applyBlurState(el, 1);
      });
    } else {
      syncViewportBlurState(scrollBlurTargets, true);
      window.addEventListener('scroll', scheduleScrollSync, { passive: true });
      document.addEventListener('scroll', scheduleScrollSync, { passive: true });
      if ('onscrollend' in window) {
        window.addEventListener('scrollend', flushScrollSync, { passive: true });
      }
      window.addEventListener('resize', scheduleScrollSync, { passive: true });
      window.addEventListener('hashchange', function () {
        setTimeout(flushScrollSync, 60);
      });
      if ('IntersectionObserver' in window) {
        var blurWakeObserver = new IntersectionObserver(function () {
          scheduleScrollSync();
        }, { threshold: [0, 0.05, 0.5, 1] });
        scrollBlurTargets.forEach(function (el) { blurWakeObserver.observe(el); });
      }
    }
  }

  if (buttonZoomTargets.length) {
    if (reduced || !('IntersectionObserver' in window)) {
      buttonZoomTargets.forEach(function (btn) { btn.setAttribute('data-btn-zoom', 'visible'); });
    } else {
      buttonZoomTargets.forEach(function (btn) { btn.setAttribute('data-btn-zoom', 'pending'); });
      var btnObserver = new IntersectionObserver(function (entries) {
        var entering = [];
        entries.forEach(function (entry) {
          var isHiddenView = Boolean(entry.target.closest && entry.target.closest('[hidden]'));
          if (entry.isIntersecting && !isHiddenView) {
            entering.push(entry.target);
          } else {
            setBtnZoom(entry.target, 'pending', 0);
          }
        });
        entering.forEach(function (btn, idx) {
          setBtnZoom(btn, 'visible', idx * 55);
        });
      }, { threshold: 0.05 });
      buttonZoomTargets.forEach(function (btn) { btnObserver.observe(btn); });
      syncButtonZoomState(buttonZoomTargets);
      window.addEventListener('hashchange', function () {
        setTimeout(function () { syncButtonZoomState(buttonZoomTargets); }, 60);
      });
    }
  }

  if (reduced || !a) return;

  // Prefer hardware-accelerated compositor WAAPI so motion runs at native display refresh (60-240Hz)
  var runAnim = (a.waapi && typeof a.waapi.animate === 'function')
    ? a.waapi.animate
    : (typeof a.animate === 'function' ? a.animate : null);
  if (!runAnim) return;

  var SILK_EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';

  try {
    var headlineEl = document.querySelector('h1.headline');
    if (headlineEl && typeof a.splitText === 'function') {
      var split = a.splitText(headlineEl, { words: { wrap: 'clip' } });
      if (split && split.words && split.words.length) {
        runAnim(split.words, {
          translate: ['0 100%', '0 0'],
          opacity: [0, 1],
          duration: 540,
          ease: SILK_EASE,
          delay: typeof a.stagger === 'function' ? a.stagger(42) : 0
        });
      }
    }

    if (document.querySelector('.hero-status-row')) {
      runAnim('.hero-status-row', {
        translate: ['0 10px', '0 0'],
        opacity: [0, 1],
        duration: 500,
        ease: SILK_EASE
      });
    }

    if (document.querySelector('.hero p.sub')) {
      runAnim('.hero p.sub', {
        translate: ['0 12px', '0 0'],
        opacity: [0, 1],
        duration: 520,
        delay: 110,
        ease: SILK_EASE
      });
    }

    if (document.querySelector('.hero-actions')) {
      runAnim('.hero-actions', {
        translate: ['0 12px', '0 0'],
        opacity: [0, 1],
        duration: 520,
        delay: 170,
        ease: SILK_EASE
      });
    }

    if (document.querySelector('.discord-console')) {
      runAnim('.discord-console', {
        translate: ['0 14px', '0 0'],
        scale: [0.985, 1],
        opacity: [0, 1],
        duration: 560,
        delay: 80,
        ease: SILK_EASE
      });
    }
  } catch (err) {
    // Graceful degradation
  }
})();
