// Chai Lounge shop backend
// -------------------------------------------------------------
// LOGIN
// "Login with Discord" (OAuth2). Buyers are identified by their Discord
// account, and only members of your server can log in. Buying requires login.
//
// MANUAL UPI CHECKOUT
// 1. Logged-in buyer picks an item and sees your UPI QR.
// 2. After paying, they upload a screenshot via POST /api/payment-proof.
// 3. The order goes to status "proof_submitted" and is reviewed by staff in Discord.
// 4. Staff confirm or reject the payment in Discord (grants the Discord role, or posts
//    a note for non-role items).
//
// MEMBERS LIST
// GET /api/members returns everyone currently online, grouped under their
// highest "hoisted" Discord role.
// -------------------------------------------------------------

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const crypto = require('crypto');
const { verifyPaymentProof } = require('./lib/paymentProofVerifier');
const { createDiscordDbLogger } = require('./lib/discordDbLogger');
const {
  Client,
  GatewayIntentBits,
  AttachmentBuilder,
  PermissionFlagsBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  SlashCommandBuilder,
  InteractionContextType,
} = require('discord.js');

const PORT = process.env.PORT || 3000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DISCORD_API = 'https://discord.com/api';
const REQUIRE_GUILD_MEMBER = String(process.env.DISCORD_REQUIRE_GUILD_MEMBER || 'false').trim().toLowerCase() === 'true';

let DATA_DIR;
let UPLOAD_DIR;
let DB_FILE;
let USERS_FILE;
let SESSIONS_FILE;
let ATTEMPTS_FILE;
let VISITORS_FILE;
let CONFIG_FILE;
const PUBLIC_DIR = path.join(__dirname, 'public');

function setStoragePaths({ dataDir, uploadDir } = {}) {
  const resolvedDataDir = dataDir
    ? path.resolve(dataDir)
    : (process.env.CHAI_DATA_DIR ? path.resolve(process.env.CHAI_DATA_DIR) : __dirname);
  const resolvedUploadDir = uploadDir
    ? path.resolve(uploadDir)
    : (process.env.CHAI_UPLOAD_DIR
      ? path.resolve(process.env.CHAI_UPLOAD_DIR)
      : (dataDir || process.env.CHAI_DATA_DIR ? path.join(resolvedDataDir, 'uploads') : path.join(__dirname, 'uploads')));

  DATA_DIR = resolvedDataDir;
  UPLOAD_DIR = resolvedUploadDir;
  DB_FILE = path.join(DATA_DIR, 'orders.json');
  USERS_FILE = path.join(DATA_DIR, 'users.json');
  SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
  ATTEMPTS_FILE = path.join(DATA_DIR, 'attempts.json');
  VISITORS_FILE = path.join(DATA_DIR, 'visitors.json');
  CONFIG_FILE = path.join(DATA_DIR, 'shop-config.json');

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

setStoragePaths();

// ---------- shop catalogue (single source of truth, server-side) ----------
// Prices are in paise (₹1 = 100 paise).
const PERK_DURATION_DAYS = 30;
const PERK_DURATION_MS = PERK_DURATION_DAYS * 24 * 60 * 60 * 1000;
const vipPriceOverride = Number(process.env.VIP_VOICE_PRICE_PAISE);
const SHOP_ITEMS = {
  custom_role_colour: { name: 'Legendary Package',     amount: 4900, type: 'role', roleEnv: 'DISCORD_ROLE_LEGENDARY', fallbackRoleEnvs: ['DISCORD_ROLE_CUSTOM_COLOUR'], durationDays: PERK_DURATION_DAYS, protected: true },
  regulars_badge:     { name: 'Godlike Regulars Pass', amount: 9900, type: 'role', roleEnv: 'DISCORD_ROLE_GODLIKE',   fallbackRoleEnvs: ['DISCORD_ROLE_REGULAR_BADGE'], durationDays: PERK_DURATION_DAYS, protected: true },
  vip_voice_access:   { name: 'VIP Voice Access',      amount: Number.isFinite(vipPriceOverride) && vipPriceOverride >= 100 ? Math.round(vipPriceOverride) : 14900, type: 'role', roleEnv: 'DISCORD_ROLE_VIP_VOICE' },
  pin_message:        { name: 'Mythic',                amount: 2900, type: 'role', roleEnv: 'DISCORD_ROLE_MYTHIC',    durationDays: PERK_DURATION_DAYS, protected: true },
};

function getItemRoleId(item) {
  if (!item) return '';
  const envs = [item.roleEnv, ...(Array.isArray(item.fallbackRoleEnvs) ? item.fallbackRoleEnvs : [])].filter(Boolean);
  for (const envName of envs) {
    const val = String(process.env[envName] || '').trim();
    if (val) return val;
  }
  return '';
}

const YOUPI_API_URL = String(process.env.YOUPI_API_URL || '').trim().replace(/\/+$/, '');
const YOUPI_CHECKOUT_URL = String(process.env.YOUPI_CHECKOUT_URL || '').trim().replace(/\/+$/, '');
const YOUPI_MERCHANT_ID = String(process.env.YOUPI_MERCHANT_ID || '00000000-0000-0000-0000-000000000001').trim();
const YOUPI_WEBHOOK_SECRET = String(process.env.YOUPI_WEBHOOK_SECRET || '').trim();
const YOUPI_ADMIN_TOKEN = String(process.env.YOUPI_ADMIN_TOKEN || '').trim();

// ---------- atomic JSON storage helpers + per-file mutex ----------
function hasOwn(obj, key) {
  return Boolean(obj && typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key));
}
function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function cloneFallback(fallback) {
  return Array.isArray(fallback) ? [...fallback] : (fallback && typeof fallback === 'object' ? { ...fallback } : fallback);
}
function readJson(file, fallback) {
  if (!fs.existsSync(file)) return cloneFallback(fallback);
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.trim()) return cloneFallback(fallback);
  try {
    return JSON.parse(raw);
  } catch (err) {
    const backup = `${file}.corrupt-${Date.now()}`;
    try { fs.copyFileSync(file, backup); } catch {}
    console.error(`[storage] Failed parsing ${path.basename(file)} (backed up to ${path.basename(backup)}):`, err.message);
    return cloneFallback(fallback);
  }
}
function writeJson(file, data) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}
const fileLocks = new Map();
function withFileLock(file, task) {
  const key = path.resolve(file);
  const prev = fileLocks.get(key) || Promise.resolve();
  const next = prev.then(task, task);
  const tail = next.catch(() => {});
  fileLocks.set(key, tail);
  tail.finally(() => {
    if (fileLocks.get(key) === tail) fileLocks.delete(key);
  });
  return next;
}
function updateJson(file, fallback, mutator) {
  return withFileLock(file, async () => {
    const current = readJson(file, fallback);
    const updated = await mutator(current);
    const toWrite = updated === undefined ? current : updated;
    writeJson(file, toWrite);
    return toWrite;
  });
}
const loadOrders = () => readJson(DB_FILE, {});
const saveOrders = (o) => writeJson(DB_FILE, o);
const updateOrders = (fn) => updateJson(DB_FILE, {}, fn);
const loadUsers = () => readJson(USERS_FILE, {}); // keyed by Discord user ID
const saveUsers = (u) => writeJson(USERS_FILE, u);
const updateUsers = (fn) => updateJson(USERS_FILE, {}, fn);
const loadSessions = () => readJson(SESSIONS_FILE, {});
const saveSessions = (s) => writeJson(SESSIONS_FILE, s);
const loadAttempts = () => readJson(ATTEMPTS_FILE, []);
const saveAttempts = (a) => writeJson(ATTEMPTS_FILE, a);
const loadVisitors = () => readJson(VISITORS_FILE, {});
const saveVisitors = (v) => writeJson(VISITORS_FILE, v);
const loadShopConfig = () => readJson(CONFIG_FILE, {});
const saveShopConfig = (c) => writeJson(CONFIG_FILE, c);
const uniqueIds = (...ids) => [...new Set(ids.flat().filter(Boolean))];

function isValidUpiVpa(vpa) {
  return /^[a-zA-Z0-9._-]{2,256}@[a-zA-Z0-9]{2,64}$/.test(String(vpa || '').trim());
}

function getConfiguredUpiId() {
  const cfg = loadShopConfig();
  return String(cfg.upiId || process.env.UPI_ID || '').trim();
}

function getAllowedGuildId() {
  return String(process.env.DISCORD_GUILD_ID || '').trim();
}

function getTargetGuildId() {
  return String(
    process.env.DISCORD_COMMUNITY_GUILD_ID ||
    process.env.DISCORD_SECOND_GUILD_ID ||
    process.env.DISCORD_LOUNGE_GUILD_ID ||
    process.env.DISCORD_GUILD_ID ||
    ''
  ).trim();
}

async function syncShopUpiToYoupi(upiId) {
  const cleanUpi = String(upiId || '').trim();
  if (!YOUPI_API_URL || !YOUPI_ADMIN_TOKEN || !cleanUpi) {
    return { ok: false, skipped: true, reason: 'YouPI-PG gateway admin API or UPI ID is not configured' };
  }
  try {
    const res = await fetch(`${YOUPI_API_URL}/api/v1/admin/upi-settings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${YOUPI_ADMIN_TOKEN}`,
      },
      body: JSON.stringify({
        merchantId: YOUPI_MERCHANT_ID,
        upiId: cleanUpi,
        payeeName: 'Chai Lounge',
        isMerchantEnabled: true,
      }),
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, receivingAccount: data.receivingAccount || null };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// ---------- sessions (random bearer tokens) ----------
function bearerToken(req) {
  const header = String(req.headers.authorization || '').trim();
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
function createSession(data) {
  const token = crypto.randomBytes(32).toString('hex');
  const sessions = loadSessions();
  const now = Date.now();
  for (const t of Object.keys(sessions)) if (sessions[t].expiresAt < now) delete sessions[t];
  sessions[token] = { ...data, expiresAt: now + SESSION_TTL_MS };
  saveSessions(sessions);
  return token;
}
function getSession(req) {
  const token = bearerToken(req);
  if (!token) return null;
  const sessions = loadSessions();
  const s = hasOwn(sessions, token) ? sessions[token] : null;
  if (!s || s.expiresAt < Date.now()) return null;
  return s;
}
function destroySession(req) {
  const token = bearerToken(req);
  if (!token) return;
  const sessions = loadSessions();
  if (hasOwn(sessions, token)) {
    delete sessions[token];
    saveSessions(sessions);
  }
}
function currentUser(req) {
  const s = getSession(req);
  if (!s || s.role !== 'user') return null;
  const users = loadUsers();
  return hasOwn(users, s.discordUserId) ? users[s.discordUserId] : null;
}

// buyer must be logged in with Discord
function requireUser(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'login_required' });
  req.user = user;
  next();
}

