import fs from 'node:fs';
import path from 'node:path';
import { COINGECKO_PRO_BASE_URL, SOLANA_NETWORK, assertValidSolanaAddress } from './constants.js';
import { TtlCache } from './cache.js';

/**
 * Loads key=value pairs from a local .env file without mutating existing env vars.
 */
export function loadLocalEnv(envPath) {
  if (!envPath || !fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!process.env[k]) process.env[k] = v;
  }
}

function buildQuery(params = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Server-side CoinGecko Pro API client with TTL caching, in-flight deduplication,
 * retries, and automatic ProvenanceCollector instrumentation.
 */
export class CoinGeckoClient {
  constructor({
    apiKey = process.env.COINGECKO_API_KEY,
    baseUrl = process.env.COINGECKO_API_BASE_URL || COINGECKO_PRO_BASE_URL,
    cache = new TtlCache({ maxEntries: 1500 }),
    maxRetries = 2,
  } = {}) {
    // Hard guard against accidentally importing/running API keys in client browser bundles
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      throw new Error(
        'SECURITY VIOLATION: CoinGeckoClient must NEVER run inside a browser bundle. Route calls through your server proxy.'
      );
    }
    if (!apiKey) {
      throw new Error(
        'Missing COINGECKO_API_KEY. Set it in your server .env file (never commit .env to git).'
      );
    }
    this.apiKey = apiKey.trim();
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.cache = cache;
    this.maxRetries = maxRetries;
    this.liveRequests = 0;
  }

  async request(endpoint, params = {}, { ttlMs = 30_000, provenance = null, summary = '' } = {}) {
    const cleanPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    const qs = buildQuery(params);
    const cacheKey = `${cleanPath}${qs}`;
    const t0 = Date.now();

    const { data, cacheHit } = await this.cache.getOrFetch(cacheKey, ttlMs, async () => {
      const url = `${this.baseUrl}${cleanPath}${qs}`;
      let lastErr;
      for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
        try {
          this.liveRequests += 1;
          const res = await fetch(url, {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              'x-cg-pro-api-key': this.apiKey,
            },
            signal: AbortSignal.timeout(15_000),
          });

          if (res.ok) {
            return await res.json();
          }

          const bodyText = await res.text();
          const retryable = res.status === 429 || res.status >= 500;
          lastErr = new Error(`CoinGecko ${res.status} on ${cleanPath}: ${bodyText.slice(0, 220)}`);
          lastErr.status = res.status;

          if (!retryable || attempt === this.maxRetries) throw lastErr;
          await sleep(400 * (attempt + 1));
        } catch (err) {
          lastErr = err;
          if (attempt === this.maxRetries || (err.status && err.status < 500 && err.status !== 429)) {
            throw err;
          }
          await sleep(400 * (attempt + 1));
        }
      }
      throw lastErr;
    });

    const latencyMs = Date.now() - t0;
    const citation = provenance
      ? provenance.record({
          provider: 'coingecko',
          endpoint: cleanPath,
          params,
          latencyMs,
          cacheHit,
          status: 200,
          summary,
        })
      : null;

    return { data, cacheHit, latencyMs, citation };
  }

  // --- Market & Multi-Fiat Endpoints ---

  getSimplePrice(ids, vsCurrencies, { include24h = true, includeMcap = false, ttlMs = 10_000, provenance } = {}) {
    return this.request(
      '/simple/price',
      {
        ids: Array.isArray(ids) ? ids.join(',') : ids,
        vs_currencies: Array.isArray(vsCurrencies) ? vsCurrencies.join(',') : vsCurrencies,
        include_24hr_change: include24h ? 'true' : undefined,
        include_market_cap: includeMcap ? 'true' : undefined,
      },
      { ttlMs, provenance, summary: `Live FX & coin prices (${vsCurrencies})` }
    );
  }

  getGlobal({ ttlMs = 20_000, provenance } = {}) {
    return this.request('/global', {}, { ttlMs, provenance, summary: 'Global crypto market cap, volume & Fear/Greed' });
  }

  getCategories({ order = 'market_cap_desc', ttlMs = 25_000, provenance } = {}) {
    return this.request('/coins/categories', { order }, { ttlMs, provenance, summary: 'Crypto sector categories by market cap' });
  }

  getTopGainersLosers({ vsCurrency = 'usd', duration = '24h', topCoins = '1000', ttlMs = 25_000, provenance } = {}) {
    return this.request(
      '/coins/top_gainers_losers',
      { vs_currency: vsCurrency, duration, top_coins: topCoins },
      { ttlMs, provenance, summary: `Top gainers & losers (${duration})` }
    );
  }

  getTrendingSearch({ ttlMs = 45_000, provenance } = {}) {
    return this.request('/search/trending', {}, { ttlMs, provenance, summary: 'Trending CoinGecko search assets' });
  }

  getNews({ perPage = 20, page = 1, coinId, ttlMs = 40_000, provenance } = {}) {
    return this.request(
      '/news',
      { per_page: perPage, page, coin_id: coinId },
      { ttlMs, provenance, summary: coinId ? `Latest crypto news for ${coinId}` : 'Latest crypto market news' }
    );
  }

  async getInsightsWithFallback({ perPage = 20, page = 1, ttlMs = 40_000, provenance } = {}) {
    try {
      const res = await this.request(
        '/insights',
        { per_page: perPage, page },
        { ttlMs, provenance, summary: 'CoinGecko AI Coin Insights catalyst feed' }
      );
      return { ...res, source: 'insights' };
    } catch (err) {
      // Per CoinGecko recipe guidance: gracefully fall back to /news on 4xx
      const fallback = await this.getNews({ perPage, page, ttlMs, provenance });
      return { ...fallback, source: 'news_fallback', insightsError: err.message };
    }
  }

  // --- Solana On-Chain Endpoints ---

  getOnchainTokenPrices(addresses, { network = SOLANA_NETWORK, ttlMs = 10_000, provenance } = {}) {
    const arr = (Array.isArray(addresses) ? addresses : String(addresses || '').split(','))
      .map((a) => assertValidSolanaAddress(a, 'Solana token mint'));
    const list = arr.join(',');
    return this.request(
      `/onchain/simple/networks/${network}/token_price/${list}`,
      {
        include_24hr_price_change: 'true',
        include_total_reserve_in_usd: 'true',
        include_24hr_vol: 'true',
      },
      { ttlMs, provenance, summary: `Solana onchain token price & pool reserve lookup` }
    );
  }

  getTokensMulti(addresses, { network = SOLANA_NETWORK, include = 'top_pools', ttlMs = 25_000, provenance } = {}) {
    const arr = (Array.isArray(addresses) ? addresses : String(addresses || '').split(','))
      .map((a) => assertValidSolanaAddress(a, 'Solana token mint'));
    const list = arr.join(',');
    return this.request(
      `/onchain/networks/${network}/tokens/multi/${list}`,
      { include },
      { ttlMs, provenance, summary: `Batch Solana token metadata & top pools` }
    );
  }

  getTokenInfo(address, { network = SOLANA_NETWORK, ttlMs = 20_000, provenance } = {}) {
    const clean = assertValidSolanaAddress(address, 'Solana token mint');
    return this.request(
      `/onchain/networks/${network}/tokens/${clean}/info`,
      {},
      { ttlMs, provenance, summary: `Token security info (GT Score, mint/freeze authority, holders) for ${clean.slice(0, 6)}...` }
    );
  }

  getTokenTopHolders(address, { network = SOLANA_NETWORK, holders = 20, ttlMs = 25_000, provenance } = {}) {
    const clean = assertValidSolanaAddress(address, 'Solana token mint');
    return this.request(
      `/onchain/networks/${network}/tokens/${clean}/top_holders`,
      { holders },
      { ttlMs, provenance, summary: `Top ${holders} holders for ${clean.slice(0, 6)}...` }
    );
  }

  getTokenPools(address, { network = SOLANA_NETWORK, include = 'base_token,quote_token,dex', page = 1, ttlMs = 15_000, provenance } = {}) {
    const clean = assertValidSolanaAddress(address, 'Solana token mint');
    return this.request(
      `/onchain/networks/${network}/tokens/${clean}/pools`,
      { include, page },
      { ttlMs, provenance, summary: `Top Solana DEX pools for ${clean.slice(0, 6)}...` }
    );
  }

  getTokenTrades(address, { network = SOLANA_NETWORK, ttlMs = 12_000, provenance } = {}) {
    const clean = assertValidSolanaAddress(address, 'Solana token mint');
    return this.request(
      `/onchain/networks/${network}/tokens/${clean}/trades`,
      {},
      { ttlMs, provenance, summary: `Recent Solana DEX trades for ${clean.slice(0, 6)}...` }
    );
  }

  getTokenOhlcv(address, { network = SOLANA_NETWORK, timeframe = 'hour', aggregate = 4, limit = 42, ttlMs = 15_000, provenance } = {}) {
    const clean = assertValidSolanaAddress(address, 'Solana token mint');
    return this.request(
      `/onchain/networks/${network}/tokens/${clean}/ohlcv/${timeframe}`,
      { aggregate, limit },
      { ttlMs, provenance, summary: `Solana token OHLCV (${timeframe} x${aggregate}) for ${clean.slice(0, 6)}...` }
    );
  }

  getPoolOhlcv(poolAddress, { network = SOLANA_NETWORK, timeframe = 'hour', aggregate = 1, limit = 168, currency = 'usd', ttlMs = 20_000, provenance } = {}) {
    const clean = assertValidSolanaAddress(poolAddress, 'Solana pool address');
    return this.request(
      `/onchain/networks/${network}/pools/${clean}/ohlcv/${timeframe}`,
      { aggregate, limit, currency },
      { ttlMs, provenance, summary: `Solana pool OHLCV (${timeframe} x${aggregate}, ${limit} bars) for ${clean.slice(0, 6)}...` }
    );
  }

  getPoolTrades(poolAddress, { network = SOLANA_NETWORK, ttlMs = 15_000, provenance } = {}) {
    const clean = assertValidSolanaAddress(poolAddress, 'Solana pool address');
    return this.request(
      `/onchain/networks/${network}/pools/${clean}/trades`,
      {},
      { ttlMs, provenance, summary: `Recent Solana pool trades for ${clean.slice(0, 6)}...` }
    );
  }

  getMegafilterPools(params = {}, { ttlMs = 45_000, provenance } = {}) {
    return this.request(
      '/onchain/pools/megafilter',
      { networks: SOLANA_NETWORK, ...params },
      { ttlMs, provenance, summary: `Solana megafilter pools (dexes=${params.dexes || 'all'}, sort=${params.sort || 'default'})` }
    );
  }

  getTrendingPools({ network = SOLANA_NETWORK, include = 'base_token,quote_token,dex', page = 1, ttlMs = 20_000, provenance } = {}) {
    return this.request(
      `/onchain/networks/${network}/trending_pools`,
      { include, page },
      { ttlMs, provenance, summary: 'Trending Solana onchain pools' }
    );
  }

  getNewPools({ network = SOLANA_NETWORK, include = 'base_token,quote_token,dex', page = 1, ttlMs = 15_000, provenance } = {}) {
    return this.request(
      `/onchain/networks/${network}/new_pools`,
      { include, page },
      { ttlMs, provenance, summary: 'Newly created Solana onchain pools' }
    );
  }

  // --- Solana Wallet Endpoints ---

  getWalletBalances(walletAddress, { networks = SOLANA_NETWORK, perPage = 100, valueUsdMin = 1, ttlMs = 20_000, provenance } = {}) {
    const clean = assertValidSolanaAddress(walletAddress, 'Solana wallet address');
    return this.request(
      `/onchain/wallets/${clean}/balances`,
      { networks, per_page: perPage, value_usd_min: valueUsdMin },
      { ttlMs, provenance, summary: `Solana wallet balances (>=$${valueUsdMin}) for ${clean.slice(0, 6)}...` }
    );
  }

  getWalletPnl(walletAddress, { networks = SOLANA_NETWORK, perPage = 100, ttlMs = 25_000, provenance } = {}) {
    const clean = assertValidSolanaAddress(walletAddress, 'Solana wallet address');
    return this.request(
      `/onchain/wallets/${clean}/pnl`,
      { networks, per_page: perPage },
      { ttlMs, provenance, summary: `Solana realized & unrealized wallet PnL for ${clean.slice(0, 6)}...` }
    );
  }

  getWalletTrades(walletAddress, { network = SOLANA_NETWORK, page = 1, ttlMs = 20_000, provenance } = {}) {
    const clean = assertValidSolanaAddress(walletAddress, 'Solana wallet address');
    return this.request(
      `/onchain/networks/${network}/wallets/${clean}/trades`,
      { page },
      { ttlMs, provenance, summary: `Solana wallet historical swap trades for ${clean.slice(0, 6)}...` }
    );
  }

  // --- RWA Endpoints ---

  getRwaList({ ttlMs = 12 * 60 * 60 * 1000, provenance } = {}) {
    return this.request('/rwas/list', {}, { ttlMs, provenance, summary: 'List of CoinGecko tracked RWAs' });
  }

  getRwaTickers(rwaId, { depth = true, dexPairFormat = 'symbol', page = 1, ttlMs = 20_000, provenance } = {}) {
    const cleanId = String(rwaId || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (!cleanId) throw new Error('Invalid RWA id.');
    return this.request(
      `/rwas/${cleanId}/tickers`,
      { depth: depth ? 'true' : undefined, dex_pair_format: dexPairFormat, page },
      { ttlMs, provenance, summary: `RWA CEX/DEX tickers & 2% depth for ${cleanId}` }
    );
  }

  getRwaIssuersList({ ttlMs = 24 * 60 * 60 * 1000, provenance } = {}) {
    return this.request('/rwas/issuers/list', {}, { ttlMs, provenance, summary: 'List of verified RWA issuers' });
  }

  getRwaIssuer(issuerId, { ttlMs = 24 * 60 * 60 * 1000, provenance } = {}) {
    return this.request(`/rwas/issuers/${issuerId}`, {}, { ttlMs, provenance, summary: `RWA issuer mints for ${issuerId}` });
  }

  getStats() {
    return {
      liveRequests: this.liveRequests,
      cache: this.cache.getStats(),
    };
  }
}

export function createDefaultClient(envFilePath = path.resolve(process.cwd(), '../.env')) {
  loadLocalEnv(envFilePath);
  return new CoinGeckoClient();
}
