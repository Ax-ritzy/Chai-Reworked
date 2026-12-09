// Chai Lounge — Interactive Salon, Brew Index, Pomodoro, Debate Poll & Discord Role Visualizer
(function () {
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';

  document.addEventListener('dragstart', function (e) {
    if (e.target && (e.target.tagName === 'IMG' || e.target.closest && e.target.closest('.hero-stage'))) {
      e.preventDefault();
    }
  });
  document.addEventListener('copy', function (e) {
    var active = document.activeElement;
    var isEditable = active && /^(INPUT|TEXTAREA)$/.test(active.tagName);
    if (!isEditable) e.preventDefault();
  });

  function animateOnce(el, keyframes, opts) {
    if (!el || reduceMotion || !el.animate) return null;
    return el.animate(keyframes, Object.assign({ easing: EASE, fill: 'both' }, opts || {}));
  }

  function toast(msg) {
    if (typeof window.chaiToast === 'function') {
      window.chaiToast(msg);
      return;
    }
    var el = document.getElementById('chaiToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  // 1. Brew Mood Index Switcher (supports both index.html tabs & chai-lounge.html pills)
  var brews = {
    sulaimani: {
      title: 'Sulaimani Black Tea',
      vibe: 'Best matched with 🔊 Sulaimani Late Night (11PM–4AM)',
      note: 'Light, citrusy, zero milk—paired with 🔊 Sulaimani Late Night voice table (11 PM–4 AM) and vinyl indie queues.'
    },
    cutting: {
      title: 'Bombay Cutting Chai',
      vibe: 'Best matched with #elaichi-chat (Always Busy)',
      note: 'Strong Assam, halved glass—paired with #elaichi-chat where threads move briskly past 1 AM.'
    },
    adrak: {
      title: 'Adrak Kadak Masala',
      vibe: 'Best matched with 🔥 #masala-debates',
      note: 'Crushed ginger + cracked cardamom heat—paired with #masala-debates during late-night movie and cricket takes.'
    },
    kaapi: {
      title: 'Filter Kaapi Brass Tumbler',
      vibe: 'Best matched with 🎧 Filter Kaapi Study Room',
      note: 'Slow-dripped roast chicory—paired with 🎧 Filter Kaapi Study Room for silent 25-minute shared Pomodoro blocks.'
    }
  };
  var brewTitle = document.getElementById('brewTitle');
  var brewNote = document.getElementById('brewNote');
  var brewReadoutMain = document.getElementById('brewReadoutMain');
  var brewRecTitle = document.getElementById('brewRecTitle');
  var brewRecVibe = document.getElementById('brewRecVibe');
  var brewRecNote = document.getElementById('brewRecNote');

  function selectBrew(key, selector) {
    var info = brews[key];
    if (!info) return;
    document.querySelectorAll(selector).forEach(function (t) {
      var active = t.getAttribute('data-brew') === key;
      t.classList.toggle('active', active);
      if (t.getAttribute('role') === 'tab') t.setAttribute('aria-selected', String(active));
      else t.setAttribute('aria-pressed', String(active));
    });
    if (brewTitle) brewTitle.textContent = info.title;
    if (brewNote) brewNote.textContent = info.note;
    if (brewRecTitle) brewRecTitle.textContent = info.title;
    if (brewRecVibe) brewRecVibe.textContent = info.vibe;
    if (brewRecNote) brewRecNote.textContent = info.note;
    animateOnce(brewReadoutMain, [
      { opacity: 0.2, transform: 'translate3d(0, 6px, 0)' },
      { opacity: 1, transform: 'translate3d(0, 0, 0)' }
    ], { duration: 280 });
  }

  document.querySelectorAll('.brew-tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      selectBrew(tab.getAttribute('data-brew'), '.brew-tab');
    });
  });
  document.querySelectorAll('.brew-pill-btn').forEach(function (pill) {
    pill.addEventListener('click', function () {
      selectBrew(pill.getAttribute('data-brew'), '.brew-pill-btn');
    });
  });

  // 2. Ambience Turntable Toggle
  var vinylBtn = document.getElementById('vinylToggle');
  var vinylState = document.getElementById('vinylState');
  if (vinylBtn) {
    vinylBtn.addEventListener('click', function () {
      var paused = vinylBtn.classList.toggle('is-paused');
      vinylBtn.setAttribute('aria-pressed', String(paused));
      if (vinylState) vinylState.textContent = paused ? 'Ambience paused' : 'Playing rain & kettle clink';
    });
  }

  var loungeDiscBtn = document.getElementById('loungeDiscBtn');
  var loungeDiscState = document.getElementById('loungeDiscState');
  var loungeEq = document.getElementById('loungeEq');
  if (loungeDiscBtn) {
    loungeDiscBtn.addEventListener('click', function () {
      var spinning = loungeDiscBtn.classList.toggle('is-spinning');
      loungeDiscBtn.setAttribute('aria-pressed', String(spinning));
      if (loungeEq) loungeEq.classList.toggle('is-active', spinning);
      if (loungeDiscState) loungeDiscState.textContent = spinning ? '33⅓ rpm · Pouring ambience' : '33⅓ rpm · Live ambience';
    });
  }

  // 4. Open Discord Salon Room Switcher
  var rooms = {
    elaichi: {
      topic: 'text · 42 chatting · live',
      vibe: 'Main counter conversation · Slow banter, midnight tea refills, and rule 4 warnings.',
      messages: [
        { name: 'kettlekeeper', role: '✦ Kettle Keeper', color: 'var(--gold)', time: '02:14 AM', text: 'someone explain how we started talking about monsoon trains and ended up ranking biryanis' },
        { name: 'aanya', role: '○ Regular', color: 'var(--spice)', time: '02:15 AM', text: 'lucknowi vs hyderabadi debate is banned past 2am rule 4' },
        { name: 'rohan_dev', role: '○ Night Owl', color: 'var(--vip)', time: '02:16 AM', text: 'kettle is on. pull up in sulaimani vc if anyone is still awake' }
      ],
      reactions: [{ emoji: '☕', count: 18 }, { emoji: '🔥', count: 9 }, { emoji: '🍵', count: 12 }]
    },
    sulaimani: {
      topic: 'voice · 11pm–4am · 6 in call',
      vibe: 'Low-voice late-night table · Vinyl queues, overcast city stories, mics optional.',
      messages: [
        { name: 'kabir_r', role: '◈ Host · Speaking', color: 'var(--vip)', time: 'Live Audio', text: 'Currently talking: late-night cinema soundtracks + street chai spots' },
        { name: 'meera_nair', role: '○ Regular', color: 'var(--gold)', time: 'Mic muted', text: 'Dropping links to old indie playlists in stage chat' },
        { name: 'zayd', role: '◈ VIP Voice', color: 'var(--spice)', time: 'In call · 1h 42m', text: 'Pouring round two — join voice from #sulaimani-late-night' }
      ],
      reactions: [{ emoji: '🎧', count: 14 }, { emoji: '🌙', count: 21 }]
    },
    kaapi: {
      topic: 'voice · muted focus · 11 studying',
      vibe: 'Silent shared Pomodoro bench · 25 min on, 5 min refill break.',
      messages: [
        { name: 'studybot', role: 'Pomodoro', color: 'var(--gold)', time: '18:40 left', text: 'Sprint #4 active. Mics muted — post your goal in #study-checkins' },
        { name: 'devika', role: '○ Regular', color: 'var(--vip)', time: 'Checked in', text: 'Finishing DSA notes + two cups of filter kaapi before sunrise' }
      ],
      reactions: [{ emoji: '📚', count: 16 }, { emoji: '⚡', count: 11 }]
    },
    masala: {
      topic: 'text · hot takes · poll live',
      vibe: 'Strong opinions served neat · Spice blends, test cricket, and cinema takes.',
      messages: [
        { name: 'vikram_k', role: 'Debate Mod', color: 'var(--spice)', time: '02:09 AM', text: 'Unpopular opinion: crushed ginger + black pepper beats cardamom in rain chai' },
        { name: 'sana_p', role: '○ Regular', color: 'var(--gold)', time: '02:11 AM', text: 'terrible take. cardamom carries the entire cup, vote right beside here' }
      ],
      reactions: [{ emoji: '🌶️', count: 24 }, { emoji: '💀', count: 15 }]
    }
  };

  var streamFeed = document.getElementById('streamFeed') || document.getElementById('dcPreviewFeed');
  var streamReactions = document.getElementById('streamReactions') || document.getElementById('dcPreviewReactions');
  var salonTopic = document.getElementById('salonTopic') || document.getElementById('dcPreviewTopic');
  var dcPreviewTitle = document.getElementById('dcPreviewTitle');
  var streamChannelVibe = document.getElementById('streamChannelVibe');
  var roomTitles = {
    elaichi: '#elaichi-chat',
    sulaimani: '🔊 sulaimani-vc',
    kaapi: '🎧 filter-kaapi',
    masala: '🔥 masala-debates'
  };

  function renderSalon(key, pulseTab) {
    var room = rooms[key] || rooms.elaichi;
    if (dcPreviewTitle) dcPreviewTitle.textContent = roomTitles[key] || '#elaichi-chat';
    if (salonTopic) salonTopic.textContent = room.topic;
    if (streamChannelVibe) streamChannelVibe.textContent = room.vibe;

    document.querySelectorAll('.salon-tab, .dc-room-btn').forEach(function (t) {
      var active = t.getAttribute('data-room') === key;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
      if (pulseTab && active) {
        t.classList.remove('is-pulsing');
        void t.offsetWidth;
        t.classList.add('is-pulsing');
      }
    });

    if (streamFeed) {
      streamFeed.innerHTML = room.messages.map(function (m) {
        return (
          '<article class="stream-msg" style="--msg-color:' + m.color + '">' +
            '<span class="stream-avatar" aria-hidden="true">' + m.name.charAt(0).toUpperCase() + '</span>' +
            '<div>' +
              '<div class="stream-meta">' +
                '<span class="stream-author">@' + m.name + '</span>' +
                '<span class="stream-role">' + m.role + '</span>' +
                '<span class="stream-time">' + m.time + '</span>' +
              '</div>' +
              '<div class="stream-body">' + m.text + '</div>' +
            '</div>' +
          '</article>'
        );
      }).join('');
      streamFeed.querySelectorAll('.stream-msg').forEach(function (msgEl, idx) {
        animateOnce(msgEl, [
          { opacity: 0, transform: 'translate3d(0, 8px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' }
        ], { duration: 280, delay: idx * 45 });
      });
    }

    if (streamReactions) {
      streamReactions.innerHTML = room.reactions.map(function (r) {
        return '<button type="button" class="react-chip"><span>' + r.emoji + '</span><span class="react-n tabular">' + r.count + '</span></button>';
      }).join('');
      streamReactions.querySelectorAll('.react-chip').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var picked = btn.classList.toggle('is-reacted');
          var n = btn.querySelector('.react-n');
          if (n) n.textContent = String((parseInt(n.textContent, 10) || 0) + (picked ? 1 : -1));
        });
      });
    }
  }

  document.querySelectorAll('.salon-tab, .dc-room-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      renderSalon(btn.getAttribute('data-room'), true);
    });
  });
  renderSalon('elaichi', false);

  // 5. Pomodoro Counter
  var pomoDisplay = document.getElementById('pomoDisplay');
  var pomoToggle = document.getElementById('pomoToggle');
  var pomoReset = document.getElementById('pomoReset');
  var seconds = 25 * 60;
  var timer = null;

  function renderPomo() {
    if (!pomoDisplay) return;
    var m = String(Math.floor(seconds / 60)).padStart(2, '0');
    var s = String(seconds % 60).padStart(2, '0');
    pomoDisplay.textContent = m + ':' + s;
  }
  if (pomoToggle) {
    pomoToggle.addEventListener('click', function () {
      if (timer) {
        clearInterval(timer);
        timer = null;
        pomoToggle.textContent = 'Resume Sprint';
        return;
      }
      pomoToggle.textContent = 'Pause';
      timer = setInterval(function () {
        if (seconds > 0) { seconds -= 1; renderPomo(); }
        else { clearInterval(timer); timer = null; pomoToggle.textContent = 'Complete'; }
      }, 1000);
    });
  }
  if (pomoReset) {
    pomoReset.addEventListener('click', function () {
      clearInterval(timer);
      timer = null;
      seconds = 25 * 60;
      renderPomo();
      if (pomoToggle) pomoToggle.textContent = 'Start Sprint';
    });
  }

  // 6. Masala Debate Poll (supports .poll-row and chai-lounge.html .poll-opt)
  var votes = { adrak: 48, elaichi: 34, sulaimani: 18 };
  var currentPick = 'adrak';
  var pollTotalEl = document.getElementById('pollTotalCount');
  function updatePollUi(selector) {
    var total = votes.adrak + votes.elaichi + votes.sulaimani;
    if (pollTotalEl) pollTotalEl.textContent = String(total);
    document.querySelectorAll(selector).forEach(function (r) {
      var k = r.getAttribute('data-poll');
      var pct = Math.round((votes[k] / total) * 100);
      var active = k === currentPick;
      r.classList.toggle('is-picked', active);
      r.setAttribute('aria-pressed', String(active));
      var v = r.querySelector('.poll-value, .poll-pct');
      var f = r.querySelector('.poll-fill, .poll-bar');
      if (v) v.textContent = pct + '%';
      if (f) f.style.width = pct + '%';
    });
  }
  document.querySelectorAll('.poll-row, .poll-opt').forEach(function (row) {
    row.addEventListener('click', function () {
      var pick = row.getAttribute('data-poll');
      if (!pick || !Object.prototype.hasOwnProperty.call(votes, pick)) return;
      if (pick !== currentPick) {
        votes[currentPick] = Math.max(0, votes[currentPick] - 1);
        votes[pick] += 1;
        currentPick = pick;
      }
      updatePollUi('.poll-row, .poll-opt');
    });
  });

  // 6b. Legacy Role Simulator (chai-lounge.html)
  var roleSimInput = document.getElementById('roleSimInput');
  var roleSimAvatar = document.getElementById('roleSimAvatar');
  var roleSimName = document.getElementById('roleSimName');
  var roleSimBadge = document.getElementById('roleSimBadge');
  var roleSimMsg = document.getElementById('roleSimMsg');
  var simRoles = {
    regulars_badge: { label: "Regular's Badge", color: '#dfab3f', msg: 'pulled up to the counter for round two' },
    custom_role_colour: { label: 'Custom Colour', color: '#ca5324', msg: 'unlocked a custom shade across every channel' },
    vip_voice_access: { label: 'VIP Voice', color: '#70df8a', msg: 'joined 🔊 sulaimani-late-night with priority speaker' }
  };
  if (roleSimInput) {
    roleSimInput.addEventListener('input', function () {
      var handle = roleSimInput.value.trim().replace(/^@+/, '') || 'chai_regular';
      if (roleSimName) roleSimName.textContent = '@' + handle;
      if (roleSimAvatar) roleSimAvatar.textContent = handle.charAt(0).toUpperCase();
    });
  }
  document.querySelectorAll('.sim-role-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var cfg = simRoles[btn.getAttribute('data-sim')];
      if (!cfg) return;
      document.querySelectorAll('.sim-role-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      if (roleSimAvatar) { roleSimAvatar.style.borderColor = cfg.color; roleSimAvatar.style.color = cfg.color; }
      if (roleSimName) roleSimName.style.color = cfg.color;
      if (roleSimBadge) { roleSimBadge.textContent = cfg.label; roleSimBadge.style.color = cfg.color; roleSimBadge.style.borderColor = cfg.color; }
      if (roleSimMsg) roleSimMsg.textContent = cfg.msg;
    });
  });

  // 7. 2x2 Hierarchical Shop Grid (FLIP Promote/Retract + Scoped Name & Colour Workbench)
  var shopGrid = document.getElementById('shopGrid');
  var tintVars = { gold: 'var(--gold)', vip: 'var(--vip)', spice: 'var(--spice)', rose: 'var(--rose)' };
  var sharedRawName = 'chai_regular';
  var activeFlipAnims = [];

  function syncTierNames(sourceInput) {
    var clean = String(sharedRawName || '').trim().replace(/^@+/, '');
    var handle = clean || 'chai_regular';
    var atHandle = '@' + handle;
    var initial = handle.charAt(0).toUpperCase();
    document.querySelectorAll('.tier-name-input').forEach(function (inp) {
      if (sourceInput !== inp) inp.value = sharedRawName;
    });
    document.querySelectorAll('.tier-name, .tier-roster-name').forEach(function (el) {
      el.textContent = atHandle;
    });
    document.querySelectorAll('.tier-avatar').forEach(function (el) {
      el.textContent = initial;
    });
  }

  function flipShopGrid(activeItem) {
    if (!shopGrid) return;
    var cards = Array.prototype.slice.call(shopGrid.querySelectorAll('.shop-item'));
    if (!cards.length) return;

    while (activeFlipAnims.length) {
      var anim = activeFlipAnims.pop();
      try { anim.cancel(); } catch (e) {}
    }

    var beforeRects = new Map();
    cards.forEach(function (card) {
      beforeRects.set(card, card.getBoundingClientRect());
    });

    var focusedTrigger = document.activeElement && shopGrid.contains(document.activeElement)
      ? document.activeElement
      : null;

    var sorted = cards.slice().sort(function (a, b) {
      if (a === activeItem) return -1;
      if (b === activeItem) return 1;
      return (Number(a.getAttribute('data-order')) || 0) - (Number(b.getAttribute('data-order')) || 0);
    });

    sorted.forEach(function (card) {
      var isTarget = card === activeItem;
      var trigger = card.querySelector('.shop-row-trigger');
      var pill = card.querySelector('.shop-more-pill');
      var panel = card.querySelector('.shop-details');
      card.classList.toggle('is-open', isTarget);
      if (trigger) trigger.setAttribute('aria-expanded', isTarget ? 'true' : 'false');
      if (pill) pill.textContent = isTarget ? 'Less info' : 'More info';
      if (panel) {
        if (isTarget) panel.removeAttribute('hidden');
        else panel.setAttribute('hidden', '');
      }
      if (!isTarget) {
        var openPicker = card.querySelector('.custom-color-picker');
        var customDot = card.querySelector('.shade-dot--custom');
        if (openPicker) openPicker.setAttribute('hidden', '');
        if (customDot) customDot.setAttribute('aria-expanded', 'false');
      }
      shopGrid.appendChild(card);
    });

    if (focusedTrigger && typeof focusedTrigger.focus === 'function') {
      try { focusedTrigger.focus({ preventScroll: true }); } catch (e) { focusedTrigger.focus(); }
    }

    if (reduceMotion) return;

    sorted.forEach(function (card) {
      var before = beforeRects.get(card);
      var after = card.getBoundingClientRect();
      if (!before || !card.animate) return;
      var dx = before.left - after.left;
      var dy = before.top - after.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        activeFlipAnims.push(card.animate([
          { transform: 'translate3d(' + dx + 'px, ' + dy + 'px, 0)' },
          { transform: 'translate3d(0, 0, 0)' }
        ], {
          duration: 420,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
        }));
      }
      if (card === activeItem) {
        var panel = card.querySelector('.shop-details');
        if (panel && !panel.hasAttribute('hidden') && panel.animate) {
          activeFlipAnims.push(panel.animate([
            { opacity: 0, transform: 'translate3d(0, 10px, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' }
          ], {
            duration: 340,
            delay: 50,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'backwards'
          }));
        }
      }
    });
  }

  document.querySelectorAll('.shop-row-trigger').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var item = btn.closest('.shop-item');
      if (!item) return;
      var willOpen = !item.classList.contains('is-open');
      flipShopGrid(willOpen ? item : null);
    });
  });

  document.querySelectorAll('.tier-workbench').forEach(function (wb) {
    var inp = wb.querySelector('.tier-name-input');
    var preview = wb.querySelector('.tier-preview');
    if (inp) {
      inp.addEventListener('input', function () {
        sharedRawName = inp.value;
        syncTierNames(inp);
      });
    }
    wb.querySelectorAll('.shade-dot').forEach(function (dot) {
      dot.addEventListener('click', function () {
        var tintKey = dot.getAttribute('data-tint') || 'gold';
        var picker = wb.querySelector('.custom-color-picker');
        if (tintKey === 'custom') {
          if (picker) {
            var willOpen = picker.hasAttribute('hidden');
            if (willOpen) picker.removeAttribute('hidden');
            else picker.setAttribute('hidden', '');
            dot.setAttribute('aria-expanded', String(willOpen));
          }
          if (preview && dot.dataset.customHex) {
            preview.style.setProperty('--preview-color', '#' + dot.dataset.customHex);
          }
        } else {
          if (preview) preview.style.setProperty('--preview-color', tintVars[tintKey] || 'var(--gold)');
          if (picker) picker.setAttribute('hidden', '');
          var customDot = wb.querySelector('.shade-dot--custom');
          if (customDot) customDot.setAttribute('aria-expanded', 'false');
        }
        wb.querySelectorAll('.shade-dot').forEach(function (d) {
          var active = d === dot;
          d.classList.toggle('active', active);
          d.setAttribute('aria-pressed', String(active));
        });
      });
    });

    var picker = wb.querySelector('.custom-color-picker');
    if (picker) {
      var satBox = picker.querySelector('.cp-sat-box');
      var satThumb = picker.querySelector('.cp-sat-thumb');
      var hueTrack = picker.querySelector('.cp-hue-track');
      var hueThumb = picker.querySelector('.cp-hue-thumb');
      var hexInput = picker.querySelector('.cp-hex-input');
      var customDot = wb.querySelector('.shade-dot--custom');
      var hsv = (hexInput && hexToHsv(hexInput.value)) || { h: 17, s: 0.82, v: 0.79 };

      function hsvToHex(h, s, v) {
        var c = v * s;
        var x = c * (1 - Math.abs(((h / 60) % 2) - 1));
        var m = v - c;
        var r = 0, g = 0, b = 0;
        if (h < 60) { r = c; g = x; }
        else if (h < 120) { r = x; g = c; }
        else if (h < 180) { g = c; b = x; }
        else if (h < 240) { g = x; b = c; }
        else if (h < 300) { r = x; b = c; }
        else { r = c; b = x; }
        var toHex = function (n) {
          return Math.round((n + m) * 255).toString(16).padStart(2, '0');
        };
        return toHex(r) + toHex(g) + toHex(b);
      }

      function hexToHsv(hex) {
        var clean = String(hex || '').replace(/[^0-9a-f]/gi, '');
        if (clean.length === 3) clean = clean.replace(/(.)/g, '$1$1');
        if (clean.length !== 6) return null;
        var r = parseInt(clean.slice(0, 2), 16) / 255;
        var g = parseInt(clean.slice(2, 4), 16) / 255;
        var b = parseInt(clean.slice(4, 6), 16) / 255;
        var max = Math.max(r, g, b), min = Math.min(r, g, b);
        var d = max - min;
        var h = 0;
        if (d !== 0) {
          if (max === r) h = 60 * (((g - b) / d) % 6);
          else if (max === g) h = 60 * ((b - r) / d + 2);
          else h = 60 * ((r - g) / d + 4);
        }
        if (h < 0) h += 360;
        return { h: h, s: max === 0 ? 0 : d / max, v: max };
      }

      function syncPickerVisuals(skipInput) {
        var hex = hsvToHex(hsv.h, hsv.s, hsv.v);
        if (satBox) satBox.style.backgroundColor = 'hsl(' + Math.round(hsv.h) + ', 100%, 50%)';
        if (satThumb) {
          satThumb.style.left = (hsv.s * 100).toFixed(2) + '%';
          satThumb.style.top = ((1 - hsv.v) * 100).toFixed(2) + '%';
        }
        if (hueThumb) hueThumb.style.left = ((hsv.h / 360) * 100).toFixed(2) + '%';
        if (hueTrack) hueTrack.setAttribute('aria-valuenow', String(Math.round(hsv.h)));
        if (hexInput && !skipInput) hexInput.value = hex;
        if (customDot) customDot.dataset.customHex = hex;
        return hex;
      }

      function renderColor(skipInput) {
        var hex = syncPickerVisuals(skipInput);
        if (customDot) {
          wb.querySelectorAll('.shade-dot').forEach(function (d) {
            var active = d === customDot;
            d.classList.toggle('active', active);
            d.setAttribute('aria-pressed', String(active));
          });
        }
        if (preview) preview.style.setProperty('--preview-color', '#' + hex);
      }

      syncPickerVisuals(false);

      function bindDrag(el, onMove) {
        if (!el) return;
        var dragging = false;
        el.addEventListener('pointerdown', function (e) {
          dragging = true;
          if (el.setPointerCapture) el.setPointerCapture(e.pointerId);
          onMove(e);
        });
        el.addEventListener('pointermove', function (e) {
          if (dragging) onMove(e);
        });
        var stop = function () { dragging = false; };
        el.addEventListener('pointerup', stop);
        el.addEventListener('pointercancel', stop);
      }

      bindDrag(satBox, function (e) {
        var rect = satBox.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        hsv.s = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        hsv.v = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));
        renderColor(false);
      });

      bindDrag(hueTrack, function (e) {
        var rect = hueTrack.getBoundingClientRect();
        if (!rect.width) return;
        hsv.h = Math.max(0, Math.min(360, ((e.clientX - rect.left) / rect.width) * 360));
        renderColor(false);
      });

      if (hueTrack) {
        hueTrack.addEventListener('keydown', function (e) {
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault();
            hsv.h = (hsv.h + 6) % 360;
            renderColor(false);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault();
            hsv.h = (hsv.h + 354) % 360;
            renderColor(false);
          }
        });
      }

      if (hexInput) {
        hexInput.addEventListener('input', function () {
          var parsed = hexToHsv(hexInput.value);
          if (parsed) {
            hsv = parsed;
            renderColor(true);
          }
        });
      }

      document.addEventListener('pointerdown', function (e) {
        if (!picker.hasAttribute('hidden') && !picker.contains(e.target) && (!customDot || !customDot.contains(e.target))) {
          picker.setAttribute('hidden', '');
          if (customDot) customDot.setAttribute('aria-expanded', 'false');
        }
      });

      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && !picker.hasAttribute('hidden')) {
          picker.setAttribute('hidden', '');
          if (customDot) {
            customDot.setAttribute('aria-expanded', 'false');
            customDot.focus();
          }
        }
      });
    }
  });

  syncTierNames(null);
})();