// ---------- Discord bot ----------
// Server Members Intent + Presence Intent must be ON in the Developer Portal.
const discord = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences,
    GatewayIntentBits.GuildVoiceStates,
  ],
});
const dbLogger = createDiscordDbLogger({ discord });
const RETURNING_VISIT_COOLDOWN_MS = 30 * 60 * 1000;

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}
async function syncMerchantPhoneToYoupi(phone) {
  const cleanPhone = String(phone || '').trim();
  if (!YOUPI_API_URL || !YOUPI_ADMIN_TOKEN || !cleanPhone) {
    return { ok: false, skipped: true };
  }
  try {
    const res = await fetch(`${YOUPI_API_URL}/api/v1/admin/merchant-settings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${YOUPI_ADMIN_TOKEN}`,
      },
      body: JSON.stringify({
        merchantId: YOUPI_MERCHANT_ID,
        contactPhone: cleanPhone,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      return { ok: false, error: d.error || `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function buildSetupCommandJson() {
  return new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Configure Chai Lounge shop settings')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName('upi')
        .setDescription('Set the receiving UPI ID used for Chai Lounge Shop payments')
    )
    .addSubcommand((sub) =>
      sub
        .setName('number')
        .setDescription('Set the merchant phone number used for SMS / Phone Observer checking')
        .addStringOption((opt) =>
          opt
            .setName('phone')
            .setDescription('Merchant 10-digit mobile or +91 number')
            .setRequired(true)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('observer')
        .setDescription('Select the active YouPI-PG payment observer mode')
        .addStringOption((opt) =>
          opt
            .setName('mode')
            .setDescription('Observer channel to use')
            .setRequired(true)
            .addChoices(
              { name: 'Google Messages (Web QR)', value: 'google_messages' },
              { name: 'Android SMS Gateway APK', value: 'android_apk' },
              { name: 'Gmail OAuth Observer', value: 'gmail' }
            )
        )
    )
    .toJSON();
}

// Rule #1: Register /setup exclusively for DISCORD_GUILD_ID from .env and purge all other guilds + global commands.
async function syncExclusiveGuildCommands() {
  const allowedGuildId = getAllowedGuildId();
  try {
    if (discord.application) {
      await discord.application.commands.set([]);
    }
  } catch (err) {
    console.warn('Could not clear global application commands:', err.message);
  }

  for (const [guildId, cachedGuild] of discord.guilds.cache) {
    if (guildId !== allowedGuildId) {
      try {
        await cachedGuild.commands.set([]);
      } catch (err) {
        console.warn(`Could not clear commands on non-authorized guild ${guildId}:`, err.message);
      }
    }
  }

  if (!allowedGuildId) {
    console.warn('DISCORD_GUILD_ID is not set in .env — /setup upi slash command disabled on all servers.');
    return;
  }

  try {
    const guild = await discord.guilds.fetch(allowedGuildId);
    await guild.commands.set([buildSetupCommandJson()]);
    console.log(`Registered /setup upi exclusively on guild ${guild.id} (${guild.name}).`);
  } catch (err) {
    console.error(`Failed to register exclusive slash commands on guild ${allowedGuildId}:`, err.message);
  }
}

let perkSweepTimer = null;

discord.on('error', (err) => {
  console.error('Discord client error:', err?.message || err);
});

discord.on('shardError', (err) => {
  console.error('Discord shard error:', err?.message || err);
});

discord.once('clientReady', () => {
  console.log(`Discord bot logged in as ${discord.user.tag}`);
  checkOrdersChannel();
  syncExclusiveGuildCommands().catch((err) => console.warn('Slash command sync failed:', err.message));
  ensureGuildCache().catch((err) => console.warn('Initial member cache warm failed:', err.message));
  setTimeout(() => {
    sweepExpiredAndUnauthorizedPerks().catch((err) => console.warn('Initial perk sweep failed:', err.message));
  }, 5000);
  if (perkSweepTimer) clearInterval(perkSweepTimer);
  perkSweepTimer = setInterval(() => {
    sweepExpiredAndUnauthorizedPerks().catch((err) => console.warn('Scheduled perk sweep failed:', err.message));
  }, 5 * 60 * 1000);
});

discord.on('guildMemberUpdate', async (oldMember, newMember) => {
  try {
    const targetGuildId = getTargetGuildId();
    if (!targetGuildId || newMember.guild.id !== targetGuildId) return;
    const protectedRoleIds = getProtectedRoleIds();
    if (protectedRoleIds.size === 0) return;

    for (const roleId of protectedRoleIds) {
      if (newMember.roles.cache.has(roleId) && !oldMember.roles.cache.has(roleId)) {
        await enforceProtectedRoleForMember(
          newMember,
          roleId,
          'Protected purchase-only perk: manual role assignment is not allowed'
        );
      }
    }
  } catch (err) {
    console.error('guildMemberUpdate role guard error:', err.message);
  }
});

discord.on('guildCreate', async (guild) => {
  try {
    const allowedGuildId = getAllowedGuildId();
    if (guild.id !== allowedGuildId) {
      try { await guild.commands.set([]); } catch {}
      return;
    }
    await syncExclusiveGuildCommands();
  } catch (err) {
    console.warn('guildCreate command sync error:', err?.message || err);
  }
});

discord.on('interactionCreate', async (interaction) => {
  try {
    const allowedGuildId = getAllowedGuildId();
    const isAuthorizedGuild = Boolean(allowedGuildId && interaction.guildId === allowedGuildId);

    if (interaction.isChatInputCommand() && interaction.commandName === 'setup') {
      if (!isAuthorizedGuild) {
        await interaction.reply({
          content: '⛔ `/setup` is restricted exclusively to the authorized Discord server configured in `.env`.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        await interaction.reply({
          content: '⛔ Only a server Administrator can run `/setup upi`.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (interaction.options.getSubcommand() === 'upi') {
        const modal = new ModalBuilder()
          .setCustomId('setup_upi_modal')
          .setTitle('Chai Lounge — Setup UPI ID');

        const currentUpi = getConfiguredUpiId();
        const upiInput = new TextInputBuilder()
          .setCustomId('upi_id_input')
          .setLabel('Receiving UPI ID (VPA)')
          .setPlaceholder('yourname@okicici or shop@upi')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMinLength(5)
          .setMaxLength(100);
        if (currentUpi) upiInput.setValue(currentUpi);

        modal.addComponents(new ActionRowBuilder().addComponents(upiInput));
        await interaction.showModal(modal);
      } else if (interaction.options.getSubcommand() === 'number') {
        const rawPhone = String(interaction.options.getString('phone') || '').trim();
        const digits = rawPhone.replace(/\D/g, '');
        if (digits.length < 10 || digits.length > 13) {
          await interaction.reply({
            content: `❌ \`${rawPhone}\` is not a valid phone number. Enter a 10-digit mobile number (or with country code like \`+91...\`).`,
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
        const normalized = digits.length === 10 ? `+91${digits}` : `+${digits}`;
        const cfg = loadShopConfig();
        saveShopConfig({
          ...cfg,
          merchantPhone: normalized,
          phoneUpdatedBy: interaction.user.id,
          phoneUpdatedAt: new Date().toISOString(),
        });
        const phoneSync = await syncMerchantPhoneToYoupi(normalized);
        await interaction.reply({
          content: `✅ Merchant Phone Observer number saved as \`${normalized}\`${phoneSync.ok ? ' and synced to YouPI-PG' : ''}. Pair this device in YouPI-PG Merchant Admin (\`http://localhost:6001\`) to auto-confirm incoming bank SMS alerts.`,
          flags: MessageFlags.Ephemeral,
        });
      } else if (interaction.options.getSubcommand() === 'observer') {
        const mode = String(interaction.options.getString('mode') || '').trim();
        const cfg = loadShopConfig();
        saveShopConfig({
          ...cfg,
          activeObserver: mode,
          observerUpdatedBy: interaction.user.id,
          observerUpdatedAt: new Date().toISOString(),
        });

        const apkBase = YOUPI_API_URL || 'http://localhost:6100';
        const guides = {
          google_messages: 'Open `http://localhost:6001` → **SMS / Google Messages Observer** → scan the QR with Google Messages on your phone.',
          android_apk: `Install the APK (\`${apkBase}/youpi-sms-gateway.apk\`) on your phone and scan the pairing QR in \`http://localhost:6001\`.`,
          gmail: 'Configure `GMAIL_CLIENT_ID` & `GMAIL_CLIENT_SECRET` in `YouPI-PG/.env` and connect Gmail in `http://localhost:6001`.',
        };
        await interaction.reply({
          content: `✅ Active payment observer set to **\`${mode}\`**.\n${guides[mode] || ''}`,
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    if (interaction.isButton() && (interaction.customId.startsWith('pay_confirm:') || interaction.customId.startsWith('pay_revoke:'))) {
      if (!isAuthorizedGuild || !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        await interaction.reply({
          content: '⛔ Only a server Administrator in the authorized guild can moderate payments.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const [action, orderId] = interaction.customId.split(':');
      const orders = loadOrders();
      const order = hasOwn(orders, orderId) ? orders[orderId] : null;
      if (!order) {
        await interaction.reply({ content: `❌ Order \`${orderId}\` not found.`, flags: MessageFlags.Ephemeral });
        return;
      }

      if (action === 'pay_confirm') {
        await interaction.deferUpdate();
        if (order.status === 'fulfilled' && !order.roleGrantError) {
          const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`pay_confirm:${orderId}`).setLabel('Confirmed').setStyle(ButtonStyle.Success).setDisabled(true),
            new ButtonBuilder().setCustomId(`pay_revoke:${orderId}`).setLabel('Revoke').setStyle(ButtonStyle.Danger)
          );
          await interaction.editReply({
            components: [row],
            allowedMentions: { users: uniqueIds(order.discordUserId, interaction.user.id) },
          });
          return;
        }
        const { roleGrantError, note } = await fulfillOrderPerks(order, {
          confirmedBy: interaction.user.id,
        });

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`pay_confirm:${orderId}`)
            .setLabel(roleGrantError ? 'Retry Confirm' : 'Confirmed')
            .setStyle(ButtonStyle.Success)
            .setDisabled(!roleGrantError),
          new ButtonBuilder().setCustomId(`pay_revoke:${orderId}`).setLabel('Revoke').setStyle(ButtonStyle.Danger)
        );
        const baseContent = String(interaction.message.content || '').replace(/\n(?:✅ Verified|🚫 Revoked) by <@\d+>.*$/m, '');
        await interaction.editReply({
          content: `${baseContent}\n✅ Verified by <@${interaction.user.id}> — ${note}`,
          components: [row],
          allowedMentions: { users: uniqueIds(order.discordUserId, interaction.user.id) },
        });
        return;
      }

      if (action === 'pay_revoke') {
        await interaction.deferUpdate();
        const item = hasOwn(SHOP_ITEMS, order.itemId) ? SHOP_ITEMS[order.itemId] : null;
        let revokeNote = '';
        if (item && item.type === 'role') {
          const roleId = getItemRoleId(item);
          try {
            await revokeRole(order.discordUserId, roleId);
            revokeNote = 'Role & perks removed.';
          } catch (err) {
            revokeNote = err?.code === 10007
              ? 'Member not in server; order marked revoked.'
              : `Role removal error: \`${err.message}\``;
          }
        } else {
          revokeNote = 'Order marked revoked.';
        }

        await updateOrders((latestOrders) => {
          const latestOrder = hasOwn(latestOrders, orderId) ? latestOrders[orderId] : order;
          latestOrders[orderId] = {
            ...latestOrder,
            status: 'revoked',
            revokedBy: interaction.user.id,
            revokedAt: new Date().toISOString(),
          };
        });

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`pay_confirm:${orderId}`).setLabel('Confirm').setStyle(ButtonStyle.Success).setDisabled(true),
          new ButtonBuilder().setCustomId(`pay_revoke:${orderId}`).setLabel('Revoked').setStyle(ButtonStyle.Danger).setDisabled(true)
        );
        const baseContent = String(interaction.message.content || '').replace(/\n(?:✅ Verified|🚫 Revoked) by <@\d+>.*$/m, '');
        await interaction.editReply({
          content: `${baseContent}\n🚫 Revoked by <@${interaction.user.id}> — ${revokeNote}`,
          components: [row],
          allowedMentions: { users: uniqueIds(order.discordUserId, interaction.user.id) },
        });
        return;
      }
    }

    if (interaction.isModalSubmit() && interaction.customId === 'setup_upi_modal') {
      if (!isAuthorizedGuild || !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        await interaction.reply({
          content: '⛔ Unauthorized server or missing Administrator permission.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const rawUpi = interaction.fields.getTextInputValue('upi_id_input').trim();
      if (!isValidUpiVpa(rawUpi)) {
        await interaction.reply({
          content: `❌ \`${rawUpi}\` is not a valid UPI ID format. Expected format: \`username@bank\`.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const cfg = loadShopConfig();
      saveShopConfig({
        ...cfg,
        upiId: rawUpi,
        updatedBy: interaction.user.id,
        updatedByTag: interaction.user.tag,
        updatedAt: new Date().toISOString(),
      });

      const syncRes = await syncShopUpiToYoupi(rawUpi);
      if (syncRes.ok) {
        await interaction.editReply({
          content: `✅ Website & YouPI-PG UPI ID updated to \`${rawUpi}\`. All future Shop payments will route to this VPA.`,
        });
      } else {
        await interaction.editReply({
          content: `✅ Saved UPI ID \`${rawUpi}\` in Chai Lounge config. Note: YouPI-PG live sync is pending (${syncRes.error || syncRes.reason || 'gateway offline'}) and will sync on next checkout/start.`,
        });
      }
    }
  } catch (err) {
    if (err?.code === 40060) {
      console.warn('Discord interaction already acknowledged (40060) — ensure only one bot instance is running with this DISCORD_BOT_TOKEN.');
      return;
    }
    if (err?.code === 10062) {
      console.warn('Discord interaction expired before reply (10062).');
      return;
    }
    console.error('Discord interaction error:', err);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({
        content: 'Something went wrong while updating settings.',
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }
  }
});

// Warns in the logs if the bot can't post proofs in the orders channel.
async function checkOrdersChannel() {
  const channelId = process.env.ORDERS_CHANNEL_ID;
  if (!channelId) return console.warn('WARNING: ORDERS_CHANNEL_ID is not set — payment proofs will not reach Discord.');
  try {
    const channel = await discord.channels.fetch(channelId);
    const guild = channel.guild;
    const me = await guild.members.fetchMe();
    const perms = channel.permissionsFor(me);
    const needed = { ViewChannel: 'View Channel', SendMessages: 'Send Messages', AttachFiles: 'Attach Files' };
    const missing = Object.keys(needed).filter((k) => !perms?.has(PermissionFlagsBits[k]));
    if (missing.length) {
      console.warn(`WARNING: the bot is missing ${missing.map((k) => needed[k]).join(', ')} in the orders channel. Fix this in the channel's permissions.`);
    } else {
      console.log('Orders channel check OK — the bot can post payment proofs.');
    }
  } catch (err) {
    console.error(`WARNING: the bot cannot access ORDERS_CHANNEL_ID (${channelId}): ${err.message}. Check the ID and that the bot is in the server.`);
  }
}
async function getTargetGuild() {
  const id = getTargetGuildId();
  if (!id || !discord.isReady()) return null;
  return discord.guilds.cache.get(id) || discord.guilds.fetch(id);
}

// True only if this Discord user ID is a member of your server.
async function isGuildMember(discordUserId) {
  try {
    const guild = await getTargetGuild();
    if (!guild) return false;
    if (guild.members.cache.has(discordUserId)) return true;
    await guild.members.fetch(discordUserId);
    return true;
  } catch {
    return false;
  }
}

async function grantRole(discordUserId, roleId) {
  if (!roleId) throw new Error('Discord role ID is not configured in .env');
  if (!discord.isReady()) throw new Error('Discord bot is not connected');
  const guild = await getTargetGuild();
  if (!guild) throw new Error('Target Discord guild is not configured');
  const member = await guild.members.fetch(discordUserId);
  await member.roles.add(roleId);
}

async function revokeRole(discordUserId, roleId) {
  if (!roleId) throw new Error('Discord role ID is not configured in .env');
  if (!discord.isReady()) throw new Error('Discord bot is not connected');
  const guild = await getTargetGuild();
  if (!guild) throw new Error('Target Discord guild is not configured');
  const member = await guild.members.fetch(discordUserId);
  await member.roles.remove(roleId);
}

function getPaymentAlertsChannelId() {
  return String(process.env.PAYMENT_ALERTS_CHANNEL_ID || '').trim();
}

function getPaymentTestingChannelId() {
  return String(process.env.PAYMENT_TESTING_CHANNEL_ID || process.env.ORDERS_CHANNEL_ID || '').trim();
}

function getRoleAssignChannelId() {
  return String(process.env.ROLE_ASSIGN_CHANNEL_ID || process.env.ORDERS_CHANNEL_ID || '').trim();
}

async function sendChannelNotice(channelId, text, { allowedUserIds = [], files } = {}) {
  if (!channelId) {
    console.log('Channel ID not set — message skipped:', text);
    return false;
  }
  if (!discord.isReady()) return false;
  const channel = await discord.channels.fetch(channelId);
  await channel.send({
    content: text,
    allowedMentions: { users: uniqueIds(allowedUserIds) },
    ...(files ? { files } : {}),
  });
  return true;
}

const pendingRoleGrants = new Set();

function getProtectedRoleIds() {
  const ids = new Set();
  for (const item of Object.values(SHOP_ITEMS)) {
    if (!item.protected || !item.roleEnv) continue;
    const roleId = getItemRoleId(item);
    if (roleId) ids.add(roleId);
  }
  return ids;
}

function getLatestActiveExpiryMs(discordUserId, roleId, orders = loadOrders(), nowMs = Date.now()) {
  let latestMs = 0;
  for (const order of Object.values(orders)) {
    if (!order || order.discordUserId !== discordUserId) continue;
    if (order.status !== 'fulfilled' || order.revokedAt || order.expired) continue;
    const item = hasOwn(SHOP_ITEMS, order.itemId) ? SHOP_ITEMS[order.itemId] : null;
    if (!item || item.type !== 'role') continue;
    const itemRoleId = getItemRoleId(item);
    if (itemRoleId !== roleId) continue;
    if (item.durationDays) {
      const expMs = order.expiresAt ? new Date(order.expiresAt).getTime() : 0;
      if (Number.isFinite(expMs) && expMs > nowMs && expMs > latestMs) {
        latestMs = expMs;
      }
    }
  }
  return latestMs;
}

function hasActivePurchasedRole(discordUserId, roleId, orders = loadOrders(), nowMs = Date.now()) {
  for (const order of Object.values(orders)) {
    if (!order || order.discordUserId !== discordUserId) continue;
    if (order.status !== 'fulfilled' || order.revokedAt || order.expired) continue;
    const item = hasOwn(SHOP_ITEMS, order.itemId) ? SHOP_ITEMS[order.itemId] : null;
    if (!item || item.type !== 'role') continue;
    const itemRoleId = getItemRoleId(item);
    if (itemRoleId !== roleId) continue;
    if (!item.durationDays) return true;
    const expMs = order.expiresAt ? new Date(order.expiresAt).getTime() : 0;
    if (Number.isFinite(expMs) && expMs > nowMs) return true;
  }
  return false;
}

async function enforceProtectedRoleForMember(member, roleId, reason) {
  const grantKey = `${member.id}:${roleId}`;
  if (pendingRoleGrants.has(grantKey)) return false;
  if (hasActivePurchasedRole(member.id, roleId)) return false;
  await member.roles.remove(roleId, reason);
  console.log(`[role-guard] Removed unauthorized protected role ${roleId} from ${member.user?.tag || member.id}`);
  return true;
}

async function sweepExpiredAndUnauthorizedPerks() {
  if (!discord.isReady()) return;
  const nowMs = Date.now();
  const expiredEntries = [];

  await updateOrders((orders) => {
    for (const [orderId, order] of Object.entries(orders)) {
      if (!order || order.status !== 'fulfilled' || order.revokedAt || order.expired) continue;
      const item = hasOwn(SHOP_ITEMS, order.itemId) ? SHOP_ITEMS[order.itemId] : null;
      if (!item || item.type !== 'role' || !item.durationDays || !order.expiresAt) continue;
      const expMs = new Date(order.expiresAt).getTime();
      if (!Number.isFinite(expMs) || expMs > nowMs) continue;

      orders[orderId] = {
        ...order,
        expired: true,
        expiredAt: new Date(nowMs).toISOString(),
      };
      expiredEntries.push({ order, item });
    }
  });

  if (expiredEntries.length > 0) {
    const latestOrders = loadOrders();
    for (const { order, item } of expiredEntries) {
      const roleId = getItemRoleId(item);
      if (roleId && !hasActivePurchasedRole(order.discordUserId, roleId, latestOrders, nowMs)) {
        try {
          await revokeRole(order.discordUserId, roleId);
          console.log(`[perk-expiry] Removed expired 30-day role ${roleId} (${item.name}) from ${order.discordUserId}`);
        } catch (err) {
          if (err?.code !== 10007 && err?.code !== 10011) {
            console.warn(`[perk-expiry] Failed to remove role ${roleId} from ${order.discordUserId}:`, err.message);
          }
        }
      }
    }
  }

  const protectedRoleIds = getProtectedRoleIds();
  if (protectedRoleIds.size === 0) return;
  const guild = await getTargetGuild().catch(() => null);
  if (!guild) return;

  await guild.members.fetch().catch(() => {});
  for (const member of guild.members.cache.values()) {
    for (const roleId of protectedRoleIds) {
      if (member.roles.cache.has(roleId)) {
        await enforceProtectedRoleForMember(
          member,
          roleId,
          'Protected purchase-only perk: no active purchase'
        ).catch((err) => {
          console.warn(`[role-guard] Failed removing role ${roleId} from ${member.id}:`, err.message);
        });
      }
    }
  }
}

/**
 * Announces the verified purchase in the role-assign channel first,
 * then grants the matching Discord role and saves order fulfillment state.
 */
async function fulfillOrderPerks(order, { confirmedBy = 'auto', utr, verification } = {}) {
  const preCheck = loadOrders();
  const preExisting = hasOwn(preCheck, order.orderId) ? preCheck[order.orderId] : null;
  if (preExisting && preExisting.status === 'fulfilled' && !preExisting.roleGrantError && preExisting.confirmedBy) {
    return { roleGrantError: null, note: 'Order already fulfilled.' };
  }

  const item = hasOwn(SHOP_ITEMS, order.itemId) ? SHOP_ITEMS[order.itemId] : null;
  const roleAssignChannelId = getRoleAssignChannelId();
  const mentionUser = uniqueIds(order.discordUserId);

  if (roleAssignChannelId) {
    await sendChannelNotice(
      roleAssignChannelId,
      `<@${order.discordUserId}> has Purchased **${item ? item.name : order.itemName}** Congratulations!`,
      { allowedUserIds: mentionUser }
    ).catch((err) => console.error('Role assign announcement failed:', err.message));
  }

  let roleGrantError = null;
  let note = 'Order fulfilled.';
  let expiresAt = null;
  let grantKey = null;

  if (item && item.type === 'role') {
    const roleId = getItemRoleId(item);
    if (roleId) {
      grantKey = `${order.discordUserId}:${roleId}`;
      pendingRoleGrants.add(grantKey);
    }
    try {
      await grantRole(order.discordUserId, roleId);
      if (item.durationDays) {
        const baseMs = Math.max(Date.now(), getLatestActiveExpiryMs(order.discordUserId, roleId));
        expiresAt = new Date(baseMs + item.durationDays * 24 * 60 * 60 * 1000).toISOString();
        note = `Role & perks assigned (${item.durationDays} days).`;
      } else {
        note = 'Role & perks assigned.';
      }
    } catch (err) {
      roleGrantError = err.message;
      note = `Role assignment error: \`${err.message}\``;
      console.error('Role assignment failed:', err.message);
    }
  }

  try {
    await updateOrders((latest) => {
      const existing = hasOwn(latest, order.orderId) ? latest[order.orderId] : order;
      latest[order.orderId] = {
        ...existing,
        status: 'fulfilled',
        fulfilledAt: existing?.fulfilledAt || new Date().toISOString(),
        confirmedBy,
        confirmedAt: new Date().toISOString(),
        ...(expiresAt ? { expiresAt, expired: false } : {}),
        ...(utr ? { utr } : {}),
        ...(verification ? { verification } : {}),
        ...(roleGrantError ? { roleGrantError } : { roleGrantError: null }),
      };
    });
  } finally {
    if (grantKey) pendingRoleGrants.delete(grantKey);
  }

  return { roleGrantError, note };
}

// Fire-and-forget Discord notice for login / authorisation results.
function notifyAuthorization(text) {
  notifyOrdersChannel(text).catch((err) => console.error('authorization notice failed:', err.message));
}

async function notifyOrdersChannel(text, files) {
  const channelId = getPaymentTestingChannelId();
  if (!channelId) {
    console.log('ORDERS_CHANNEL_ID not set — notification skipped:', text);
    return;
  }
  if (!discord.isReady()) return;
  const channel = await discord.channels.fetch(channelId);
  await channel.send(files ? { content: text, files } : text);
}

// ---------- app ----------
const app = express();

// Render sits in front of the app, so use the forwarded visitor IP for rate limits.
app.set('trust proxy', 1);

// Security headers. The site uses inline <script>/<style>
// blocks, so the CSP allows those explicitly (blob: is needed for proof previews).
const youpiOrigins = [...new Set(
  [
    YOUPI_API_URL,
    YOUPI_CHECKOUT_URL,
    'http://localhost:6100',
    'http://127.0.0.1:6100',
    'http://localhost:7000',
    'http://127.0.0.1:7000',
  ]
    .filter(Boolean)
    .map((u) => { try { return new URL(u).origin; } catch { return null; } })
    .filter(Boolean)
)];

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'", "'unsafe-inline'", ...youpiOrigins],
        'style-src': ["'self'", "'unsafe-inline'", 'https:'],
        'img-src': ["'self'", 'data:', 'blob:', 'https:', ...youpiOrigins],
        'frame-src': ["'self'", ...youpiOrigins],
        'connect-src': ["'self'", 'https://discord.com', 'https://api.chailounge.fun', 'http://localhost:3000', 'http://127.0.0.1:3000', ...youpiOrigins],
        'upgrade-insecure-requests': null,
      },
    },
  })
);

