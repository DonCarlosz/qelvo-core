import { COINGECKO_ATTRIBUTION, getComputedFieldDisclaimer } from './constants.js';

const ENDPOINT_DOCS_MAP = [
  [/^\/simple\/price/, 'https://docs.coingecko.com/reference/simple-price'],
  [/^\/onchain\/simple\/networks\/[^/]+\/token_price/, 'https://docs.coingecko.com/reference/onchain-simple-price'],
  [/^\/onchain\/networks\/[^/]+\/tokens\/multi\//, 'https://docs.coingecko.com/reference/tokens-data-contract-addresses'],
  [/^\/onchain\/networks\/[^/]+\/tokens\/[^/]+\/info/, 'https://docs.coingecko.com/reference/token-info-contract-address'],
  [/^\/onchain\/networks\/[^/]+\/tokens\/[^/]+\/top_holders/, 'https://docs.coingecko.com/reference/top-token-holders-token-address'],
  [/^\/onchain\/networks\/[^/]+\/tokens\/[^/]+\/top_traders/, 'https://docs.coingecko.com/reference/top-token-traders-token-address'],
  [/^\/onchain\/networks\/[^/]+\/tokens\/[^/]+\/pools/, 'https://docs.coingecko.com/reference/top-pools-contract-address'],
  [/^\/onchain\/networks\/[^/]+\/tokens\/[^/]+\/trades/, 'https://docs.coingecko.com/reference/token-trades-contract-address'],
  [/^\/onchain\/networks\/[^/]+\/tokens\/[^/]+\/ohlcv/, 'https://docs.coingecko.com/reference/token-ohlcv-token-address'],
  [/^\/onchain\/pools\/megafilter/, 'https://docs.coingecko.com/reference/pools-megafilter'],
  [/^\/onchain\/networks\/[^/]+\/trending_pools/, 'https://docs.coingecko.com/reference/trending-pools-network'],
  [/^\/onchain\/networks\/[^/]+\/new_pools/, 'https://docs.coingecko.com/reference/latest-pools-network'],
  [/^\/onchain\/networks\/[^/]+\/dexes/, 'https://docs.coingecko.com/reference/dexes-list'],
  [/^\/onchain\/wallets\/[^/]+\/balances/, 'https://docs.coingecko.com/reference/wallet-token-balances'],
  [/^\/onchain\/wallets\/[^/]+\/pnl/, 'https://docs.coingecko.com/reference/wallet-pnl'],
  [/^\/onchain\/networks\/[^/]+\/wallets\/[^/]+\/trades/, 'https://docs.coingecko.com/reference/wallet-trades'],
  [/^\/onchain\/networks\/[^/]+\/wallets\/[^/]+\/transfers/, 'https://docs.coingecko.com/reference/wallet-token-transfers'],
  [/^\/rwas\/issuers\/list/, 'https://docs.coingecko.com/reference/rwas-issuers-list'],
  [/^\/rwas\/issuers\//, 'https://docs.coingecko.com/reference/rwas-issuers-id'],
  [/^\/rwas\//, 'https://docs.coingecko.com/reference/rwas-id'],
  [/^\/coins\/categories/, 'https://docs.coingecko.com/reference/coins-categories'],
  [/^\/coins\/top_gainers_losers/, 'https://docs.coingecko.com/reference/coins-top-gainers-losers'],
  [/^\/coins\/markets/, 'https://docs.coingecko.com/reference/coins-markets'],
  [/^\/coins\/[^/]+\/market_chart/, 'https://docs.coingecko.com/reference/coins-id-market-chart'],
  [/^\/news/, 'https://docs.coingecko.com/reference/news'],
  [/^\/insights/, 'https://docs.coingecko.com/reference/insights'],
  [/^\/global/, 'https://docs.coingecko.com/reference/crypto-global'],
  [/^\/search\/trending/, 'https://docs.coingecko.com/reference/trending-search'],
];

export function resolveDocsUrl(endpointPath, provider = 'coingecko') {
  if (provider === 'jupiter') return 'https://dev.jup.ag/docs/swap-api/get-quote';
  if (provider === 'solana-rpc') return 'https://solana.com/docs/rpc';
  for (const [pattern, url] of ENDPOINT_DOCS_MAP) {
    if (pattern.test(endpointPath)) return url;
  }
  return 'https://docs.coingecko.com/reference/endpoint-overview';
}

function sanitizeParams(params = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    const lk = k.toLowerCase();
    if (lk.includes('key') || lk.includes('secret') || lk.includes('token') && lk.includes('auth')) continue;
    clean[k] = String(v);
  }
  return clean;
}

/**
 * Collects auditable provenance records for every API call made during an operation.
 * Enables clickable [CG-1] citation pills in Nchedo, transparent receipts in Talvo,
 * and verifiable audit footers in Efua embeds/videos.
 */
export class ProvenanceCollector {
  constructor(appName = 'Qelvo') {
    this.appName = appName;
    this.records = [];
    this.counters = { CG: 0, JUP: 0, SOL: 0 };
  }

  record({ provider = 'coingecko', endpoint, params = {}, latencyMs = 0, cacheHit = false, status = 200, summary = '' }) {
    const prefix = provider === 'jupiter' ? 'JUP' : provider === 'solana-rpc' ? 'SOL' : 'CG';
    this.counters[prefix] += 1;
    const callId = `${prefix}-${this.counters[prefix]}`;
    const entry = {
      callId,
      provider,
      endpoint,
      params: sanitizeParams(params),
      fetchedAt: new Date().toISOString(),
      latencyMs,
      cacheHit,
      status,
      summary,
      docsUrl: resolveDocsUrl(endpoint, provider),
    };
    this.records.push(entry);
    return entry;
  }

  toEnvelope() {
    return {
      attribution: COINGECKO_ATTRIBUTION,
      disclaimer: getComputedFieldDisclaimer(this.appName),
      generatedAt: new Date().toISOString(),
      totalCalls: this.records.length,
      citations: this.records,
    };
  }
}
