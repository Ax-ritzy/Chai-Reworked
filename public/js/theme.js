// Chai Lounge — Dual-Brew Theme Switcher with Circular View Transition Spread
(function () {
  var STORAGE_KEY = 'chai_theme';
  var root = document.documentElement;
  var activeTransition = null;

  function applyTheme(theme) {
    var mode = theme === 'milk' ? 'milk' : 'dark';
    root.setAttribute('data-theme', mode);
    try { localStorage.setItem(STORAGE_KEY, mode); } catch (e) {}

    var isMilk = mode === 'milk';
    var themeMeta = document.getElementById('themeColorMeta');
    if (themeMeta) themeMeta.setAttribute('content', isMilk ? '#ead8bc' : '#0e0804');

    var label = document.getElementById('themeLabel');
    var mobileLabel = document.getElementById('mobileThemeLabel');
    if (label) label.textContent = isMilk ? 'Milk Chai' : 'Black Tea';
    if (mobileLabel) mobileLabel.textContent = isMilk ? 'Milk Chai' : 'Black Tea';

    document.querySelectorAll('.brew-switch, .brew-toggle').forEach(function (btn) {
      btn.setAttribute('aria-pressed', isMilk ? 'true' : 'false');
      btn.setAttribute('aria-label', isMilk ? 'Switch to Black Tea dark theme' : 'Switch to Milk Chai light theme');
    });
  }

  function toggleWithSpread(e) {
    var current = root.getAttribute('data-theme') === 'milk' ? 'milk' : 'dark';
    var next = current === 'milk' ? 'dark' : 'milk';
    var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

    if (activeTransition && typeof activeTransition.skipTransition === 'function') {
      try { activeTransition.skipTransition(); } catch (err) {}
    }

    root.classList.add('is-theme-spreading');
    var vt = document.startViewTransition(function () {
      applyTheme(next);
      if (window.chaiToast) {
        window.chaiToast(next === 'milk' ? 'Poured Milk Chai theme' : 'Switched to Black Tea theme');
      }
    });
    activeTransition = vt;

    vt.ready.then(function () {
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

    vt.finished.finally(function () {
      root.classList.remove('is-theme-spreading');
      if (activeTransition === vt) activeTransition = null;
    });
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
})();