const allowedOrigins = new Set(
  [process.env.FRONTEND_ORIGIN, process.env.FRONTEND_URL]
    .filter(Boolean)
    .map((u) => { try { return new URL(u).origin; } catch { return u; } })
);
app.use(
  cors({
    credentials: true,
    origin(origin, cb) {
      if (!origin || origin === 'null') return cb(null, true);
      if (allowedOrigins.size === 0 || allowedOrigins.has(origin)) return cb(null, true);
      if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return cb(null, true);
      return cb(null, false);
    },
  })
);

// Signed YouPI-PG webhook listener MUST be mounted before express.json() so HMAC
// verification always runs against the exact raw request bytes.
const seenYoupiDeliveries = new Map();
const YOUPI_WEBHOOK_MAX_SKEW_MS = 5 * 60 * 1000;

app.post('/api/youpi-webhook', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
  try {
    if (!YOUPI_WEBHOOK_SECRET) {
      return res.status(503).json({ error: 'YOUPI_WEBHOOK_SECRET is not configured' });
    }

    const ts = Number(req.headers['x-gateway-timestamp'] || '');
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > YOUPI_WEBHOOK_MAX_SKEW_MS) {
      return res.status(401).json({ error: 'Webhook timestamp missing or expired' });
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const sigHeader = String(req.headers['x-gateway-signature'] || '').trim();
    const expectedSig = 'sha256=' + crypto.createHmac('sha256', YOUPI_WEBHOOK_SECRET).update(rawBody, 'utf8').digest('hex');

    const sigBuf = Buffer.from(sigHeader, 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return res.status(401).json({ error: 'Invalid webhook signature' });
    }

    const deliveryId = String(req.headers['x-gateway-delivery-id'] || '').trim();
    const now = Date.now();
    for (const [id, seenAt] of seenYoupiDeliveries) {
      if (now - seenAt > YOUPI_WEBHOOK_MAX_SKEW_MS * 2) seenYoupiDeliveries.delete(id);
    }
    if (deliveryId && seenYoupiDeliveries.has(deliveryId)) {
      return res.json({ received: true, duplicate: true });
    }
    if (deliveryId) seenYoupiDeliveries.set(deliveryId, now);

    let payload;
    try {
      payload = JSON.parse(rawBody || '{}');
    } catch {
      return res.status(400).json({ error: 'Invalid JSON webhook payload' });
    }
    const outcome = String(payload.event || payload.status || '').toUpperCase();
    const method = String(payload.method || 'UPI').toUpperCase();
    const orderId = String(payload.orderId || '').trim();

    if (outcome === 'SUCCESS' && method === 'UPI' && orderId) {
      const orders = loadOrders();
      const order = hasOwn(orders, orderId) ? orders[orderId] : null;
      if (!order) {
        return res.status(404).json({ error: 'order not found', orderId });
      }
      const paidPaise = Number(payload.amountPaise);
      if (!Number.isFinite(paidPaise) || paidPaise < Number(order.amount)) {
        return res.status(400).json({ error: 'amount mismatch' });
      }
      await markFulfilled(orderId, {
        paymentId: payload.paymentId || order.paymentId || null,
        utr: payload.utr || '',
        paymentMethod: method,
      });
      return res.json({ received: true, fulfilled: true, orderId });
    }

    if ((outcome === 'FAILED' || outcome === 'EXPIRED' || outcome === 'CANCELLED') && orderId) {
      await updateOrders((orders) => {
        if (hasOwn(orders, orderId) && orders[orderId].status !== 'fulfilled') {
          orders[orderId].status = outcome.toLowerCase();
        }
      });
    }

    return res.json({ received: true, fulfilled: false });
  } catch (err) {
    console.error('youpi-webhook handler failed:', err);
    return res.status(500).json({ error: 'webhook processing error' });
  }
});

