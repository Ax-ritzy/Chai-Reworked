<div align="center">

![Chai Lounge Banner](./chai-lounge-banner.gif)

# Chai Lounge — Official Community & Perk Shop

**A Discord-powered community lounge, live presence board, and automated UPI perk shop.**

[![Node.js](https://img.shields.io/badge/Node.js-CommonJS-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Express](https://img.shields.io/badge/Express-4.x-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![Discord.js](https://img.shields.io/badge/discord.js-v14-5865F2?logo=discord&logoColor=white)](https://discord.js.org/)
[![Tesseract.js](https://img.shields.io/badge/OCR-Tesseract.js%20%2B%20Sharp-blue)](#how-checkout-works)

</div>

---

## Overview

**Chai Lounge** connects your web storefront (`index.html`, `chai-lounge.html`, `shop.html`) directly to your Discord server. Members can see who is currently online and hanging out in voice channels, sign in with Discord OAuth2, and purchase 30-day server perks via UPI with automated OCR payment-proof verification and automatic Discord role management.

## Key Features

- **Discord OAuth2 Login & Session Management**
  - Users sign in via Discord OAuth2 (`/api/auth/discord/login`) with 30-day persistent sessions.
  - Supports both public Discord login and server-membership gating (`DISCORD_REQUIRE_GUILD_MEMBER`, on by default; set `false` only for a public login).
- **Live Community Presence & Voice Channels**
  - `GET /api/members` fetches online Discord members, groups them by their highest **hoisted** role (*Display role members separately*), and sorts groups by your server's role hierarchy.
  - `GET /api/voice-channels` exposes active voice channel state for the lounge UI.
- **UPI Perk Shop & Automated OCR Verification**
  - Supports 30-day protected perks (**Mythic**, **Legendary Package**, **Godlike Regulars Pass**) and **VIP Voice** (with optional paise price override for testing).
  - Buyers upload a UPI payment screenshot to `POST /api/payment-proof`, where `lib/paymentProofVerifier.js` uses `sharp` and `tesseract.js` to preprocess the image, detect the `₹` glyph, and check the payment amount, status, UTR and receiver UPI ID.
  - **OCR is never proof of payment.** A matching screenshot only posts an alert for manual review. An admin must press **Confirm** in Discord (or an authoritative provider webhook must confirm the payment) before a role is granted. Screenshots showing several amounts or transaction IDs are flagged as ambiguous.
  - Also includes Youpi checkout session and webhook endpoints (`/api/youpi/create-session`, `/api/youpi-webhook`).
- **Automated 30-Day Role Lifecycle**
  - Grants the corresponding Discord role on verified payment and runs scheduled sweeps to automatically expire and revoke roles after 30 days (as well as unauthorized role assignments).
- **Discord Slash Command Configuration**
  - Includes a `/setup upi` slash command (with `number`, `phone`, `observer`, and `mode` options) scoped to your exclusive admin server (`DISCORD_GUILD_ID`).
- **Discord-as-a-Database Audit Logging**
  - `lib/discordDbLogger.js` mirrors key events—authorized users, user profiles, authorization logs, access logs, unauthorized attempts, returning users, and profile access—into dedicated private Discord channels.

---

## How Checkout Works

1. **Sign In:** The buyer logs in with Discord on the storefront.
2. **Create Order:** Clicking **Buy** calls `POST /api/create-order`, creating an order with `awaiting_payment` status.
3. **Pay & Upload Proof:** The buyer scans the UPI QR code, completes the transfer, and uploads the payment screenshot via `POST /api/payment-proof`.
4. **Verify & Confirm:** The OCR verifier checks the screenshot and posts the result to the Payment Logs channel. An admin confirms the payment there, which grants the 30-day Discord role. Revoking an order removes the role, and an already-revoked order cannot be revoked or re-fulfilled again.
5. **Track Status:** The frontend polls `GET /api/order-status/:orderId` to reflect live order updates.

---

## Project Structure

```text
Chai-Reworked-main/
├── index.html                   # Main landing page
├── chai-lounge.html             # Lounge & live community view
├── shop.html                    # Perk shop storefront
├── server.js                    # Express server, Discord bot, OAuth2 & API routes
├── start-chai-lounge.bat        # One-click Windows launcher
├── chai-lounge-banner.gif       # Project banner
├── .env.example                 # Environment variable template
├── lib/
│   ├── paymentProofVerifier.js  # Sharp + Tesseract.js OCR payment proof verifier
│   └── discordDbLogger.js       # Private Discord channel audit logger
├── public/                      # Static frontend assets (styles, js, vendor, assets)
└── tests/
    ├── verify-proof-ocr.js      # OCR payment verification tests
    └── discord-db-logger.js     # Discord DB logger tests
```

---

## Quick Start

### Option 1: One-Click Launch (Windows)

Double-click **`start-chai-lounge.bat`**. It automatically checks Node.js, installs `node_modules` if missing, copies `.env.example` to `.env` if needed, starts the server on `http://localhost:3000`, and opens your browser.

### Option 2: Manual Setup

```bash
# 1. Install dependencies
npm install

# 2. Create your environment file
cp .env.example .env
# Fill in your Discord & UPI credentials in .env

# 3. Start the server
npm start

# Or run with auto-reload during development
npm run dev
```

---

## Discord Application Setup

1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications).
2. **OAuth2:**
   - Copy **Client ID** → `DISCORD_CLIENT_ID` and **Client Secret** → `DISCORD_CLIENT_SECRET`.
   - Add your callback URL (e.g. `http://localhost:3000/api/auth/discord/callback` for local dev, or `https://<your-domain>/api/auth/discord/callback` in production) under **Redirects**, and set `DISCORD_REDIRECT_URI` to the exact same value.
3. **Bot & Intents:**
   - Create a Bot and copy its token → `DISCORD_BOT_TOKEN`.
   - Enable **Server Members Intent** and **Presence Intent** under **Privileged Gateway Intents**.
4. **Permissions & Role Hierarchy:**
   - Invite the bot to your server with the `bot` and `applications.commands` scopes and **Manage Roles** permission.
   - In **Server Settings → Roles**, drag the bot's role **above** every purchasable role (`Mythic`, `Legendary`, `Godlike`, `VIP Voice`) so Discord allows it to assign and revoke them.
   - For roles that should appear as separate group headers on the website, enable **"Display role members separately"** (hoisted role).

---

## Environment Variables

See [`.env.example`](./.env.example) for the full template. Key groups:

| Group | Variables | Purpose |
| :--- | :--- | :--- |
| **Server & CORS** | `PORT`, `FRONTEND_URL`, `FRONTEND_ORIGIN` | Server port, post-login redirect, and CORS origin |
| **Discord OAuth2** | `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI`, `DISCORD_REQUIRE_GUILD_MEMBER` | Discord sign-in flow and optional guild-member gate |
| **Discord Bot & Guilds** | `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID`, `DISCORD_COMMUNITY_GUILD_ID` | Bot auth, admin `/setup upi` server, and community server |
| **Shop & Alert Channels** | `ORDERS_CHANNEL_ID`, `PAYMENT_TESTING_CHANNEL_ID`, `ROLE_ASSIGN_CHANNEL_ID`, `PAYMENT_ALERTS_CHANNEL_ID` | Order, role-assignment, and payment notifications |
| **Discord DB Channels** | `AUTHORIZED_USERS_CHANNEL_ID`, `USER_PROFILES_CHANNEL_ID`, `AUTHORIZATION_LOGS_CHANNEL_ID`, `ACCESS_LOGS_CHANNEL_ID`, `UNAUTHORIZED_LOGS_CHANNEL_ID`, `RETURNING_USERS_LOGS_CHANNEL_ID`, `PROFILE_ACCESS_LOGS_CHANNEL_ID` | Structured audit & user record channels |
| **Perk Role IDs & UPI** | `DISCORD_ROLE_MYTHIC`, `DISCORD_ROLE_LEGENDARY`, `DISCORD_ROLE_GODLIKE`, `DISCORD_ROLE_VIP_VOICE`, `VIP_VOICE_PRICE_PAISE`, `UPI_ID` | Purchasable Discord role IDs, test price override, and UPI ID |
| **OCR (optional)** | `TESSDATA_DIR` | Local folder containing `eng.traineddata` (or `.gz`) for offline hosts. Without it, `tesseract.js` downloads the model on first use |

---

## API Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/config` | Public storefront configuration |
| `GET` | `/api/auth/discord/login` | Starts Discord OAuth2 login |
| `GET` | `/api/auth/discord/callback` | Handles OAuth2 callback & creates session |
| `GET` | `/api/auth/me` | Returns current authenticated user |
| `POST` | `/api/auth/logout` | Clears the current session |
| `POST` | `/api/visit` | Records visitor activity |
| `GET` | `/api/members` | Lists online members grouped by hoisted role |
| `GET` | `/api/voice-channels` | Lists active Discord voice channels |
| `POST` | `/api/create-order` | Creates a new perk order |
| `POST` | `/api/payment-proof` | Uploads & OCR-verifies a UPI payment screenshot |
| `GET` | `/api/order-status/:orderId` | Checks the status of an order |
| `POST` | `/api/youpi/create-session` | Creates a Youpi payment session |
| `POST` | `/api/youpi-webhook` | Handles Youpi payment webhooks |

---

## Testing

The `tests/` directory contains standalone verification scripts for the OCR engine and Discord DB logger:

```bash
npm test                 # backend + frontend suites, incl. payment and role safety tests
npm run test:ocr         # OCR verifier regression checks (needs TESSDATA_DIR or network)
node tests/discord-db-logger.js
```

---

## Deployment & Security Notes

- **Never commit `.env`** or expose `DISCORD_BOT_TOKEN` or `DISCORD_CLIENT_SECRET` in client-side files.
- **Persistence:** Local JSON files (`orders.json`, `users.json`, `sessions.json`, `visitors.json`) and `uploads/` are stored on disk. If deploying to ephemeral hosting (such as Render's free tier), attach a persistent disk so orders, active sessions, and uploaded proofs survive restarts.
- **Cold Starts:** Free-tier hosts may sleep after ~15 minutes of inactivity; the first request after idle can take 30–50 seconds.
