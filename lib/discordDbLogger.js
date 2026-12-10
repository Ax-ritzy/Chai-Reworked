const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EmbedBuilder } = require('discord.js');
const { createAuditOutbox, DeferredDelivery, isDeferred } = require('./auditOutbox');

const CHANNEL_ENV_MAP = {
  authorizedUsers: 'AUTHORIZED_USERS_CHANNEL_ID',
  userProfiles: 'USER_PROFILES_CHANNEL_ID',
  authorizationLogs: 'AUTHORIZATION_LOGS_CHANNEL_ID',
  accessLogs: 'ACCESS_LOGS_CHANNEL_ID',
  unauthorizedLogs: 'UNAUTHORIZED_LOGS_CHANNEL_ID',
  returningUsersLogs: 'RETURNING_USERS_LOGS_CHANNEL_ID',
  profileAccessLogs: 'PROFILE_ACCESS_LOGS_CHANNEL_ID',
};

function getChannelId(key) {
  const envName = CHANNEL_ENV_MAP[key];
  return envName ? String(process.env[envName] || '').trim() : '';
}

function buildAvatarUrl(userId, avatarHash) {
  if (!userId || !avatarHash) return null;
  const ext = String(avatarHash).startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/avatars/${userId}/${avatarHash}.${ext}?size=256`;
}

function buildBannerUrl(userId, bannerHash) {
  if (!userId || !bannerHash) return null;
  const ext = String(bannerHash).startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/banners/${userId}/${bannerHash}.${ext}?size=512`;
}