// 8mb so a phone screenshot fits in the proof upload
app.use(express.json({ limit: '8mb' }));

// ---------- public website pages & static assets (for local / single-server hosting) ----------
app.use(express.static(PUBLIC_DIR, { index: false }));
app.use('/public', express.static(PUBLIC_DIR, { index: false }));
for (const route of ['/', '/index.html']) {
  app.get(route, (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
}
for (const asset of ['chai-lounge.html', 'shop.html', 'chai-lounge-banner.gif']) {
  app.get(`/${asset}`, (req, res) => res.sendFile(path.join(__dirname, asset)));
}

app.get('/api/config', (req, res) => {
  const cfg = loadShopConfig();
  res.json({
    payeeName: String(cfg.payeeName || process.env.PAYEE_NAME || 'Prajeesh P').trim(),
    discordOAuthReady: Boolean(String(process.env.DISCORD_CLIENT_ID || '').trim()),
    requireGuildMember: REQUIRE_GUILD_MEMBER,
    youpiEnabled: Boolean(YOUPI_API_URL),
    youpiCheckoutUrl: YOUPI_CHECKOUT_URL || null,
    prices: Object.fromEntries(
      Object.entries(SHOP_ITEMS).map(([id, item]) => [id, item.amount])
    ),
  });
});

// ---------- login with Discord (OAuth2) ----------
const oauthStates = new Map(); // state -> { expiresAt, redirectUri, returnTo }

function isLocalRequest(req) {
  const host = String(req.hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1';
}

function resolveRedirectUri(req) {
  if (isLocalRequest(req) && req.get('host')) {
    return `${req.protocol}://${req.get('host')}/api/auth/discord/callback`;
  }
  return normalizeRedirectUri(process.env.DISCORD_REDIRECT_URI);
}

// DISCORD_REDIRECT_URI must be the callback URL itself, e.g.
// https://api.chailounge.fun/api/auth/discord/callback. If the whole Discord
// authorize link is pasted instead, pull the real redirect_uri out of it.
function normalizeRedirectUri(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (/discord\.com\/oauth2\/authorize/i.test(value)) {
    try {
      const inner = new URL(value).searchParams.get('redirect_uri');
      if (inner) return inner.trim();
    } catch {}
  }
  return value;
}

function isAllowedReturnOrigin(origin, req = null) {
  if (allowedOrigins.has(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  if (req && req.get('host')) {
    try {
      const reqOrigin = new URL(`${req.protocol}://${req.get('host')}`).origin;
      if (origin === reqOrigin) return true;
    } catch {}
  }
  return false;
}

function resolveReturnUrl(req, candidate) {
  const fallback = req && req.get('host')
    ? `${req.protocol}://${req.get('host')}/`
    : (process.env.FRONTEND_URL || 'http://localhost:3000/');
  if (!candidate) return fallback;
  try {
    const parsed = new URL(String(candidate));
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && isAllowedReturnOrigin(parsed.origin, req)) {
      parsed.hash = '';
      return parsed.toString();
    }
  } catch {}
  return fallback;
}

app.get('/api/auth/discord/login', (req, res) => {
  const clientId = String(process.env.DISCORD_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.DISCORD_CLIENT_SECRET || '').trim();
  const redirectUri = resolveRedirectUri(req);
  const missing = [];
  if (!clientId) missing.push('DISCORD_CLIENT_ID');
  if (!redirectUri) missing.push('DISCORD_REDIRECT_URI');
  if (missing.length) {
    const hostHeader = req.get('host') || `localhost:${PORT}`;
    const callbackUrl = escapeHtml(`${req.protocol}://${hostHeader}/api/auth/discord/callback`);
    const missingList = escapeHtml(missing.join(', '));
    return res.status(503).type('html').send(
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>Discord OAuth Setup — Chai Lounge</title>` +
      `<style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#140b06;color:#f3e6cf;font-family:system-ui,-apple-system,sans-serif;line-height:1.55}` +
      `.card{max-width:520px;width:100%;background:#1c110a;border:1px solid rgba(223,171,63,.38);padding:28px;border-radius:6px}` +
      `.eyebrow{font:600 11px/1.2 ui-monospace,monospace;letter-spacing:.12em;text-transform:uppercase;color:#dfab3f;margin-bottom:8px}` +
      `h1{margin:0 0 12px;font-size:24px;font-weight:600}p{margin:0 0 14px;color:#cbb89d;font-size:14px}` +
      `code{background:rgba(255,255,255,.07);padding:2px 6px;border-radius:3px;color:#f3e6cf;font-size:12.5px}` +
      `.btn{display:inline-flex;align-items:center;min-height:42px;padding:0 16px;background:#dfab3f;color:#160c05;text-decoration:none;font:600 12px/1 ui-monospace,monospace;letter-spacing:.06em;text-transform:uppercase;border-radius:3px;margin-top:6px}</style>` +
      `</head><body><main class="card"><div class="eyebrow">Server OAuth2 Setup Required</div>` +
      `<h1>Discord login isn’t connected yet</h1>` +
      `<p>Missing in <code>.env</code>: <code>${missingList}</code>.</p>` +
      `<p>Add your Client ID from Discord Developer Portal, register <code>${callbackUrl}</code> under <strong>OAuth2 → Redirects</strong>, and restart the server.</p>` +
      `<a class="btn" href="/#shop">Return to Chai Lounge →</a></main></body></html>`
    );
  }

  const now = Date.now();
  for (const [k, v] of oauthStates) if (v.expiresAt < now) oauthStates.delete(k);

  const state = crypto.randomBytes(16).toString('hex');
  const returnTo = resolveReturnUrl(req, req.query.return_to || req.get('referer'));

  // Public Client / PKCE (S256) when DISCORD_CLIENT_SECRET is omitted; Confidential Client when set
  const usePkce = !clientSecret;
  const codeVerifier = usePkce ? crypto.randomBytes(32).toString('base64url') : null;
  const codeChallenge = usePkce ? crypto.createHash('sha256').update(codeVerifier).digest('base64url') : null;

  oauthStates.set(state, { expiresAt: now + 10 * 60 * 1000, redirectUri, returnTo, codeVerifier });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'identify',
    state,
  });
  if (usePkce && codeChallenge) {
    params.set('code_challenge', codeChallenge);
    params.set('code_challenge_method', 'S256');
  }
  res.redirect(`https://discord.com/oauth2/authorize?${params}`);
});

app.get('/api/auth/discord/callback', async (req, res) => {
  const { code, state, error, error_description: errorDescription } = req.query;
  const rawState = String(state || '');
  const stateEntry = oauthStates.get(rawState);
  oauthStates.delete(rawState);

  const front = stateEntry?.returnTo || resolveReturnUrl(req, null);
  const fail = (reason) => res.redirect(`${front}#auth_error=${reason}`);

  if (error) {
    const errStr = String(error);
    const reasonLabel = errStr === 'access_denied' ? 'User cancelled' : 'Authorization denied';
    const desc = String(errorDescription || errStr);
    dbLogger.logUnauthorizedAttempt({ reason: reasonLabel, errorDescription: desc });
    dbLogger.logAuthorizationEvent({ eventType: 'Authorization error', error: `${reasonLabel}: ${desc}` });
    return fail('denied');
  }
  if (!rawState || !stateEntry) {
    dbLogger.logUnauthorizedAttempt({
      reason: 'Invalid OAuth2 state',
      errorDescription: rawState ? 'Unrecognized or already-used OAuth2 state' : 'Missing OAuth2 state parameter',
    });
    dbLogger.logAuthorizationEvent({ eventType: 'Authorization error', error: 'Invalid OAuth2 state' });
    return fail('expired');
  }
  if (stateEntry.expiresAt < Date.now()) {
    dbLogger.logUnauthorizedAttempt({
      reason: 'Expired authorization',
      errorDescription: 'OAuth2 state expired before callback completed',
    });
    dbLogger.logAuthorizationEvent({ eventType: 'Authorization error', error: 'Expired authorization state' });
    return fail('expired');
  }
  if (!code) {
    dbLogger.logUnauthorizedAttempt({
      reason: 'Authorization denied',
      errorDescription: 'Missing authorization code in OAuth2 callback',
    });
    dbLogger.logAuthorizationEvent({ eventType: 'Authorization error', error: 'Missing authorization code' });
    return fail('expired');
  }

  try {
    const tokenParams = new URLSearchParams({
      client_id: String(process.env.DISCORD_CLIENT_ID || '').trim(),
      grant_type: 'authorization_code',
      code: String(code),
      redirect_uri: stateEntry.redirectUri,
    });
    const clientSecret = String(process.env.DISCORD_CLIENT_SECRET || '').trim();
    if (stateEntry.codeVerifier) {
      tokenParams.set('code_verifier', stateEntry.codeVerifier);
    } else if (clientSecret) {
      tokenParams.set('client_secret', clientSecret);
    }

    const tokenRes = await fetch(`${DISCORD_API}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenParams,
      signal: AbortSignal.timeout(10000),
    });
    if (!tokenRes.ok) {
      const errBody = await tokenRes.json().catch(() => ({}));
      const errDesc = errBody.error_description || errBody.error || `HTTP ${tokenRes.status}`;
      dbLogger.logUnauthorizedAttempt({
        reason: 'Token exchange failure',
        errorDescription: errDesc,
      });
      dbLogger.logAuthorizationEvent({ eventType: 'Authorization error', error: `Token exchange failure: ${errDesc}` });
      return fail('token');
    }
    const tokenData = await tokenRes.json();
    const accessToken = tokenData.access_token;
    const grantedScope = String(tokenData.scope || 'identify').trim();

    const meRes = await fetch(`${DISCORD_API}/users/@me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!meRes.ok) {
      dbLogger.logUnauthorizedAttempt({
        reason: 'Profile fetch failure',
        errorDescription: `Discord /users/@me returned HTTP ${meRes.status}`,
      });
      dbLogger.logAuthorizationEvent({
        eventType: 'Authorization error',
        scope: grantedScope,
        error: `Profile fetch failure (HTTP ${meRes.status})`,
      });
      return fail('profile');
    }
    const me = await meRes.json();
    const canCheckGuild = Boolean(
      REQUIRE_GUILD_MEMBER &&
      String(process.env.DISCORD_BOT_TOKEN || '').trim() &&
      getTargetGuildId() &&
      discord.isReady()
    );
    if (REQUIRE_GUILD_MEMBER && !canCheckGuild) {
      dbLogger.logAuthorizationEvent({
        eventType: 'Authorization error',
        discordUserId: me.id,
        username: me.username,
        scope: grantedScope,
        error: 'Guild membership check unavailable while Discord bot is offline',
      });
      return fail('server');
    }
    const inServer = canCheckGuild ? await isGuildMember(me.id) : null;

    if (REQUIRE_GUILD_MEMBER && inServer !== true) {
      notifyAuthorization(`❌ **Unauthorised** — <@${me.id}> (${me.username}) logged in with Discord but is **not** a member of the server.`);
      dbLogger.logUnauthorizedAttempt({
        discordUserId: me.id,
        reason: 'Authorization denied',
        errorDescription: `User ${me.username} (${me.id}) is not a member of the required Discord server`,
      });
      dbLogger.logAuthorizationEvent({
        eventType: 'Authorization error',
        discordUserId: me.id,
        username: me.username,
        scope: grantedScope,
        error: 'Not a member of the required server',
      });
      return fail('not_member');
    }

    let existingUser = null;
    let isReauthorization = false;
    const now = new Date().toISOString();
    const displayName = me.global_name || me.username;
    const avatarHash = me.avatar || null;
    const bannerHash = me.banner || null;
    let authCount = 1;
    let createdAt = now;
    const changedFields = [];

    await updateUsers((users) => {
      existingUser = hasOwn(users, me.id) ? users[me.id] : null;
      isReauthorization = Boolean(existingUser);
      authCount = (existingUser?.authCount || 0) + 1;
      createdAt = existingUser?.createdAt || now;

      if (existingUser) {
        if (existingUser.username !== me.username) changedFields.push('username');
        if (existingUser.displayName !== displayName) changedFields.push('displayName');
        if ((existingUser.avatar || null) !== avatarHash) changedFields.push('avatar');
        if ((existingUser.banner || null) !== bannerHash) changedFields.push('banner');
      }

      users[me.id] = {
        discordUserId: me.id,
        username: me.username,
        displayName,
        avatar: avatarHash,
        banner: bannerHash,
        inServer,
        grantedScope,
        authCount,
        createdAt,
        lastLoginAt: now,
      };
    });

    // Link browser visitor record if present (without assuming every visitor has Discord auth)
    const cookies = parseCookies(req);
    const rawVisitorId = cookies.chai_vid || '';
    const visitorId = /^[a-f0-9]{16,64}$/i.test(rawVisitorId) ? rawVisitorId : null;
    let visitorRecord = null;
    if (visitorId) {
      await updateJson(VISITORS_FILE, {}, (visitors) => {
        const prevVisitor = (hasOwn(visitors, visitorId) ? visitors[visitorId] : null) || {
          visitorId,
          firstVisitAt: now,
          totalVisits: 1,
        };
        visitorRecord = {
          ...prevVisitor,
          latestVisitAt: now,
          discordUserId: me.id,
          username: me.username,
        };
        visitors[visitorId] = visitorRecord;
      });
    }

    // Record actual successful backend retrievals & authorization events
    dbLogger.logAuthorizedUser({
      discordUserId: me.id,
      username: me.username,
      displayName,
      avatarHash,
      bannerHash,
      authorizedAt: now,
      isReauthorization,
      scope: grantedScope,
    });

    dbLogger.logUserProfile({
      discordUserId: me.id,
      username: me.username,
      displayName,
      avatarHash,
      bannerHash,
      updatedAt: now,
      changedFields,
    });

    dbLogger.logAuthorizationEvent({
      eventType: isReauthorization ? 'Reauthorization' : 'First authorization',
      discordUserId: me.id,
      username: me.username,
      scope: grantedScope,
      details: 'Authorization success',
      timestamp: now,
    });

    dbLogger.logProfileAccessReport({
      discordUserId: me.id,
      username: me.username,
      usernameRetrieved: Boolean(me.username),
      avatarRetrieved: Boolean(me.avatar),
      bannerRetrieved: Boolean(me.banner),
      scope: grantedScope,
      timestamp: now,
    });

    if (isReauthorization) {
      dbLogger.logReturningUser({
        discordUserId: me.id,
        username: me.username,
        visitorId,
        firstVisitAt: visitorRecord?.firstVisitAt || createdAt,
        latestVisitAt: now,
        firstAuthorizedAt: createdAt,
        latestAuthorizedAt: now,
        totalVisits: visitorRecord?.totalVisits || authCount,
        totalAuthorizations: authCount,
        triggerReason: 'Existing user reauthorized',
      });
    }

    notifyAuthorization(`✅ **Signed in** — <@${me.id}> (${displayName}) authenticated with Discord${inServer === false ? ' (public guest)' : ''}.`);

    const token = createSession({ role: 'user', discordUserId: me.id });
    res.redirect(`${front}#chai_token=${token}`);
  } catch (err) {
    console.error('discord login failed:', err);
    dbLogger.logUnauthorizedAttempt({
      reason: 'Token exchange failure',
      errorDescription: err.message || 'Unexpected OAuth2 callback error',
    });
    dbLogger.logAuthorizationEvent({
      eventType: 'Authorization error',
      error: err.message || 'Unexpected OAuth2 callback error',
    });
    fail('server');
  }
});

app.post('/api/auth/logout', (req, res) => {
  const user = currentUser(req);
  if (user) {
    dbLogger.logAuthorizationEvent({
      eventType: 'Revocation / Logout',
      discordUserId: user.discordUserId,
      username: user.username,
      details: 'User logged out and backend session token destroyed',
    });
  }
  destroySession(req);
  res.json({ ok: true });
});

app.post('/api/visit', (req, res) => {
  const cookies = parseCookies(req);
  let visitorId = cookies.chai_vid;
  const isNewCookie = !visitorId || !/^[a-f0-9]{16,64}$/i.test(visitorId);
  if (isNewCookie) {
    visitorId = crypto.randomBytes(12).toString('hex');
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const visitors = loadVisitors();
  const existing = visitors[visitorId] || null;
  const user = currentUser(req);

  const discordUserId = user?.discordUserId || existing?.discordUserId || null;
  const username = user?.username || existing?.username || null;
  const totalVisits = (existing?.totalVisits || 0) + 1;
  const firstVisitAt = existing?.firstVisitAt || nowIso;

  const lastLogMs = existing?.lastReturningLogAt ? Date.parse(existing.lastReturningLogAt) : 0;
  const isReturning = Boolean(existing);
  const shouldLogReturning = isReturning && (!lastLogMs || nowMs - lastLogMs >= RETURNING_VISIT_COOLDOWN_MS);

  visitors[visitorId] = {
    visitorId,
    firstVisitAt,
    latestVisitAt: nowIso,
    totalVisits,
    discordUserId,
    username,
    lastReturningLogAt: shouldLogReturning ? nowIso : (existing?.lastReturningLogAt || null),
  };
  saveVisitors(visitors);

  if (shouldLogReturning) {
    const userRecord = discordUserId ? loadUsers()[discordUserId] : null;
    dbLogger.logReturningUser({
      discordUserId,
      username: userRecord?.username || username,
      visitorId,
      firstVisitAt,
      latestVisitAt: nowIso,
      firstAuthorizedAt: userRecord?.createdAt || null,
      latestAuthorizedAt: userRecord?.lastLoginAt || null,
      totalVisits,
      totalAuthorizations: userRecord?.authCount || 0,
      triggerReason: 'Returning website visitor',
    });
  }

  if (isNewCookie) {
    res.setHeader(
      'Set-Cookie',
      `chai_vid=${visitorId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`
    );
  }
  res.json({ ok: true, returning: isReturning });
});

app.get('/api/auth/me', (req, res) => {
  const user = currentUser(req);
  if (!user) return res.json({ user: null });
  res.json({ user: { displayName: user.displayName, discordUserId: user.discordUserId, avatar: user.avatar } });
});

// ---------- checkout ----------
// Logged-out visitors who click Buy get 401 and the attempt is logged.
function resolveCheckoutActor(req, res) {
  const rawItemId = req.body?.itemId;
  const itemId = typeof rawItemId === 'string' ? rawItemId : '';
  const item = hasOwn(SHOP_ITEMS, itemId) ? SHOP_ITEMS[itemId] : null;
  const user = currentUser(req);

  if (!user) {
    const attempts = loadAttempts();
    attempts.push({
      createdAt: new Date().toISOString(),
      itemId: item ? itemId : String(rawItemId || ''),
      itemName: item ? item.name : null,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
    });
    saveAttempts(attempts.slice(-2000));
    notifyAuthorization(`⚠️ **Unauthorised buy attempt** — a visitor who is not logged in clicked Buy on **${item ? item.name : String(rawItemId || 'unknown item')}**.`);
    res.status(401).json({ error: 'login_required' });
    return null;
  }

  if (!item) {
    res.status(400).json({ error: 'unknown item' });
    return null;
  }

  return { user, item, itemId };
}

app.post('/api/create-order', async (req, res) => {
  const resolved = resolveCheckoutActor(req, res);
  if (!resolved) return;
  const { user, item, itemId } = resolved;

  const orderId = 'order_' + crypto.randomBytes(8).toString('hex');
  await updateOrders((orders) => {
    orders[orderId] = {
      orderId,
      type: 'manual',
      itemId,
      itemName: item.name,
      username: user.displayName,
      discordUserId: user.discordUserId,
      amount: item.amount,
      status: 'awaiting_payment',
      createdAt: new Date().toISOString(),
    };
  });

  res.json({ orderId, itemName: item.name, amount: item.amount, currency: 'INR' });
});

app.post('/api/youpi/create-session', async (req, res) => {
  if (!YOUPI_API_URL) {
    return res.status(503).json({ error: 'YouPI-PG gateway is not configured on the server.' });
  }

  const resolved = resolveCheckoutActor(req, res);
  if (!resolved) return;
  const { user, item, itemId } = resolved;

  const orderId = 'order_' + crypto.randomBytes(8).toString('hex');
  await updateOrders((orders) => {
    orders[orderId] = {
      orderId,
      type: 'youpi',
      itemId,
      itemName: item.name,
      username: user.displayName,
      discordUserId: user.discordUserId,
      amount: item.amount,
      status: 'awaiting_payment',
      createdAt: new Date().toISOString(),
    };
  });

  try {
    const activeUpi = getConfiguredUpiId();
    if (activeUpi) {
      await syncShopUpiToYoupi(activeUpi);
    }

    const returnBase = String(process.env.FRONTEND_URL || 'http://localhost:3000/').trim().replace(/#.*$/, '');
    const amountRupees = Number((item.amount / 100).toFixed(2));
    const gatewayRes = await fetch(`${YOUPI_API_URL}/api/v1/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Merchant-Id': YOUPI_MERCHANT_ID,
        ...(YOUPI_WEBHOOK_SECRET ? { 'X-Merchant-Key': YOUPI_WEBHOOK_SECRET } : {}),
      },
      body: JSON.stringify({
        orderId,
        amount: amountRupees,
        currency: 'INR',
        description: `Chai Lounge — ${item.name}`,
        returnUrl: `${returnBase}#shop`,
        autoActivate: true,
        anonymousCheckout: true,
        metadata: {
          discordUserId: user.discordUserId,
          itemId,
          itemName: item.name,
          anonymousCheckout: true,
        },
      }),
      signal: AbortSignal.timeout(8000),
    });

    const data = await gatewayRes.json().catch(() => ({}));
    if (!gatewayRes.ok || !data.paymentId) {
      return res.status(502).json({ error: data.error || data.message || 'YouPI-PG session creation failed' });
    }

    await updateOrders((latestOrders) => {
      if (hasOwn(latestOrders, orderId)) {
        latestOrders[orderId].paymentId = data.paymentId;
      }
    });

    res.json({
      orderId,
      itemName: item.name,
      amount: item.amount,
      amountRupees,
      currency: 'INR',
      paymentId: data.paymentId,
      checkoutUrl: data.checkoutUrl || (YOUPI_CHECKOUT_URL ? `${YOUPI_CHECKOUT_URL}/checkout/${data.paymentId}` : ''),
    });
  } catch (err) {
    console.error('youpi create-session failed:', err);
    res.status(502).json({ error: `Could not reach YouPI-PG (${err.message})` });
  }
});

const ALLOWED_PROOF_MIMES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const proofInFlight = new Set();

// Buyer uploads the payment screenshot for an order they created.
app.post('/api/payment-proof', requireUser, async (req, res) => {
  let lockedOrderId = null;
  try {
    const { orderId, mimeType, data } = req.body || {};
    if (typeof orderId !== 'string' || !/^order_[a-f0-9]+$/i.test(orderId)) {
      return res.status(404).json({ error: 'order not found' });
    }
    const orders = loadOrders();
    const order = hasOwn(orders, orderId) ? orders[orderId] : null;

    if (!order || order.discordUserId !== req.user.discordUserId) {
      return res.status(404).json({ error: 'order not found' });
    }
    if (order.status === 'fulfilled') {
      return res.status(409).json({ error: 'order already fulfilled' });
    }
    if (order.status === 'revoked') {
      return res.status(409).json({ error: 'order revoked' });
    }
    if (proofInFlight.has(orderId)) {
      return res.status(409).json({ error: 'payment proof is already being processed' });
    }

    const normMime = String(mimeType || '').toLowerCase().trim();
    const ext = hasOwn(ALLOWED_PROOF_MIMES, normMime) ? ALLOWED_PROOF_MIMES[normMime] : null;
    if (!ext) return res.status(400).json({ error: 'proof must be a PNG, JPEG, WebP, or GIF image' });
    if (!data || typeof data !== 'string') return res.status(400).json({ error: 'missing file data' });

    const cleanBase64 = data.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim();
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
      return res.status(400).json({ error: 'file must be between 1 byte and 5 MB' });
    }

    proofInFlight.add(orderId);
    lockedOrderId = orderId;

    const storedFile = `${orderId}.${ext}`;
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_DIR, storedFile), buffer);

    const submittedAt = new Date().toISOString();

    let verification;
    try {
      verification = await verifyPaymentProof({
        buffer,
        order,
        configuredUpiId: getConfiguredUpiId(),
        existingOrders: orders,
      });
    } catch (ocrErr) {
      console.error('Payment proof OCR error:', ocrErr);
      verification = {
        verified: false,
        statusOk: false,
        amountMatched: false,
        detectedAmounts: [],
        utr: null,
        payee: { status: 'error', matched: false, reason: 'Automatic OCR failed — manual review required.' },
        failures: ['Automatic OCR failed — manual review required.'],
        proofHash: crypto.createHash('sha256').update(buffer).digest('hex'),
      };
    }

    let conflictError = null;
    let savedOrder = null;

    await updateOrders((latestOrders) => {
      const current = hasOwn(latestOrders, orderId) ? latestOrders[orderId] : null;
      if (!current) {
        conflictError = { status: 404, error: 'order not found' };
        return;
      }
      if (current.status === 'fulfilled') {
        conflictError = { status: 409, error: 'order already fulfilled' };
        return;
      }
      if (current.status === 'revoked') {
        conflictError = { status: 409, error: 'order revoked' };
        return;
      }

      // Re-check replay against the latest persisted orders in case a concurrent proof landed while OCR ran
      const activeOthers = Object.values(latestOrders).filter(
        (o) => o && o.orderId !== orderId && o.status !== 'rejected' && o.status !== 'awaiting_payment'
      );
      if (verification.utr) {
        const dupUtr = activeOthers.find(
          (o) => o.utr && String(o.utr).toLowerCase() === String(verification.utr).toLowerCase()
        );
        if (dupUtr && !verification.duplicateUtr) {
          verification.duplicateUtr = true;
          verification.verified = false;
          verification.failures = [
            ...(verification.failures || []),
            `UTR \`${verification.utr}\` was already used on order \`${dupUtr.orderId}\`.`,
          ];
        }
      }
      if (verification.proofHash) {
        const dupImg = activeOthers.find((o) => o.proofHash && o.proofHash === verification.proofHash);
        if (dupImg && !verification.duplicateImage) {
          verification.duplicateImage = true;
          verification.verified = false;
          verification.failures = [
            ...(verification.failures || []),
            `This exact screenshot was already submitted for order \`${dupImg.orderId}\`.`,
          ];
        }
      }

      const nextVerification = {
        verified: verification.verified,
        statusOk: verification.statusOk,
        amountMatched: verification.amountMatched,
        detectedAmounts: verification.detectedAmounts,
        utr: verification.utr,
        payee: verification.payee,
        failures: verification.failures,
        checkedAt: new Date().toISOString(),
      };

      const updated = {
        ...current,
        proofFile: storedFile,
        proofSubmittedAt: submittedAt,
        proofHash: verification.proofHash,
        ...(verification.utr ? { utr: verification.utr } : {}),
        verification: nextVerification,
        status: verification.verified ? 'fulfilled' : 'proof_submitted',
      };
      latestOrders[orderId] = updated;
      savedOrder = updated;
    });

    if (conflictError) {
      return res.status(conflictError.status).json({ error: conflictError.error });
    }

    let roleGrantError = null;
    let roleGranted = false;
    if (verification.verified && savedOrder) {
      const fulfillRes = await fulfillOrderPerks(savedOrder, {
        confirmedBy: 'auto_ocr',
        utr: verification.utr,
        verification: savedOrder.verification,
      });
      roleGrantError = fulfillRes.roleGrantError;
      roleGranted = !roleGrantError;
    }

    // Post proof + verification status + Confirm/Revoke controls to Payment Logs
    let discordNotified = true;
    try {
      const paymentLogsChannelId = String(process.env.PAYMENT_ALERTS_CHANNEL_ID || process.env.ORDERS_CHANNEL_ID || '').trim();
      if (!paymentLogsChannelId || !discord.isReady()) {
        discordNotified = false;
      } else {
        const channel = await discord.channels.fetch(paymentLogsChannelId);
        const amountLabel = `₹${(savedOrder.amount / 100).toLocaleString('en-IN')}`;
        const utrLabel = verification.utr ? ` · UTR: \`${verification.utr}\`` : '';
        const confirmDisabled = verification.verified && !roleGrantError;
        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`pay_confirm:${orderId}`)
            .setLabel(confirmDisabled ? 'Confirmed' : 'Confirm')
            .setStyle(ButtonStyle.Success)
            .setDisabled(confirmDisabled),
          new ButtonBuilder().setCustomId(`pay_revoke:${orderId}`).setLabel('Revoke').setStyle(ButtonStyle.Danger)
        );
        const messageContent = verification.verified
          ? `✅ **Payment Auto-Verified & Perks Granted**\nBuyer: <@${savedOrder.discordUserId}> (${savedOrder.username}) · Tier: **${savedOrder.itemName}** (${amountLabel})\nOrder: \`${orderId}\`${utrLabel}\nChecks: Amount ✅ · Status ✅ · Unique UTR ✅ · Receiver UPI ✅${roleGrantError ? `\n⚠️ Role grant error: \`${roleGrantError}\`` : ''}`
          : `🧾 **Payment Proof Submitted — Manual Review Needed**\nBuyer: <@${savedOrder.discordUserId}> (${savedOrder.username}) · Tier: **${savedOrder.itemName}** (${amountLabel})\nOrder: \`${orderId}\`${utrLabel}\nAuto-Check: ${verification.failures.join(' ')}`;

        await channel.send({
          content: messageContent,
          files: [new AttachmentBuilder(buffer, { name: storedFile })],
          components: [row],
          allowedMentions: { users: uniqueIds(savedOrder.discordUserId) },
        });
      }
    } catch (err) {
      discordNotified = false;
      console.error('Proof saved, but posting to Payment Logs failed:', err.message);
    }

    const finalOrders = loadOrders();
    const latestOrder = (hasOwn(finalOrders, orderId) ? finalOrders[orderId] : null) || savedOrder;
    res.json({
      ok: true,
      status: latestOrder.status,
      verified: verification.verified,
      roleGranted,
      roleGrantError,
      utr: verification.utr || null,
      payee: verification.payee,
      verificationFailures: verification.failures,
      discordNotified,
    });
  } catch (err) {
    console.error('payment-proof failed:', err);
    res.status(500).json({ error: 'could not send proof' });
  } finally {
    if (lockedOrderId) proofInFlight.delete(lockedOrderId);
  }
});

