const { EmbedBuilder } = require('discord.js');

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

function safeStr(value, fallback = 'N/A', maxLen = 900) {
  if (value === undefined || value === null || value === '') return fallback;
  const str = String(value);
  return str.length > maxLen ? `${str.slice(0, maxLen - 3)}...` : str;
}

/**
 * Creates a fire-and-forget Discord logger for the 7 CHAI LOUNGE database channels.
 * Never logs sensitive tokens, secrets, or passwords.
 */
function createDiscordDbLogger({ discord, onSendError } = {}) {
  async function sendToChannel(channelKey, payload) {
    const channelId = getChannelId(channelKey);
    if (!channelId) return false;
    if (!discord || typeof discord.isReady !== 'function' || !discord.isReady()) return false;
    try {
      const channel = discord.channels.cache.get(channelId) || await discord.channels.fetch(channelId);
      if (!channel || typeof channel.send !== 'function') return false;
      await channel.send(payload);
      return true;
    } catch (err) {
      if (typeof onSendError === 'function') {
        onSendError(channelKey, channelId, err);
      } else {
        console.error(`[discord-db-logger] Failed sending to ${channelKey} (${channelId}):`, err.message);
      }
      return false;
    }
  }

  function dispatch(channelKey, payload) {
    sendToChannel(channelKey, payload).catch((err) => {
      console.error(`[discord-db-logger] Unexpected error for ${channelKey}:`, err.message);
    });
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
      embed.addFields({ name: 'Detected Changes', value: changedFields.join(', '), inline: false });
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
      .setTitle(`Authorization Event: ${safeStr(eventType)}`)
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
      .setTitle(`Admin Access Log: ${safeStr(action)}`)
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
      .setTitle(`Unauthorized / Failed Authorization: ${safeStr(reason)}`)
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
      .setTitle(`Returning User: ${safeStr(triggerReason)}`)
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

  return {
    CHANNEL_ENV_MAP,
    getChannelId,
    buildAvatarUrl,
    buildBannerUrl,
    sendToChannel,
    logAuthorizedUser,
    logUserProfile,
    logAuthorizationEvent,
    logAccessEvent,
    logUnauthorizedAttempt,
    logReturningUser,
    logProfileAccessReport,
  };
}

module.exports = {
  createDiscordDbLogger,
  CHANNEL_ENV_MAP,
  buildAvatarUrl,
  buildBannerUrl,
};
