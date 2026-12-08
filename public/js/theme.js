// Chai Lounge — Dual-Brew Theme Switcher with Circular View Transition Spread
(function () {
  var STORAGE_KEY = 'chai_theme';
  var root = document.documentElement;
  var activeTransition = null;
  var transitionSeq = 0;
  var desiredTheme = 'dark';
  var pendingSuppressClick = false;
  var suppressClickTimer = null;

  function findThemeSwitchAtPoint(clientX, clientY) {
    if (typeof clientX !== 'number' || typeof clientY !== 'number') return null;
    if (clientX <= 0 && clientY <= 0) return null;
    var buttons = document.querySelectorAll('.brew-switch, .brew-toggle');
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      if (!btn || !btn.getBoundingClientRect) continue;
      var r = btn.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 &&
          clientX >= r.left && clientX <= r.right &&
          clientY >= r.top && clientY <= r.bottom) {
        return btn;
      }
    }
    return null;
  }

  function clearSuppressClick() {
    pendingSuppressClick = false;
    if (suppressClickTimer) {
      clearTimeout(suppressClickTimer);
      suppressClickTimer = null;
    }
  }

  function applyTheme(theme) {
    var mode = theme === 'milk' ? 'milk' : 'dark';
    desiredTheme = mode;
    root.setAttribute('data-theme', mode);
    try { localStorage.setItem(STORAGE_KEY, mode); } catch (e) {}

    var isMilk = mode === 'milk';
    var themeMeta = document.getElementById('themeColorMeta');
    if (themeMeta) themeMeta.setAttribute('content', isMilk ? '#ead8bc' : '#0e0804');

    var label = document.getElementById('themeLabel');
    var mobileLabel = document.getElementById('mobileThemeLabel');
    if (label) label.textContent = isMilk ? 'Milk Chai' : 'Black Tea';
    if (mobileLabel) mobileLabel.textContent = isMilk ? 'Milk Chai' : 'Black Tea';

    var heroImg = document.querySelector('#heroPortrait img');
    if (heroImg) {
      var targetSrc = isMilk ? 'public/assets/hero-kettle-light.jpg' : 'public/assets/hero-kettle.jpg';
      if (heroImg.getAttribute('src') !== targetSrc) {
        heroImg.setAttribute('src', targetSrc);
      }
    }

    document.querySelectorAll('.brew-switch, .brew-toggle').forEach(function (btn) {
      btn.setAttribute('aria-pressed', isMilk ? 'true' : 'false');
      btn.setAttribute('aria-label', isMilk ? 'Switch to Black Tea dark theme' : 'Switch to Milk Chai light theme');
    });
  }

  function toggleWithSpread(e) {
    var next = desiredTheme === 'milk' ? 'dark' : 'milk';
    desiredTheme = next;
    var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (activeTransition) {
      var prev = activeTransition;
      activeTransition = null;
      transitionSeq += 1;
      if (typeof prev.skipTransition === 'function') {
        try { prev.skipTransition(); } catch (err) {}
      }
      root.classList.remove('is-theme-spreading');
      applyTheme(next);
      if (window.chaiToast) {
        window.chaiToast(next === 'milk' ? 'Poured Milk Chai theme' : 'Switched to Black Tea theme');
      }
      return;
    }

    if (reduceMotion || typeof document.startViewTransition !== 'function') {
      applyTheme(next);
      if (window.chaiToast) {
        window.chaiToast(next === 'milk' ? 'Poured Milk Chai theme' : 'Switched to Black Tea theme');
      }
      return;
    }

    var trigger = e && e.currentTarget ? e.currentTarget : null;
    var rect = trigger && trigger.getBoundingClientRect ? trigger.getBoundingClientRect() : null;
    var hasPointer = e && (e.clientX > 0 || e.clientY > 0);
    var x = hasPointer ? e.clientX : (rect ? rect.left + rect.width / 2 : window.innerWidth / 2);
    var y = hasPointer ? e.clientY : (rect ? rect.top + rect.height / 2 : 34);
    var endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );

    var mySeq = ++transitionSeq;
    root.classList.add('is-theme-spreading');
    var vt = document.startViewTransition(function () {
      if (mySeq !== transitionSeq || (activeTransition && activeTransition !== vt)) return;
      applyTheme(next);
      if (window.chaiToast) {
        window.chaiToast(next === 'milk' ? 'Poured Milk Chai theme' : 'Switched to Black Tea theme');
      }
    });
    activeTransition = vt;

    if (vt && vt.ready) {
      vt.ready.then(function () {
        if (mySeq !== transitionSeq || activeTransition !== vt) return;
        root.animate(
          {
            clipPath: [
              'circle(0px at ' + x.toFixed(1) + 'px ' + y.toFixed(1) + 'px)',
              'circle(' + Math.ceil(endRadius) + 'px at ' + x.toFixed(1) + 'px ' + y.toFixed(1) + 'px)'
            ]
          },
          {
            duration: 640,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)'
          }
        );
      }).catch(function () {});
    }

    if (vt && vt.finished) {
      vt.finished.finally(function () {
        if (mySeq === transitionSeq && activeTransition === vt) {
          root.classList.remove('is-theme-spreading');
          activeTransition = null;
        }
      });
    } else if (mySeq === transitionSeq) {
      root.classList.remove('is-theme-spreading');
      activeTransition = null;
    }
  }

  var initial = 'dark';
  try {
    var saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'milk' || saved === 'dark') initial = saved;
  } catch (e) {}
  applyTheme(initial);

  document.addEventListener('DOMContentLoaded', function () {
    applyTheme(root.getAttribute('data-theme') || 'dark');
    document.querySelectorAll('.brew-switch, .brew-toggle').forEach(function (btn) {
      btn.addEventListener('click', toggleWithSpread);
    });
  });

  // Blink/Chromium can retarget or swallow pointer events on elements under ::view-transition(root)
  // while a circular spread transition is active. Catch hits inside theme switch rects in capture phase.
  document.addEventListener('pointerdown', function (e) {
    clearSuppressClick();
    if (!activeTransition) return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    var hitBtn = findThemeSwitchAtPoint(e.clientX, e.clientY);
    if (!hitBtn) return;
    pendingSuppressClick = true;
    suppressClickTimer = setTimeout(clearSuppressClick, 400);
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    toggleWithSpread({ currentTarget: hitBtn, clientX: e.clientX, clientY: e.clientY });
  }, true);

  document.addEventListener('click', function (e) {
    var hitBtn = findThemeSwitchAtPoint(e.clientX, e.clientY);
    if (pendingSuppressClick) {
      clearSuppressClick();
      if (hitBtn || (e.target && e.target.closest && e.target.closest('.brew-switch, .brew-toggle'))) {
        if (e.preventDefault) e.preventDefault();
        if (e.stopPropagation) e.stopPropagation();
        return;
      }
    }
    if (!activeTransition || !hitBtn) return;
    if (hitBtn.contains && e.target && hitBtn.contains(e.target)) return;
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    toggleWithSpread({ currentTarget: hitBtn, clientX: e.clientX, clientY: e.clientY });
  }, true);
})();