app.get('/api/order-status/:orderId', (req, res) => {
  const orders = loadOrders();
  const order = hasOwn(orders, req.params.orderId) ? orders[req.params.orderId] : null;
  if (!order) return res.status(404).json({ error: 'not found' });
  res.json({
    status: order.status,
    itemName: order.itemName,
    utr: order.utr || null,
    roleGrantError: order.roleGrantError || null,
  });
});

const fulfillingOrders = new Set();

// Marks an order (YouPI webhook or manual admin approval) as paid, announces in
// #payment-testing, grants the Discord role, and posts in #role-assign.
async function markFulfilled(orderId, paymentDetails = {}) {
  if (fulfillingOrders.has(orderId)) return;
  fulfillingOrders.add(orderId);
  try {
    const orders = loadOrders();
    const order = hasOwn(orders, orderId) ? orders[orderId] : null;
    if (!order || order.status === 'fulfilled') return;

    const item = hasOwn(SHOP_ITEMS, order.itemId) ? SHOP_ITEMS[order.itemId] : null;
    if (!item) throw new Error(`Unknown shop item on order: ${order.itemId}`);

    const mentionUser = uniqueIds(order.discordUserId);
    const payChannelId = getPaymentTestingChannelId();

    try {
      await sendChannelNotice(
        payChannelId,
        `<@${order.discordUserId}> has Successfully Paid for the Tier ${item.name}`,
        { allowedUserIds: mentionUser }
      );
    } catch (err) {
      console.error('Failed to post in #payment-testing:', err.message);
    }

    const { roleGrantError } = await fulfillOrderPerks(order, {
      confirmedBy: paymentDetails.confirmedBy || 'admin',
      utr: paymentDetails.utr,
    });

    await updateOrders((latest) => {
      if (!hasOwn(latest, orderId)) return;
      latest[orderId] = {
        ...latest[orderId],
        ...(paymentDetails.paymentId ? { paymentId: paymentDetails.paymentId } : {}),
        ...(paymentDetails.paymentMethod ? { paymentMethod: paymentDetails.paymentMethod } : {}),
      };
    });

    const alertsChannelId = getPaymentAlertsChannelId();
    if (alertsChannelId && discord.isReady()) {
      try {
        const alertChannel = await discord.channels.fetch(alertsChannelId);
        const modRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`pay_confirm:${orderId}`)
            .setLabel(roleGrantError ? 'Retry Confirm' : 'Confirmed')
            .setStyle(ButtonStyle.Success)
            .setDisabled(!roleGrantError),
          new ButtonBuilder().setCustomId(`pay_revoke:${orderId}`).setLabel('Revoke').setStyle(ButtonStyle.Danger)
        );
        const amountStr = `₹${(order.amount / 100).toLocaleString('en-IN')}`;
        const utrStr = paymentDetails.utr ? ` · UTR \`${paymentDetails.utr}\`` : '';
        await alertChannel.send({
          content: `💳 **Confirmed Payment**\nBuyer: <@${order.discordUserId}> · Tier: **${item.name}** (${amountStr})\nOrder: \`${orderId}\`${utrStr}`,
          components: [modRow],
          allowedMentions: { users: mentionUser },
        });
      } catch (err) {
        console.error('Failed to post moderation alert in #payment-logs:', err.message);
      }
    }
  } finally {
    fulfillingOrders.delete(orderId);
  }
}