function toValidDate(isoOrDate) {
  const date = isoOrDate ? new Date(isoOrDate) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function formatTimestamp(isoOrDate) {
  const date = isoOrDate ? new Date(isoOrDate) : new Date();
  if (Number.isNaN(date.getTime())) return String(isoOrDate || 'Unknown');
  const unix = Math.floor(date.getTime() / 1000);
  return `<t:${unix}:F> (\`${date.toISOString()}\`)`;
}

// Discord rejects embed titles over 256 chars and field values over 1024; an
// oversized value throws and silently loses the audit entry. Keep titles short.
const warnedKeys = new Set();
function warnOnce(key, message) {
  if (warnedKeys.has(key)) return;
  warnedKeys.add(key);
  console.warn(message);
}

function safeStr(value, fallback = 'N/A', maxLen = 900) {
  if (value === undefined || value === null || value === '') return fallback;
  const str = String(value);
  return str.length > maxLen ? `${str.slice(0, maxLen - 3)}...` : str;
}

/**
 * Creates the Discord logger for the 7 CHAI LOUNGE database channels.
 * Never logs sensitive tokens, secrets, or passwords.
 *
 * Events go through a persistent outbox (see lib/auditOutbox.js). When outboxFile
 * is given, queued events survive restarts and Discord outages, and are retried
 * with backoff until delivered or dead-lettered. Without outboxFile the queue is
 * kept in memory only, which still retries but does not survive a restart.
 */
function createDiscordDbLogger({ discord, onSendError, onPersistError, outboxFile = null, auditLogFile = null, outboxOptions = {} } = {}) {
  const resolvedAuditLogFile = auditLogFile || (outboxFile ? path.join(path.dirname(outboxFile), 'audit-events.jsonl') : null);

  function persistAuditRecord(channelKey, payload) {
    if (!resolvedAuditLogFile) return;
    try {
      fs.mkdirSync(path.dirname(resolvedAuditLogFile), { recursive: true, mode: 0o700 });
      const record = {
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        channelKey,
        payload,
      };
      fs.appendFileSync(resolvedAuditLogFile, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    } catch (err) {
      console.error(`[discord-db-logger] Could not persist ${channelKey} audit record:`, err.message);
    }
  }
  // Single send attempt. Throws DeferredDelivery when the target is not ready
  // (retry later), and the Discord error otherwise. Does not call onSendError.
  async function sendOnce(channelKey, payload) {
    const channelId = getChannelId(channelKey);
    if (!channelId) {
      throw new DeferredDelivery(`${CHANNEL_ENV_MAP[channelKey] || channelKey} is not set`);
    }
    if (!discord || typeof discord.isReady !== 'function' || !discord.isReady()) {
      throw new DeferredDelivery('bot not ready');
    }
    const channel = discord.channels.cache.get(channelId) || await discord.channels.fetch(channelId);
    if (!channel || typeof channel.send !== 'function') {
      const err = new Error(`channel ${channelId} is not text-sendable`);
      err.permanent = true;
      throw err;
    }
    await channel.send(payload);
  }

  // Direct, non-queued send. Resolves true on delivery, false otherwise.
  async function sendToChannel(channelKey, payload) {
    try {
      await sendOnce(channelKey, payload);
      return true;
    } catch (err) {
      if (isDeferred(err)) {
        warnOnce(`defer:${channelKey}:${err.message}`, `[discord-db-logger] ${channelKey} not sent (${err.message}).`);
        return false;
      }
      const channelId = getChannelId(channelKey);
      if (typeof onSendError === 'function') {
        onSendError(channelKey, channelId, err);
      } else {
        console.error(`[discord-db-logger] Failed sending to ${channelKey} (${channelId}):`, err.message);
      }
      return false;
    }
  }

  // Outbox delivery: same as sendOnce, but reports real failures to onSendError
  // so an operator can see them. The outbox handles retry and dead-lettering.
  async function deliver(entry, payload) {
    try {
      await sendOnce(entry.channelKey, payload);
    } catch (err) {
      if (!isDeferred(err)) {
        const channelId = getChannelId(entry.channelKey);
        if (typeof onSendError === 'function') onSendError(entry.channelKey, channelId, err);
      }
      throw err;
    }
  }

  const outbox = createAuditOutbox({
    file: outboxFile,
    deliver,
    onDeadLetter: (entry) => {
      console.error(`[discord-db-logger] ${entry.channelKey} audit event ${entry.id} is dead-lettered; it is kept on disk for review.`);
    },
    onPersistError: (err, info) => {
      if (info && info.allPersistenceFailed) {
        console.error(`[discord-db-logger] CRITICAL: All audit outbox persistence targets failed (${info.pendingCount} pending event(s) in memory only):`, err?.message || err);
      }
      if (typeof onPersistError === 'function') {
        onPersistError(err, info);
      }
    },
    ...outboxOptions,
  });

  const onDiscordReady = () => {
    outbox.flush({ force: true }).catch((err) => {
      console.error('[discord-db-logger] Failed flushing audit outbox on reconnect:', err.message);
    });
  };
  if (discord && typeof discord.on === 'function') {
    discord.on('ready', onDiscordReady);
  }

  // Persists the audit record independently of Discord delivery, then queues it.
  // Never throws into the caller.
  function dispatch(channelKey, payload) {
    persistAuditRecord(channelKey, payload);
    try {
      outbox.enqueue({ channelKey, payload }, payload);
    } catch (err) {
      console.error(`[discord-db-logger] Could not queue ${channelKey} audit event:`, err.message);
    }
  }

  // 1. #authorized-users
  function logAuthorizedUser({
    discordUserId,
    username,
    displayName,
    avatarHash,
    bannerHash,
    authorizedAt,
    isReauthorization,
    scope = 'identify',
  }) {
    const avatarUrl = buildAvatarUrl(discordUserId, avatarHash);
    const bannerUrl = buildBannerUrl(discordUserId, bannerHash);
    const statusText = isReauthorization ? 'Authorized (Reauthorized)' : 'Authorized (First Time)';

    const embed = new EmbedBuilder()
      .setTitle(isReauthorization ? 'Authorized User Updated' : 'New Authorized User')
      .setColor(0x2ecc71)
      .addFields(
        { name: 'Discord User ID', value: `\`${safeStr(discordUserId)}\``, inline: true },
        { name: 'Discord Username', value: safeStr(username), inline: true },
        { name: 'Display Name', value: safeStr(displayName), inline: true },
        { name: 'Authorization Status', value: statusText, inline: true },
        { name: 'Granted OAuth2 Scope', value: `\`${safeStr(scope, 'identify')}\``, inline: true },
        { name: 'Authorization Date', value: formatTimestamp(authorizedAt), inline: false },
        { name: 'Avatar URL', value: avatarUrl || 'Not set', inline: false },
        { name: 'Banner URL', value: bannerUrl || 'Not available', inline: false },
      )
      .setTimestamp(toValidDate(authorizedAt));

    if (avatarUrl) embed.setThumbnail(avatarUrl);
    if (bannerUrl) embed.setImage(bannerUrl);

    dispatch('authorizedUsers', { embeds: [embed] });
  }

  // 2. #user-profiles
  function logUserProfile({
    discordUserId,
    username,
    displayName,
    avatarHash,
    bannerHash,
    updatedAt,
    changedFields = [],
  }) {
    const avatarUrl = buildAvatarUrl(discordUserId, avatarHash);
    const bannerUrl = buildBannerUrl(discordUserId, bannerHash);

    const embed = new EmbedBuilder()
      .setTitle('User Profile Record')
      .setColor(0x3498db)
      .addFields(
        { name: 'Discord User ID', value: `\`${safeStr(discordUserId)}\``, inline: true },
        { name: 'Username', value: safeStr(username), inline: true },
        { name: 'Display Name', value: safeStr(displayName), inline: true },
        { name: 'Avatar Hash', value: avatarHash ? `\`${avatarHash}\`` : 'None', inline: true },
        { name: 'Banner Hash', value: bannerHash ? `\`${bannerHash}\`` : 'None', inline: true },
        { name: 'Profile Last-Updated', value: formatTimestamp(updatedAt), inline: false },
        { name: 'Avatar URL', value: avatarUrl || 'Not set', inline: false },
        { name: 'Banner URL', value: bannerUrl || 'Not available', inline: false },
      )
      .setTimestamp(toValidDate(updatedAt));

    if (Array.isArray(changedFields) && changedFields.length) {
      embed.addFields({ name: 'Detected Changes', value: safeStr(changedFields.join(', ')), inline: false });
    }
    if (avatarUrl) embed.setThumbnail(avatarUrl);
    if (bannerUrl) embed.setImage(bannerUrl);

    dispatch('userProfiles', { embeds: [embed] });
  }

  // 3. #authorization-logs
  function logAuthorizationEvent({
    eventType,
    discordUserId = null,
    username = null,
    scope = null,
    error = null,
    details = null,
    timestamp,
  }) {
    const isError = eventType === 'Authorization error';
    const isRevocation = eventType === 'Revocation / Logout';
    const color = isError ? 0xe74c3c : isRevocation ? 0xf39c12 : 0x2ecc71;

    const embed = new EmbedBuilder()
      .setTitle(`Authorization Event: ${safeStr(eventType, 'Unknown', 200)}`)
      .setColor(color)
      .addFields(
        { name: 'Event', value: safeStr(eventType), inline: true },
        { name: 'Discord User ID', value: discordUserId ? `\`${discordUserId}\`` : 'Unknown', inline: true },
        { name: 'Username', value: safeStr(username, 'Unknown'), inline: true },
      )
      .setTimestamp(toValidDate(timestamp));

    if (scope) {
      embed.addFields({ name: 'Granted Scopes', value: `\`${safeStr(scope)}\``, inline: true });
    }
    if (error) {
      embed.addFields({ name: 'Error', value: safeStr(error), inline: false });
    }
    if (details) {
      embed.addFields({ name: 'Details', value: safeStr(details), inline: false });
    }
    embed.addFields({ name: 'Time', value: formatTimestamp(timestamp), inline: false });

    dispatch('authorizationLogs', { embeds: [embed] });
  }

  // 4. #access-logs
  function logAccessEvent({
    action,
    adminId = 'Owner',
    target = null,
    details = null,
    ip = null,
    success = true,
    timestamp,
  }) {
    const embed = new EmbedBuilder()
      .setTitle(`Admin Access Log: ${safeStr(action, 'Unknown', 200)}`)
      .setColor(success ? 0x9b59b6 : 0xe74c3c)
      .addFields(
        { name: 'Action', value: safeStr(action), inline: true },
        { name: 'Admin ID', value: `\`${safeStr(adminId, 'Owner')}\``, inline: true },
        { name: 'Status', value: success ? 'Success' : 'Failed', inline: true },
      )
      .setTimestamp(toValidDate(timestamp));

    if (target) embed.addFields({ name: 'Target', value: safeStr(target), inline: false });
    if (details) embed.addFields({ name: 'Details', value: safeStr(details), inline: false });
    if (ip) embed.addFields({ name: 'Source IP', value: `\`${safeStr(ip)}\``, inline: true });
    embed.addFields({ name: 'Time', value: formatTimestamp(timestamp), inline: false });

    dispatch('accessLogs', { embeds: [embed] });
  }

  // 5. #unauthorized-logs
  function logUnauthorizedAttempt({
    discordUserId = null,
    reason,
    errorDescription = null,
    timestamp,
  }) {
    const embed = new EmbedBuilder()
      .setTitle(`Unauthorized / Failed Authorization: ${safeStr(reason, 'Unknown', 200)}`)
      .setColor(0xe74c3c)
      .addFields(
        { name: 'Failure Reason', value: safeStr(reason), inline: true },
        { name: 'User ID', value: discordUserId ? `\`${discordUserId}\`` : 'Unknown', inline: true },
        { name: 'Error Description', value: safeStr(errorDescription, 'No additional description'), inline: false },
        { name: 'Time', value: formatTimestamp(timestamp), inline: false },
      )
      .setTimestamp(toValidDate(timestamp));

    dispatch('unauthorizedLogs', { embeds: [embed] });
  }

  // 6. #returning-users-logs
  function logReturningUser({
    discordUserId = null,
    username = null,
    visitorId = null,
    firstVisitAt,
    latestVisitAt,
    firstAuthorizedAt = null,
    latestAuthorizedAt = null,
    totalVisits = 0,
    totalAuthorizations = 0,
    triggerReason = 'Returning visit',
  }) {
    const embed = new EmbedBuilder()
      .setTitle(`Returning User: ${safeStr(triggerReason, 'Returning visit', 200)}`)
      .setColor(0xf1c40f)
      .addFields(
        { name: 'Discord User ID', value: discordUserId ? `\`${discordUserId}\`` : 'Not recognized', inline: true },
        { name: 'Username', value: safeStr(username, 'Not available'), inline: true },
        { name: 'Visitor Session ID', value: visitorId ? `\`${visitorId}\`` : 'N/A', inline: true },
        { name: 'First Tracked Visit', value: firstVisitAt ? formatTimestamp(firstVisitAt) : 'N/A', inline: false },
        { name: 'Latest Tracked Visit', value: latestVisitAt ? formatTimestamp(latestVisitAt) : 'N/A', inline: false },
        { name: 'First Authorization Date', value: firstAuthorizedAt ? formatTimestamp(firstAuthorizedAt) : 'Not authorized', inline: true },
        { name: 'Latest Authorization Date', value: latestAuthorizedAt ? formatTimestamp(latestAuthorizedAt) : 'Not authorized', inline: true },
        { name: 'Total Tracked Visits', value: String(totalVisits), inline: true },
        { name: 'Total Successful Authorizations', value: String(totalAuthorizations), inline: true },
      )
      .setTimestamp(toValidDate(latestVisitAt));

    dispatch('returningUsersLogs', { embeds: [embed] });
  }

  // 7. #profile-access-logs
  function logProfileAccessReport({
    discordUserId,
    username,
    usernameRetrieved,
    avatarRetrieved,
    bannerRetrieved,
    scope = 'identify',
    timestamp,
  }) {
    const timeStr = toValidDate(timestamp).toISOString();
    const safeReportName = safeStr(username, 'Unknown').replace(/```/g, "'''");
    const reportLines = [
      'PROFILE ACCESS REPORT',
      'SUCCESS',
      `User: ${safeReportName}`,
      '',
      `Discord ID: ${safeStr(discordUserId)}`,
      `- Username: ${usernameRetrieved ? 'Retrieved' : 'Not available'}`,
      `- Avatar: ${avatarRetrieved ? 'Retrieved' : 'Not set'}`,
      `- Banner: ${bannerRetrieved ? 'Retrieved' : 'Not available'}`,
      `Scope: ${safeStr(scope, 'identify')}`,
      '',
      `Time: ${timeStr}`,
    ];

    const embed = new EmbedBuilder()
      .setTitle('PROFILE ACCESS REPORT')
      .setDescription(`\`\`\`\n${reportLines.join('\n')}\n\`\`\``)
      .setColor(0x1abc9c)
      .setTimestamp(toValidDate(timestamp));

    dispatch('profileAccessLogs', { embeds: [embed] });
  }

  // Callers sit inside OAuth and payment flows. A bad log input must never throw
  // into them, so each public method is wrapped and reports its own failure.
  const guarded = (name, fn) => (args) => {
    try {
      fn(args);
      return true;
    } catch (err) {
      console.error(`[discord-db-logger] ${name} could not build its embed:`, err.message);
      return false;
    }
  };

  return {
    CHANNEL_ENV_MAP,
    getChannelId,
    buildAvatarUrl,
    buildBannerUrl,
    sendToChannel,
    getOutboxStats: () => outbox.stats(),
    getOutboxPersistStatus: () => outbox.persistStatus(),
    getDeadLetters: () => outbox.deadLetters(),
    retryDeadLetters: () => outbox.retryDeadLetters(),
    flushOutbox: () => outbox.flush(),
    stopOutbox: () => {
      if (discord && typeof discord.off === 'function') {
        discord.off('ready', onDiscordReady);
      }
      return outbox.stop();
    },
    logAuthorizedUser: guarded('logAuthorizedUser', logAuthorizedUser),
    logUserProfile: guarded('logUserProfile', logUserProfile),
    logAuthorizationEvent: guarded('logAuthorizationEvent', logAuthorizationEvent),
    logAccessEvent: guarded('logAccessEvent', logAccessEvent),
    logUnauthorizedAttempt: guarded('logUnauthorizedAttempt', logUnauthorizedAttempt),
    logReturningUser: guarded('logReturningUser', logReturningUser),
    logProfileAccessReport: guarded('logProfileAccessReport', logProfileAccessReport),
  };
}

module.exports = {
  createDiscordDbLogger,
  CHANNEL_ENV_MAP,
  buildAvatarUrl,
  buildBannerUrl,
};
