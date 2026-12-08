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

  // Smooth WAAPI reveal batches without locking CSS hover transforms
  if ('IntersectionObserver' in window) {
    var revealTargets = document.querySelectorAll('.bento-tile, .shop-spotlight, .shop-card');
    var seen = new WeakSet();
    var io = new IntersectionObserver(function (entries) {
      var batch = [];
      entries.forEach(function (entry) {
        if (entry.isIntersecting && !seen.has(entry.target)) {
          seen.add(entry.target);
          batch.push(entry.target);
          io.unobserve(entry.target);
        }
      });
      if (batch.length) {
        runAnim(batch, {
          translate: ['0 14px', '0 0'],
          opacity: [0.6, 1],
          duration: 420,
          ease: SILK_EASE,
          delay: typeof a.stagger === 'function' ? a.stagger(48) : 0
        });
      }
    }, { threshold: 0.06 });

    revealTargets.forEach(function (el) { io.observe(el); });
  }
})();