// ---------- live members, grouped by their highest hoisted role ----------
// GatewayIntents (GuildMembers + GuildPresences) keep guild.members.cache and
// presences updated automatically after the initial fetch. Never call
// guild.members.fetch() on every /api/members poll or Discord rate-limits Opcode 8.
const MEMBER_SYNC_MS = 10 * 60 * 1000;
const ROLE_SYNC_MS = 60 * 1000;
const MEMBERS_RESPONSE_TTL_MS = 5000;

let lastMembersFetchAt = 0;
let lastRolesFetchAt = 0;
let memberSyncInFlight = null;
let cachedMembersPayload = null;
let cachedMembersAt = 0;

async function ensureGuildCache() {
  if (!discord.isReady() || !getTargetGuildId()) return null;
  const guild = await getTargetGuild();
  if (!guild) return null;
  const now = Date.now();

  if (now - lastRolesFetchAt > ROLE_SYNC_MS || guild.roles.cache.size === 0) {
    await guild.roles.fetch();
    lastRolesFetchAt = Date.now();
  }

  if (now - lastMembersFetchAt > MEMBER_SYNC_MS) {
    if (!memberSyncInFlight) {
      memberSyncInFlight = guild.members
        .fetch()
        .then(() => {
          lastMembersFetchAt = Date.now();
        })
        .catch((err) => {
          // If Discord rate-limits Opcode 8, back off and still serve cached members.
          lastMembersFetchAt = Date.now() - MEMBER_SYNC_MS + 60 * 1000;
          console.warn('guild.members.fetch skipped (using cache):', err.message);
        })
        .finally(() => {
          memberSyncInFlight = null;
        });
    }
    await memberSyncInFlight;
  }

  return guild;
}

