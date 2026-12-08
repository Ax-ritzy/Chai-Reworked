(function () {
  var overlay = document.getElementById('chaiRitual');
  var backdrop = overlay ? overlay.querySelector('.ritual-backdrop') : null;
  var videoStage = document.getElementById('ritualVideoStage');
  var video = document.getElementById('ritualVideo');
  var replayBtns = [
    document.getElementById('replayRitualBtn'),
    document.getElementById('footerReplayRitualBtn')
  ];

  var masthead = document.getElementById('masthead');
  var heroDisplay = document.querySelector('.hero-display');
  var heroPortrait = document.getElementById('heroPortrait');
  var heroFloor = document.querySelector('.hero-floor');
  var heroMeta = document.querySelector('.hero-meta-bar');

  if (!overlay || !video) {
    document.documentElement.classList.remove('is-ritual-active');
    return;
  }

  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var EASE_CINEMA = 'cubic-bezier(0.16, 1, 0.3, 1)';
  var SESSION_KEY = 'chai_ritual_seen';

  var running = false;
  var ending = false;
  var timers = [];
  var activeAnims = [];

  function enforceSilence() {
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 0;
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
  }

  enforceSilence();
  video.addEventListener('volumechange', function () {
    if (!video.muted || video.volume !== 0) enforceSilence();
  });

  function pushTimer(fn, delay) {
    var id = setTimeout(fn, delay);
    timers.push(id);
    return id;
  }

  function trackAnim(anim) {
    if (anim) activeAnims.push(anim);
    return anim;
  }

  function revealSiteContent(duration) {
    document.documentElement.classList.remove('is-ritual-active');
    var els = [masthead, heroMeta, heroDisplay, heroPortrait, heroFloor].filter(Boolean);
    if (reduceMotion || !duration) {
      els.forEach(function (el) {
        el.style.opacity = '';
        el.style.transform = '';
      });
      return;
    }
    var easeOut = 'cubic-bezier(0.22, 1, 0.36, 1)';
    if (masthead && masthead.animate) {
      var mAnim = masthead.animate(
        [{ opacity: 0, transform: 'translate3d(0, -6px, 0)' }, { opacity: 1, transform: 'translate3d(0, 0, 0)' }],
        { duration: Math.round(duration * 0.85), delay: Math.round(duration * 0.12), easing: easeOut, fill: 'backwards' }
      );
      mAnim.onfinish = function () { masthead.style.opacity = ''; masthead.style.transform = ''; };
    }
    if (heroMeta && heroMeta.animate) {
      heroMeta.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Math.round(duration * 0.85), delay: Math.round(duration * 0.14), easing: easeOut, fill: 'backwards' });
    }
    if (heroPortrait && heroPortrait.animate) {
      heroPortrait.animate([
        { opacity: 0.18 },
        { opacity: 1 }
      ], { duration: duration, easing: easeOut, fill: 'backwards' });
      var portraitImg = heroPortrait.querySelector('img');
      if (portraitImg && portraitImg.animate) {
        portraitImg.animate([
          { transform: 'scale(1.045)' },
          { transform: 'scale(1)' }
        ], { duration: duration, easing: easeOut, fill: 'backwards' });
      }
    }
    document.querySelectorAll('.hero-line, .hero-floor').forEach(function (el, idx) {
      if (el.animate) {
        el.animate([
          { opacity: 0, transform: 'translate3d(0, 18px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' }
        ], { duration: Math.round(duration * 0.88), delay: 110 + idx * 95, easing: easeOut, fill: 'backwards' });
      }
    });
  }

  function cleanupSequence() {
    running = false;
    ending = false;
    timers.forEach(clearTimeout);
    timers = [];
    activeAnims.forEach(function (a) {
      try { a.cancel(); } catch (e) {}
    });
    activeAnims = [];
    try { video.pause(); } catch (e) {}
    window.removeEventListener('keydown', onKeySkip);
    window.removeEventListener('wheel', onUserInteractSkip);
    window.removeEventListener('touchmove', onUserInteractSkip);
    overlay.setAttribute('hidden', '');
    overlay.style.opacity = '';
    if (backdrop) backdrop.style.opacity = '';
    if (videoStage) {
      videoStage.style.opacity = '';
      videoStage.style.transform = '';
      videoStage.style.filter = '';
    }
    try { sessionStorage.setItem(SESSION_KEY, '1'); } catch (e) {}
  }

  function finishRitual(fadeMs) {
    if (!running || ending) return;
    ending = true;
    var dur = reduceMotion ? 0 : (fadeMs || 1050);
    revealSiteContent(dur);

    if (!dur || !overlay.animate) {
      cleanupSequence();
      return;
    }

    var easeDissolve = 'cubic-bezier(0.22, 1, 0.36, 1)';
    if (videoStage && videoStage.animate) {
      trackAnim(videoStage.animate([
        { opacity: 1, transform: 'scale(1)', filter: 'blur(0px)' },
        { opacity: 0, transform: 'scale(1.06)', filter: 'blur(10px)' }
      ], { duration: Math.round(dur * 0.9), easing: easeDissolve, fill: 'both' }));
    }

    var fadeOut = trackAnim(overlay.animate([
      { opacity: 1 },
      { opacity: 0 }
    ], { duration: dur, easing: easeDissolve, fill: 'both' }));

    fadeOut.onfinish = cleanupSequence;
    pushTimer(cleanupSequence, dur + 90);
  }

  function skipRitual() {
    if (!running) return;
    finishRitual(420);
  }

  function onKeySkip(e) {
    if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
      skipRitual();
    }
  }

  function onUserInteractSkip() {
    skipRitual();
  }

  function startRitual(isReplay) {
    if (reduceMotion) {
      cleanupSequence();
      revealSiteContent(0);
      return;
    }

    cleanupSequence();
    running = true;
    ending = false;
    enforceSilence();

    if (isReplay) {
      document.documentElement.classList.add('is-ritual-active');
    }

    overlay.removeAttribute('hidden');
    if (overlay.animate) {
      trackAnim(overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: EASE_CINEMA, fill: 'both' }));
    }

    window.addEventListener('keydown', onKeySkip);
    window.addEventListener('wheel', onUserInteractSkip, { passive: true });
    window.addEventListener('touchmove', onUserInteractSkip, { passive: true });

    try { video.currentTime = 0; } catch (e) {}
    var playPromise = video.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(function () {
        finishRitual(200);
      });
    }

    pushTimer(function () {
      if (running && !ending) finishRitual(420);
    }, 11500);
  }

  video.addEventListener('timeupdate', function () {
    if (!running || ending) return;
    if (video.duration && isFinite(video.duration) && (video.duration - video.currentTime) <= 0.8) {
      finishRitual(1050);
    }
  });

  video.addEventListener('ended', function () {
    finishRitual(1050);
  });

  video.addEventListener('error', function () {
    if (running) finishRitual(200);
  });

  replayBtns.forEach(function (btn) {
    if (btn) {
      btn.addEventListener('click', function () {
        if (typeof window.chaiSwitchView === 'function') {
          window.chaiSwitchView('intro', { instant: true, updateHash: true, scrollToTop: true });
        }
        startRitual(true);
      });
    }
  });

  var params = new URLSearchParams(window.location.search);
  var forceRitual = params.get('ritual') === '1';
  var hasSeen = false;
  try {
    hasSeen = sessionStorage.getItem(SESSION_KEY) === '1';
  } catch (e) {}

  if (!reduceMotion && (forceRitual || !hasSeen)) {
    startRitual(false);
  } else {
    cleanupSequence();
    revealSiteContent(reduceMotion ? 0 : 380);
  }
})();
