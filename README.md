# Qelvo Core (`qelvo-core`)

Open-source Solana and CoinGecko Pro API verification engine powering the **Qelvo** ecosystem. Built with zero browser-side secret exposure, live provenance tracking, RWA issuer awareness, and production HTTP security middleware.

> Note: `qelvo-core` is an unsubmitted MIT shared library repository. Scoped modules are vendored directly into each standalone product's `server/qelvo/` folder so every product runs and deploys independently with zero monorepo lock-in.

## Ecosystem Products Powered by `qelvo-core`

- **[Oja](https://github.com/DonCarlosz/oja)** ([Live Demo](https://oja-solana-desk.onrender.com)) | Track 1 (Trading & Financial Markets): Survivorship-free Solana DEX strategy backtester, tokenized stock (RWA) spread & LP risk planner, and wallet hidden-slippage execution audit.
- **[Efua](https://github.com/DonCarlosz/efua)** ([Live Demo](https://efua-solana-observatory.onrender.com)) | Track 2 (Analytics, Data & Media): Live Solana Launchpad Survival Observatory, Sector Rotation Radar, Writer Embed Studio, and 60s Automated Broadcast Video Studio.
- **[Nchedo](https://github.com/DonCarlosz/nchedo)** ([Live Demo](https://nchedo-solana-agent.onrender.com)) | Track 3 (AI Agents): Policy-leashed Solana AI Trade Firewall, installable stdio MCP Server, and Autonomous Squads v4 DAO Treasury Guardian.
- **[Talvo](https://github.com/DonCarlosz/talvo)** ([Live Demo](https://talvo-pay.onrender.com)) | Track 4 (Consumer Apps): Multi-fiat "Pay With Any Solana Token" checkout, Solana Pay QR, Solana Actions/Blinks, and RWA-aware Pre-Pay Safety Shield.

---

## Architecture & Modules (`src/`)

- **`cgClient.js` & `cache.js` (Server-Side CoinGecko Pro Client):** Hard-blocks browser execution so `COINGECKO_API_KEY` never leaks into frontend bundles. Provides per-endpoint TTL caching aligned for live background UI polling (`10s` to `45s`), in-flight request deduplication, `15s` request timeouts, and automatic retries on `429`/`5xx`. Validates every Solana mint and wallet with Base58 regex before constructing URLs to prevent SSRF or path traversal.
- **`provenance.js` (Zero-Hallucination Provenance Envelope):** Records every live CoinGecko and Jupiter call with sequential `[CG-x]` / `[JUP-x]` IDs, endpoints, parameters, latency, cache hit status, and clickable CoinGecko API documentation URLs.
- **`rwaIndex.js` & `safetyEngine.js` (RWA-Aware Solana Token Safety Engine):** Caches 1,300+ verified Solana RWA mints from CoinGecko's RWA issuer registry (`24h` TTL) so regulated tokenized stocks (such as xStocks `NVDAx`) are never falsely flagged for issuer mint/freeze authorities. Strips DEX liquidity pool vaults before calculating true Top-10 non-LP whale concentration.
- **`quoteVerifier.js` (Multi-Fiat FX & Jupiter Execution Verifier):** Converts 8 fiat currencies (`NGN`, `USD`, `EUR`, `GBP`, `CAD`, `AUD`, `MYR`, `PHP`) to live `USDC` and `SOL`, and verifies live Jupiter Lite swap quotes against CoinGecko fair market truth with strict numeric bounds.
- **`cohortEngine.js` (Launchpad Survival & Sector Rotation Engine):** Queries 6 Solana launchpads (`Pump.fun`, `PumpSwap`, `Raydium LaunchLab`, `Meteora DBC`, `Boop.fun`, `Daos.fun`) via CoinGecko On-Chain Megafilter to compute fresh-launch debut depth, 7-day survival curves, 30-day survivors, empirical minimum liquidity floors, and 8-sector rotation metrics.
- **`walletAnalyzer.js` (Solana Treasury Auditor):** Audits Solana wallets and Squads vaults via CoinGecko Wallet Balances and PnL, safely filters unpriced spam tokens (`null value_usd`), and drafts liquidity-capped (`<= 5%` pool reserve) Squads v4 rebalance proposals.
- **`geminiClient.js` (Grounded LLM & BYOK Client):** Wraps Gemini 3.5 Flash (with `gemini-3.5-flash-lite` fallback and `32s` timeout), optional session-only BYOK providers (OpenAI, Anthropic, OpenRouter), and deterministic no-LLM fallback.
- **`handoff.js` (Cross-App Deep Links & Evidence Briefs):** Encodes and decodes URL-safe cross-app Evidence Briefs with a strict `4096`-byte ceiling, field whitelist, and `<`/`>` stripping to block prototype pollution and XSS.
- **`httpSecurity.js` (Production Express Security Middleware):** Provides sliding-window per-IP rate limiting (`X-RateLimit-Limit`, `Retry-After`, `429`), security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `frame-ancestors`), safe text sanitization, and clean JSON `400`/`404`/`413` error handlers without stack traces.
- **`scripts/audit-secrets.js` (Secret Hygiene Scanner):** Scans source files and built `dist/` bundles to verify zero leaked CoinGecko, Gemini, OpenAI, Anthropic, or OpenRouter keys before pushing.

---

## Requirements & Local Verification

- **Node.js 20+** (uses native `fetch` and `AbortSignal.timeout`)
- **CoinGecko Pro / Analyst API Key** (`COINGECKO_API_KEY`)

```bash
git clone https://github.com/DonCarlosz/qelvo-core.git
cd qelvo-core
npm run audit:secrets
```

On Windows PowerShell, if your execution policy blocks `npm`, run `npm.cmd run audit:secrets` instead.

---

## Attribution & Disclaimer

Data by [CoinGecko API](https://www.coingecko.com/en/api). On-chain data by [CoinGecko API / GeckoTerminal](https://www.geckoterminal.com).

Safety verdicts, survival metrics, risk scores, and policy decisions are computed by Qelvo applications from live CoinGecko API market data and are not official CoinGecko fields or financial advice.

## License

MIT