const EXCLUDED_MEMBER_ROLES = new Set([
  'chai lounge',
  'we r 1',
  'we r1',
  'battle blood',
  'chai verified',
  'pretty',
  'male',
  'female',
  'music bots',
  'bots',
  'online',
  'rey',
  'flexxy s fav',
  'flexxys fav',
]);

const INCLUDED_MEMBER_ROLES = new Set([
  'familioz',
  'co owner',
  'coowner',
  'management',
  'head admin',
  'server developer',
  'head moderator',
  'server moderator',
  'senior moderator',
  'chat moderator',
  'head staff',
  'staff',
  'trainne staff',
  'trainee staff',
]);

function normalizeRoleName(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

app.get('/api/members', async (req, res) => {
  try {
    const now = Date.now();
    if (cachedMembersPayload && now - cachedMembersAt < MEMBERS_RESPONSE_TTL_MS) {
      return res.json(cachedMembersPayload);
    }

    const guild = await ensureGuildCache();
    if (!guild) return res.status(503).json({ error: 'discord bot starting up' });

    const displayRoles = [...guild.roles.cache.values()]
      .filter((r) => {
        if (r.name === '@everyone') return false;
        const norm = normalizeRoleName(r.name);
        if (EXCLUDED_MEMBER_ROLES.has(norm)) return false;
        return r.hoist || INCLUDED_MEMBER_ROLES.has(norm);
      })
      .sort((a, b) => b.position - a.position);

    const groups = displayRoles.map((r) => ({
      roleId: r.id,
      roleName: r.name,
      color: r.hexColor === '#000000' ? '#d8a63d' : r.hexColor,
      members: [],
    }));

    let onlineCount = 0;

    guild.members.cache.forEach((member) => {
      const status = member.presence?.status;
      if (!status || status === 'offline') return;

      const topRole = displayRoles.find((r) => member.roles.cache.has(r.id));
      if (!topRole) return;

      onlineCount++;
      const bucket = groups.find((g) => g.roleId === topRole.id);
      if (bucket) {
        bucket.members.push({
          username: member.displayName,
          handle: member.user?.username || null,
          globalName: member.user?.globalName || null,
          avatar: member.user.displayAvatarURL({ extension: 'png', size: 64 }),
          status,
        });
      }
    });

    const result = groups.filter((g) => g.members.length > 0);
    cachedMembersPayload = { groups: result, onlineCount };
    cachedMembersAt = Date.now();
    res.json(cachedMembersPayload);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'could not fetch members' });
  }
});

