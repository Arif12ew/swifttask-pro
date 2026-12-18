# AI Automation Platform — Architecture, Setup & Integration Guide

## 1. System Overview
The **AI Automation Platform** is a private, supervised multi-account orchestration system consisting of:
- **Cloud Web Admin Platform** (`server.ts`, `/server/`, `/src/`): React 19 + Vite + Tailwind CSS v4 frontend served by an Express + WebSocket (`ws`) backend with SQLite persistence (`node:sqlite`, WAL mode) and production PostgreSQL schema (`/database/schema/postgresql.sql`).
- **Isolated Browser Worker Pool** (`/services/browser-workers/workerManager.ts`): Strictly partitions cookie vaults, storage, navigation history, and timeouts (`5s`) per account so slow or restricted targets never block the dashboard or other accounts.
- **External Task Intake & Delivery Scheduler** (`/services/task-engine/scheduler.ts`): Concurrent multi-account task assignment, idempotent webhook ingestion (`POST /api/webhooks/tasks` & `/batch`), and persistent SQLite-backed Next Task Delivery schedules.
- **Universal Training Engine & Permission Center** (`/services/training-engine/compiler.ts`, `/services/permissionEngine.ts`): Live screen + voice structured workflow compiler, adapter compatibility checker, versioned JSON import/export, and 3-level (`Global -> Account -> Workflow`) permission enforcement with Emergency Stop.
- **Android Companion APK Source** (`/apps/android/`): Kotlin native companion with draggable monochrome floating orb, explicit permission disclosure, Accessibility event streaming, and WebSocket sync.

## 2. Running Locally
1. Copy `.env.example` to `.env` and optionally configure `GEMINI_API_KEY`, `SESSION_ENCRYPTION_KEY`, and `ADMIN_PASSCODE`.
2. Install dependencies: `npm install`
3. Start the server on port 3000: `npm run dev`
4. Run automated integration tests: `npm test`

## 3. Embedded Browser Integration Status & Limitations
- **Why ordinary iframes fail on social platforms**: Instagram, YouTube, and TikTok send `X-Frame-Options: DENY/SAMEORIGIN` and strict `CSP: frame-ancestors` headers.
- **Compliant behavior implemented**: Our isolated worker inspects target headers safely (with SSRF blocking for loopback/private ranges). Embeddable web URLs render inside sandboxed previews; restricted third-party platforms surface the exact header limitation while preserving the account's isolated session partition (`persist:account_XX`) and allowing live execution via an attached Remote Chromium Worker or the native Android WebView/Accessibility companion.

## 4. Security Notes
- Passwords hashed with `crypto.scryptSync` + per-user random salt.
- Auth tokens held strictly in JS memory (`Authorization: Bearer`) and hashed via SHA-256 on the server.
- Account session vaults encrypted at rest with AES-256-GCM.
- External webhooks protected by HMAC-SHA256 signature verification, API key hashing, and idempotency keys.
- `GEMINI_API_KEY` stays strictly server-side; never exposed to the browser.
