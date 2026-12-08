// Chai Lounge — Live Discord Counts & Role-Grouped Member Board (with search filter)
(function () {
  var BACKEND_URL = window.CHAI_BACKEND_URL || (
    (location.protocol === 'file:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
      ? 'http://localhost:3000'
      : location.origin
  );

  var INVITE_CODE = 'U5NhJ76Rxc';
  var onlineEl = document.getElementById('statOnline');
  var membersEl = document.getElementById('statMembers');
  var heroLiveEl = document.getElementById('heroLiveCount');
  var groupsEl = document.getElementById('roleGroups');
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

  function refreshCounts() {
    fetch('https://discord.com/api/v9/invites/' + INVITE_CODE + '?with_counts=true')
      .then(function (res) { if (!res.ok) throw new Error('bad response'); return res.json(); })
      .then(function (data) {
        if (typeof data.approximate_presence_count === 'number') {
          state.inviteOnline = data.approximate_presence_count;
          var formatted = formatCount(data.approximate_presence_count);
          if (onlineEl) onlineEl.textContent = formatted;
          if (heroLiveEl) heroLiveEl.textContent = formatted + ' online · Brewing 24/7 on Discord';
          if (headCountEl && headCountEl.dataset.source === 'fallback') {
            headCountEl.textContent = formatted;
          }
        }
        if (membersEl && typeof data.approximate_member_count === 'number') {
          membersEl.textContent = formatCount(data.approximate_member_count);
        }
      })
      .catch(function () {
        if (onlineEl && onlineEl.textContent === '…') onlineEl.textContent = '—';
        if (membersEl && membersEl.textContent === '…') membersEl.textContent = '—';
      });
  }

  function normalizeSearch(s) {
    return String(s == null ? '' : s)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function renderGroups(groups) {
    if (!groupsEl) return;
    if (!groups || groups.length === 0) {
      groupsEl.innerHTML =
        '<div class="menu-group"><div class="member-empty">' +
          '<span>Nobody is online right now. Jump into the server and say hi.</span>' +
          '<a class="nav-cta" href="https://discord.gg/U5NhJ76Rxc" target="_blank" rel="noopener">Open Discord</a>' +
        '</div></div>';
      return;
    }

    var q = normalizeSearch(state.query);
    var visible = groups.map(function (g) {
      var filtered = q ? g.members.filter(function (m) { return normalizeSearch(m.username).indexOf(q) !== -1; }) : g.members;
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
              (avatar ? '<img class="member-avatar" src="' + esc(avatar) + '" alt="" loading="lazy">' : '<span class="member-avatar"></span>') +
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
    if (!groupsEl) return;
    fetch(BACKEND_URL + '/api/members')
      .then(function (res) {
        if (!res.ok) throw new Error('backend unavailable');
        return res.json();
      })
      .then(function (data) {
        state.groups = data.groups || [];
        if (headCountEl) {
          headCountEl.dataset.source = 'bot';
          headCountEl.textContent = data.onlineCount;
        }
        if (headLabelEl) headLabelEl.textContent = 'Online in server';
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
        groupsEl.innerHTML =
          '<div class="menu-group"><div class="member-empty">' +
            '<span>Role-by-role member cards light up automatically once the Chai Discord bot is connected. Hop into the server to see who is in voice right now.</span>' +
            '<a class="nav-cta" href="https://discord.gg/U5NhJ76Rxc" target="_blank" rel="noopener">Join Lounge</a>' +
          '</div></div>';
      });
  }

  if (searchEl) {
    searchEl.addEventListener('input', function (e) {
      state.query = e.target.value.trim();
      if (state.groups.length) renderGroups(state.groups);
    });
  }

  refreshCounts();
  refreshMembers();
  refreshVoiceChannels();
  setInterval(refreshCounts, 10000);
  setInterval(refreshMembers, 10000);
  setInterval(refreshVoiceChannels, 10000);

  function refreshVoiceChannels() {
    var gridEl = document.getElementById('vcLiveGrid');
    var summaryEl = document.getElementById('vcLiveSummary');
    if (!gridEl) return;

    fetch(BACKEND_URL + '/api/voice-channels')
      .then(function (res) { if (!res.ok) throw new Error('vc unavailable'); return res.json(); })
      .then(function (data) {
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
          var limitText = ch.userLimit > 0 ? ('/' + ch.userLimit) : '';
          var membersHtml = (ch.members || []).map(function (m) {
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
          }).join('');

          return '<article class="vc-card">' +
            '<div class="vc-card-head">' +
              '<span class="vc-card-name" title="' + esc(ch.name) + '">🔊 ' + esc(ch.name) + '</span>' +
              '<span class="vc-card-count tabular">' + esc(ch.memberCount) + limitText + ' in VC</span>' +
            '</div>' +
            '<ul class="vc-member-list">' + membersHtml + '</ul>' +
          '</article>';
        }).join('');
      })
      .catch(function () {
        if (summaryEl) summaryEl.textContent = 'Live VC status unavailable';
        if (gridEl && !gridEl.innerHTML.trim()) {
          gridEl.innerHTML = '<div class="vc-empty">Could not load live voice channels right now.</div>';
        }
      });
  }
})();