app.get('/api/voice-channels', async (req, res) => {
  try {
    const guild = await ensureGuildCache();
    if (!guild) return res.status(503).json({ error: 'discord bot starting up' });

    if (guild.channels.cache.size === 0) {
      await guild.channels.fetch();
    }

    const activeChannels = [...guild.channels.cache.values()]
      .filter((ch) => typeof ch.isVoiceBased === 'function' && ch.isVoiceBased() && ch.members && ch.members.size > 0)
      .sort((a, b) => (a.rawPosition ?? a.position ?? 0) - (b.rawPosition ?? b.position ?? 0))
      .map((ch) => ({
        id: ch.id,
        name: ch.name,
        memberCount: ch.members.size,
        userLimit: ch.userLimit || 0,
        members: [...ch.members.values()].map((m) => ({
          username: m.displayName,
          handle: m.user?.username || null,
          globalName: m.user?.globalName || null,
          avatar: m.user.displayAvatarURL({ extension: 'png', size: 64 }),
          muted: Boolean(m.voice?.mute),
          deafened: Boolean(m.voice?.deaf),
          streaming: Boolean(m.voice?.streaming),
          camera: Boolean(m.voice?.selfVideo),
        })),
      }));

    const totalInVoice = activeChannels.reduce((sum, ch) => sum + ch.memberCount, 0);
    res.json({
      channels: activeChannels,
      totalActiveVcs: activeChannels.length,
      totalInVoice,
    });
  } catch (err) {
    console.error('Voice channels fetch error:', err);
    res.status(500).json({ error: 'could not fetch voice channels' });
  }
});

function startServer({ port = PORT, skipDiscordLogin = false } = {}) {
  const configuredRedirect = normalizeRedirectUri(process.env.DISCORD_REDIRECT_URI);
  if (!configuredRedirect) {
    console.warn('WARNING: DISCORD_REDIRECT_URI is empty — Discord login will not work.');
  } else if (!/^https?:\/\/[^/]+\/api\/auth\/discord\/callback$/.test(configuredRedirect)) {
    console.warn(`WARNING: DISCORD_REDIRECT_URI should be your callback URL (…/api/auth/discord/callback). It is currently "${configuredRedirect}".`);
  }

  const botToken = String(process.env.DISCORD_BOT_TOKEN || '').trim();
  const shouldSkipDiscord = skipDiscordLogin || process.env.SKIP_DISCORD_LOGIN === 'true';
  if (!shouldSkipDiscord && botToken) {
    discord.login(botToken).catch((err) => {
      console.error('Discord login failed — role granting/member list will not work until this is fixed:', err.message);
    });
  } else if (!shouldSkipDiscord) {
    console.warn('WARNING: DISCORD_BOT_TOKEN is empty — Discord bot features are disabled.');
  }

  const httpServer = app.listen(port, () => console.log(`Shop backend running on http://localhost:${port}`));
  httpServer.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`ERROR: Port ${port} is already in use (EADDRINUSE). Stop the existing process or set PORT in .env.`);
    } else {
      console.error('HTTP server error:', err?.message || err);
    }
    if (require.main === module) process.exit(1);
  });
  return httpServer;
}

if (require.main === module) {
  process.on('unhandledRejection', (reason) => {
    console.error('Unhandled promise rejection:', reason);
  });
  process.on('uncaughtException', (err) => {
    console.error('Uncaught exception:', err);
  });
  startServer();
}

module.exports = {
  app,
  startServer,
  setStoragePaths,
  SHOP_ITEMS,
  getItemRoleId,
  normalizeRoleName,
  isValidUpiVpa,
  createSession,
  getSession,
  destroySession,
  currentUser,
  resolveCheckoutActor,
  fulfillOrderPerks,
  markFulfilled,
  hasActivePurchasedRole,
  getLatestActiveExpiryMs,
  loadOrders,
  saveOrders,
  updateOrders,
  loadUsers,
  saveUsers,
  loadSessions,
  saveSessions,
  loadVisitors,
  saveVisitors,
  loadShopConfig,
  saveShopConfig,
};
