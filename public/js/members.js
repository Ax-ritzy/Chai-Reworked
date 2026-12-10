// Chai Lounge — Live Discord Counts & Role-Grouped Member Board (with search filter)
(function () {
  if (window.__chaiMembersInitialized) return;
  window.__chaiMembersInitialized = true;

  var metaBackendEl = typeof document !== 'undefined' ? document.querySelector('meta[name="chai-backend-url"]') : null;
  var metaBackendUrl = metaBackendEl ? String(metaBackendEl.getAttribute('content') || '').trim().replace(/\/+$/, '') : '';
  var BACKEND_URL = window.CHAI_BACKEND_URL || metaBackendUrl || (
    location.protocol === 'file:'
      ? 'http://localhost:3000'
      : ((location.hostname === 'localhost' || location.hostname === '127.0.0.1') && ['5500', '5501', '8080', '5173', '4173'].indexOf(location.port) !== -1
          ? 'http://localhost:3000'
          : location.origin)
  );

  var INVITE_CODE = 'cnAYeh5dXa';
  var onlineEl = document.getElementById('statOnline');
  var membersEl = document.getElementById('statMembers');
  var heroLiveEl = document.getElementById('heroLiveCount');
  var groupsEl = document.getElementById('roleGroups');
  var roleFiltersEl = document.getElementById('roleFilters');
  var headCountEl = document.getElementById('onlineHeadCount');
  var headLabelEl = document.getElementById('onlineHeadLabel');
  var searchEl = document.getElementById('memberSearch');

  var state = {
    groups: [],
    activeRole: 'all',
    query: '',
    inviteOnline: null
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function safeAvatar(url) {
    if (!url) return '';
    try {
      var parsed = new URL(url, location.origin);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
    } catch (e) {}
    return '';
  }

  function safeColor(hex) {
    return /^#[0-9a-f]{3,8}$/i.test(String(hex || '')) ? hex : '#dfab3f';
  }

  function formatCount(n) {
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(n);
  }

  function statusClass(status) {
    if (status === 'idle') return 'idle';
    if (status === 'dnd') return 'dnd';
    return 'online';
  }

  var countsInFlight = null;
  var membersInFlight = null;
  var vcInFlight = null;
  var vcRetryTimer = null;
  var vcRetryCount = 0;
  var VC_FAST_RETRY_MS = 100;
  var VC_MAX_FAST_RETRIES = 20;
  var lastPollAt = 0;

  function applyLiveCounts(online, total) {
    if (typeof online === 'number' && Number.isFinite(online)) {
      var formattedOnline = formatCount(online);
      if (onlineEl) onlineEl.textContent = online.toLocaleString('en-US');
      if (heroLiveEl) {
        heroLiveEl.textContent = heroLiveEl.classList.contains('text-shimmer')
          ? (formattedOnline + ' online · Brewing 24/7 on Discord')
          : formattedOnline;
      }
    }
    if (typeof total === 'number' && Number.isFinite(total)) {
      if (membersEl) membersEl.textContent = total.toLocaleString('en-US');
    }
  }

  function refreshCounts() {
    if (countsInFlight) return countsInFlight;
    countsInFlight = fetch('https://discord.com/api/v9/invites/' + INVITE_CODE + '?with_counts=true')
      .then(function (res) { if (!res.ok) throw new Error('bad response'); return res.json(); })
      .then(function (data) {
        var online = typeof data.approximate_presence_count === 'number' ? data.approximate_presence_count : null;
        var total = typeof data.approximate_member_count === 'number' ? data.approximate_member_count : null;
        if (online !== null) {
          state.inviteOnline = online;
          if (!state.botOnline) {
            applyLiveCounts(online, total);
          }
          if (headCountEl && headCountEl.dataset.source === 'fallback') {
            headCountEl.textContent = formatCount(online);
            if (headLabelEl) headLabelEl.textContent = 'Online via Discord · Bot roster offline';
          }
        } else if (total !== null && !state.botOnline) {
          applyLiveCounts(null, total);
        }
      })
      .catch(function () {
        if (onlineEl && onlineEl.textContent === '…') onlineEl.textContent = '—';
        if (membersEl && membersEl.textContent === '…') membersEl.textContent = '—';
        if (heroLiveEl && heroLiveEl.textContent === '…') heroLiveEl.textContent = 'Live';
      })
      .finally(function () {
        countsInFlight = null;
      });
    return countsInFlight;
  }

  var FANCY_CHAR_MAP = {
    // Small caps & phonetic extensions commonly used in Discord display names
    '\u1d00': 'a', '\u0299': 'b', '\u1d04': 'c', '\u1d05': 'd', '\u1d07': 'e',
    '\ua730': 'f', '\u0262': 'g', '\u029c': 'h', '\u026a': 'i', '\u1d0a': 'j',
    '\u1d0b': 'k', '\u029f': 'l', '\u1d0d': 'm', '\u0274': 'n', '\u1d0f': 'o',
    '\u1d18': 'p', '\u01eb': 'q', '\ua7af': 'q', '\u0280': 'r', '\ua731': 's',
    '\u1d1b': 't', '\u1d1c': 'u', '\u1d20': 'v', '\u1d21': 'w', '\u028f': 'y',
    '\u1d22': 'z',
    // Extended Latin & stylistic lookalikes not decomposed by NFKD
    '\u0131': 'i', '\u0237': 'j', '\u0142': 'l', '\u0141': 'l', '\u00f8': 'o',
    '\u00d8': 'o', '\u0111': 'd', '\u0110': 'd', '\u00e6': 'ae', '\u00c6': 'ae',
    '\u0153': 'oe', '\u0152': 'oe', '\u00df': 'ss', '\u1e9e': 'ss', '\u0192': 'f',
    // Greek & Cyrillic lookalikes used in decorative usernames
    '\u03b1': 'a', '\u03b2': 'b', '\u03b3': 'y', '\u03b4': 'd', '\u03b5': 'e',
    '\u03b6': 'z', '\u03b7': 'n', '\u03b8': 'o', '\u03b9': 'i', '\u03ba': 'k',
    '\u03bb': 'a', '\u03bc': 'u', '\u03bd': 'v', '\u03bf': 'o', '\u03c0': 'n',
    '\u03c1': 'p', '\u03c2': 's', '\u03c3': 'e', '\u03c4': 't', '\u03c5': 'u',
    '\u03c6': 'o', '\u03c7': 'x', '\u03c8': 'w', '\u03c9': 'w',
    '\u0430': 'a', '\u0432': 'b', '\u0433': 'r', '\u0434': 'a', '\u0435': 'e',
    '\u0438': 'n', '\u043a': 'k', '\u043b': 'a', '\u043c': 'm', '\u043d': 'h',
    '\u043e': 'o', '\u043f': 'n', '\u0440': 'p', '\u0441': 'c', '\u0442': 't',
    '\u0443': 'y', '\u0445': 'x', '\u044d': 'e', '\u044f': 'r', '\u0454': 'e',
    '\u0455': 's', '\u0456': 'i', '\u0458': 'j', '\u045e': 'y', '\u0491': 'r',
    // Bopomofo / Zhuyin & CJK / Symbol lookalikes used in stylized nicknames
    '\u3125': 'l', '\u3116': 'r', '\u3112': 't', '\u3127': 'i', '\u3128': 'u',
    '\u3129': 'u', '\u311b': 'o', '\u311c': 'e', '\u311f': 'e', '\u310e': 'k',
    '\u3114': 'p', '\u3109': 't', '\u3108': 'c', '\u3113': 'r', '\u3122': 's',
    '\u30ce': 'n', '\u30c4': 't', '\u30b7': 's', '\u30ea': 'y', '\u4e43': 'n',
    '\u5c3a': 'r', '\u5200': 'd', '\u53e3': 'o', '\u5c71': 'w', '\u4e28': 'i',
    '\u4e3f': 'j', '\u4e59': 'z', '\u4e42': 'x', '\u5341': 't', '\u3007': 'o',
    '\u2113': 'l', '\u212e': 'e', '\u20ac': 'e', '\u00a3': 'l', '\u00a5': 'y',
    '\u00a2': 'c', '\u00a7': 's', '\u2202': 'd', '\u2206': 'a', '\u2211': 'e',
    '\u222b': 's'
  };

  function mapFancyCodePoint(ch) {
    if (FANCY_CHAR_MAP[ch]) return FANCY_CHAR_MAP[ch];
    var cp = ch.codePointAt(0);
    // Squared Latin Capital Letters (U+1F130..U+1F149)
    if (cp >= 0x1f130 && cp <= 0x1f149) return String.fromCharCode(97 + (cp - 0x1f130));
    // Negative Circled Latin Capital Letters (U+1F150..U+1F169)
    if (cp >= 0x1f150 && cp <= 0x1f169) return String.fromCharCode(97 + (cp - 0x1f150));
    // Negative Squared Latin Capital Letters (U+1F170..U+1F189)
    if (cp >= 0x1f170 && cp <= 0x1f189) return String.fromCharCode(97 + (cp - 0x1f170));
    // Regional Indicator Symbols (U+1F1E6..U+1F1FF)
    if (cp >= 0x1f1e6 && cp <= 0x1f1ff) return String.fromCharCode(97 + (cp - 0x1f1e6));
    return ch;
  }

  function normalizeSearch(s) {
    var decomposed = String(s == null ? '' : s)
      .normalize('NFKD')
      .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u034F\u180E]/g, '')
      .replace(/[\u0300-\u036f\u0483-\u0489\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g, '')
      .toLowerCase();

    var out = '';
    for (var i = 0; i < decomposed.length; ) {
      var cp = decomposed.codePointAt(i);
      var ch = String.fromCodePoint(cp);
      out += mapFancyCodePoint(ch);
      i += cp > 0xffff ? 2 : 1;
    }
    return out;
  }
  window.chaiNormalizeSearch = normalizeSearch;

  function collapseRepeats(s) {
    return String(s || '').replace(/([a-z0-9])\1+/g, '$1');
  }

  function matchesNormalizedQuery(candidate, rawQuery) {
    var q = normalizeSearch(rawQuery);
    if (!q) return true;
    var norm = normalizeSearch(candidate);
    if (norm.indexOf(q) !== -1) return true;
    var qAlnum = q.replace(/[^a-z0-9]/g, '');
    if (qAlnum.length >= 3) {
      var normAlnum = norm.replace(/[^a-z0-9]/g, '');
      if (normAlnum.indexOf(qAlnum) !== -1) return true;
      if (collapseRepeats(normAlnum).indexOf(collapseRepeats(qAlnum)) !== -1) return true;
    }
    return false;
  }

  function memberMatchesQuery(member, rawQuery) {
    if (!rawQuery) return true;
    var q = normalizeSearch(rawQuery);
    if (!q) return true;
    var qAlnum = q.replace(/[^a-z0-9]/g, '');
    var qCollapsed = qAlnum.length >= 3 ? collapseRepeats(qAlnum) : '';

    if (member && member._normTokens) {
      var tokens = member._normTokens;
      for (var t = 0; t < tokens.length; t++) {
        var pair = tokens[t];
        if (pair[0].indexOf(q) !== -1) return true;
        if (qAlnum.length >= 3 && (pair[0].indexOf(qAlnum) !== -1 || pair[1].indexOf(qCollapsed) !== -1)) return true;
      }
      return false;
    }

    var fields = [member && member.username, member && member.displayName, member && member.globalName, member && member.handle];
    for (var i = 0; i < fields.length; i++) {
      if (fields[i] && matchesNormalizedQuery(fields[i], rawQuery)) return true;
    }
    return false;
  }
  window.chaiMatchesMemberSearch = memberMatchesQuery;

  function renderRoleFilters(groups) {
    if (!roleFiltersEl) return;
    if (!groups || !groups.length) {
      roleFiltersEl.innerHTML = '';
      return;
    }
    var hasActive = state.activeRole === 'all' || groups.some(function (g) { return g.roleId === state.activeRole; });
    if (!hasActive) state.activeRole = 'all';

    var chips = [
      '<button type="button" class="role-chip' + (state.activeRole === 'all' ? ' active' : '') + '" data-role-id="all">All</button>'
    ].concat(groups.map(function (g) {
      var color = safeColor(g.color);
      var active = state.activeRole === g.roleId ? ' active' : '';
      return '<button type="button" class="role-chip' + active + '" data-role-id="' + esc(g.roleId) + '">' +
        '<span class="role-swatch" style="background:' + color + '"></span>' +
        '<span>' + esc(g.roleName) + '</span>' +
      '</button>';
    }));
    roleFiltersEl.innerHTML = chips.join('');
    roleFiltersEl.querySelectorAll('.role-chip').forEach(function (chip) {
      chip.addEventListener('click', function () {
        state.activeRole = chip.getAttribute('data-role-id') || 'all';
        renderRoleFilters(state.groups);
        renderGroups(state.groups);
      });
    });
  }

  function renderGroups(groups) {
    if (!groupsEl) return;
    if (!groups || groups.length === 0) {
      groupsEl.innerHTML =
        '<div class="menu-group"><div class="member-empty">' +
          '<span>Nobody is online right now. Jump into the server and say hi.</span>' +
          '<a class="nav-cta" href="https://discord.gg/cnAYeh5dXa" target="_blank" rel="noopener">Open Discord</a>' +
        '</div></div>';
      return;
    }

    var roleFiltered = state.activeRole === 'all'
      ? groups
      : groups.filter(function (g) { return g.roleId === state.activeRole; });

    var visible = roleFiltered.map(function (g) {
      var filtered = state.query
        ? g.members.filter(function (m) { return memberMatchesQuery(m, state.query); })
        : g.members;
      return { roleId: g.roleId, roleName: g.roleName, color: g.color, members: filtered };
    }).filter(function (g) { return g.members.length > 0; });

    if (!visible.length) {
      groupsEl.innerHTML = '<div class="menu-group"><div class="member-empty"><span>No matching regulars online.</span></div></div>';
      return;
    }

    groupsEl.innerHTML = visible.map(function (group) {
      var color = safeColor(group.color);
    var rows = group.members.map(function (m) {
        var avatar = safeAvatar(m.avatar);
        return (
          '<div class="member-row">' +
            '<span class="member-avatar-wrap">' +
              (avatar ? '<img class="member-avatar" src="' + esc(avatar) + '" alt="" loading="lazy" decoding="async">' : '<span class="member-avatar"></span>') +
              '<span class="member-status-dot ' + statusClass(m.status) + '" title="' + esc(m.status || 'online') + '"></span>' +
            '</span>' +
            '<span class="member-name">' + esc(m.username) + '</span>' +
          '</div>'
        );
      }).join('');

      return (
        '<div class="menu-group">' +
          '<h4 style="color:' + color + '"><span class="role-swatch" style="background:' + color + '"></span>' + esc(group.roleName) + ' — ' + group.members.length + '</h4>' +
          '<div class="member-list">' + rows + '</div>' +
        '</div>'
      );
    }).join('');
  }

  function refreshMembers() {
    if (!groupsEl) return Promise.resolve();
    if (membersInFlight) return membersInFlight;
    membersInFlight = fetch(BACKEND_URL + '/api/members')
      .then(function (res) {
        if (!res.ok) throw new Error('backend unavailable');
        return res.json();
      })
      .then(function (data) {
        state.groups = (data.groups || []).map(function (g) {
          var members = Array.isArray(g.members) ? g.members.map(function (m) {
            m._normTokens = [m.username, m.displayName, m.globalName, m.handle]
              .filter(Boolean)
              .map(function (c) {
                var n = normalizeSearch(c);
                return [n, collapseRepeats(n.replace(/[^a-z0-9]/g, ''))];
              });
            return m;
          }) : [];
          return { roleId: g.roleId, roleName: g.roleName, color: g.color, members: members };
        });
        state.botOnline = true;
        applyLiveCounts(
          typeof data.onlineCount === 'number' ? data.onlineCount : null,
          typeof data.totalCount === 'number' ? data.totalCount : null
        );
        if (headCountEl) {
          headCountEl.dataset.source = 'bot';
          headCountEl.textContent = data.onlineCount;
        }
        if (headLabelEl) headLabelEl.textContent = 'Online in server';
        renderRoleFilters(state.groups);
        renderGroups(state.groups);
      })
      .catch(function () {
        if (headCountEl) {
          headCountEl.dataset.source = 'fallback';
          headCountEl.textContent = state.inviteOnline !== null ? formatCount(state.inviteOnline) : 'Live';
        }
        if (headLabelEl) {
          headLabelEl.textContent = state.inviteOnline !== null
            ? 'Online via Discord · Bot roster offline'
            : 'Bot roster offline';
        }
        renderRoleFilters([]);
        groupsEl.innerHTML =
          '<div class="menu-group"><div class="member-empty">' +
            '<span>Role-by-role member cards light up automatically once the Chai Discord bot is connected. Hop into the server to see who is in voice right now.</span>' +
            '<a class="nav-cta" href="https://discord.gg/cnAYeh5dXa" target="_blank" rel="noopener">Join Lounge</a>' +
          '</div></div>';
      })
      .finally(function () {
        membersInFlight = null;
      });
    return membersInFlight;
  }

  if (searchEl) {
    searchEl.addEventListener('input', function (e) {
      state.query = e.target.value.trim();
      if (state.groups.length) renderGroups(state.groups);
    });
  }

  function pollAll() {
    lastPollAt = Date.now();
    refreshCounts();
    refreshMembers();
    refreshVoiceChannels();
  }

  pollAll();
  setInterval(function () {
    if (document.hidden) return;
    pollAll();
  }, 30000);

  // Voice channels change quickly, so refresh them more often than the rest.
  setInterval(function () {
    if (document.hidden) return;
    refreshVoiceChannels();
  }, 10000);

  // Refresh the VC board immediately after login / logout (no manual page refresh needed).
  window.addEventListener('chai:auth-changed', function () {
    refreshVoiceChannels(true);
  });
  // Same, when login/logout happens in another tab.
  window.addEventListener('storage', function (e) {
    if (e.key === 'chai_token') refreshVoiceChannels(true);
  });

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && Date.now() - lastPollAt >= 15000) {
        pollAll();
      }
    });
  }

  function authHeaders() {
    var headers = {};
    try {
      var token = localStorage.getItem('chai_token');
      if (token) headers.Authorization = 'Bearer ' + token;
    } catch (e) {}
    return headers;
  }

  function scheduleVcFastRetry() {
    if (vcRetryTimer || document.hidden || vcRetryCount >= VC_MAX_FAST_RETRIES) return false;
    vcRetryCount += 1;
    vcRetryTimer = setTimeout(function () {
      vcRetryTimer = null;
      if (!document.hidden) refreshVoiceChannels();
    }, VC_FAST_RETRY_MS);
    return true;
  }

  function refreshVoiceChannels(force) {
    var gridEl = document.getElementById('vcLiveGrid');
    var summaryEl = document.getElementById('vcLiveSummary');
    if (!gridEl) return Promise.resolve();
    if (vcInFlight) {
      // A request that started before login finished carries no token, so re-fetch once it settles.
      if (!force) return vcInFlight;
      return vcInFlight.then(function () { return refreshVoiceChannels(false); });
    }
    if (vcRetryTimer) {
      clearTimeout(vcRetryTimer);
      vcRetryTimer = null;
    }

    vcInFlight = fetch(BACKEND_URL + '/api/voice-channels', { headers: authHeaders() })
      .then(function (res) { if (!res.ok) throw new Error('vc unavailable'); return res.json(); })
      .then(function (data) {
        vcRetryCount = 0;
        var channels = Array.isArray(data.channels) ? data.channels : [];
        var totalVcs = Number(data.totalActiveVcs || channels.length || 0);
        var totalInVoice = Number(data.totalInVoice || 0);

        if (summaryEl) {
          summaryEl.textContent = totalVcs > 0
            ? (totalVcs + ' active VC' + (totalVcs === 1 ? '' : 's') + ' · ' + totalInVoice + ' in voice')
            : '0 active VCs right now';
        }

        if (!channels.length) {
          gridEl.innerHTML = '<div class="vc-empty">No active voice channels right now — hop into a VC on Discord to light up the room.</div>';
          return;
        }

        gridEl.innerHTML = channels.map(function (ch) {
          var limitNum = Number(ch.userLimit || 0);
          var limitText = limitNum > 0 ? ('/' + esc(String(limitNum))) : '';
          var membersList = Array.isArray(ch.members) ? ch.members : null;
          var membersHtml = membersList
            ? membersList.map(function (m) {
                var avatar = safeAvatar(m.avatar);
                var flags = [];
                if (m.streaming) flags.push('<span class="vc-flag-live">LIVE</span>');
                if (m.camera) flags.push('<span>CAM</span>');
                if (m.deafened) flags.push('<span>DEAF</span>');
                else if (m.muted) flags.push('<span>MUTED</span>');

                return '<li class="vc-member-row">' +
                  (avatar ? '<img class="vc-member-avatar" src="' + esc(avatar) + '" alt="" loading="lazy">' : '<span class="vc-member-avatar"></span>') +
                  '<span class="vc-member-name">' + esc(m.username) + '</span>' +
                  (flags.length ? '<span class="vc-member-flags">' + flags.join('') + '</span>' : '') +
                '</li>';
              }).join('')
            : '<li class="vc-member-row"><span class="vc-member-name">Sign in with Discord to view active members</span></li>';

          return '<article class="vc-card">' +
            '<div class="vc-card-head">' +
              '<span class="vc-card-name" title="' + esc(ch.name) + '">🔊 ' + esc(ch.name) + '</span>' +
              '<span class="vc-card-count tabular">' + esc(String(ch.memberCount || 0)) + limitText + ' in VC</span>' +
            '</div>' +
            '<ul class="vc-member-list">' + membersHtml + '</ul>' +
          '</article>';
        }).join('');
      })
      .catch(function () {
        if (scheduleVcFastRetry()) {
          if (summaryEl && !gridEl.innerHTML.trim()) {
            summaryEl.textContent = 'Checking live voice channels…';
          }
          return;
        }
        if (summaryEl) summaryEl.textContent = 'Live VC status unavailable';
        if (gridEl && !gridEl.innerHTML.trim()) {
          gridEl.innerHTML = '<div class="vc-empty">Could not load live voice channels right now.</div>';
        }
      })
      .finally(function () {
        vcInFlight = null;
      });
    return vcInFlight;
  }
})();
