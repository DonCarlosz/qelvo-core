# Qelvo Core (`qelvo-core`)

Shared open-source Solana x CoinGecko Pro API verification, RWA-aware safety, quote divergence, launchpad survival cohort, and zero-hallucination provenance core powering the **Qelvo** ecosystem:

- **[Talvo](https://github.com/DonCarlosz/talvo)** (Track 4 — Consumer Apps): Multi-fiat "Pay With Any Solana Token" checkout & Solana Blinks
- **[Nchedo](https://github.com/DonCarlosz/nchedo)** (Track 3 — AI Agents): Policy-leashed Solana Trade Firewall MCP & Squads DAO Treasury Guardian
- **[Efua](https://github.com/DonCarlosz/efua)** (Track 2 — Analytics, Data & Media): Live Solana Launchpad Survival Observatory, Writer Embeds & 60s Broadcast Studio

## Key Capabilities
- **Server-Side CoinGecko Pro Proxy & TTL Cache** (`src/cgClient.js`, `src/cache.js`): Never runs in the browser; protects 500 RPM / 500k credit quotas via TTL caching and in-flight coalescing.
- **Zero-Hallucination Provenance Envelope** (`src/provenance.js`): Tags every live API request with `[CG-x]` / `[JUP-x]` call IDs, endpoints, parameters, latency, and docs links.
- **RWA-Aware Solana Safety Engine** (`src/safetyEngine.js`, `src/rwaIndex.js`): Checks CoinGecko's RWA issuer index first so regulated tokenized stocks (xStocks, Ondo, etc.) are never falsely flagged for issuer mint/freeze authorities, and strips liquidity pool addresses before calculating real Top-10 whale concentration.
- **CoinGecko vs. Jupiter Quote Verifier** (`src/quoteVerifier.js`): Live multi-fiat FX (NGN, USD, EUR, GBP, CAD, AUD, MYR, PHP -> USDC) + real Jupiter Lite swap quote divergence checks.
- **Launchpad Survival & Sector Rotation Engine** (`src/cohortEngine.js`): Empirical Solana cohort survival across `pump-fun`, `pumpswap`, `raydium-launchlab`, `meteora-dbc`, `boop-fun`, and `daos-fun`, plus CoinGecko AI Coin Insights and Fear & Greed.
- **Solana Treasury Auditor** (`src/walletAnalyzer.js`): Handles `null` `value_usd` spam tokens cleanly and drafts liquidity-capped Squads rebalance proposals.
- **Pre-Push Secret Audit** (`npm run audit:secrets`): Verifies zero real API keys appear in tracked files.

Data by [CoinGecko API](https://www.coingecko.com/en/api).
