export const COINGECKO_PRO_BASE_URL = 'https://pro-api.coingecko.com/api/v3';
export const COINGECKO_DOCS_BASE_URL = 'https://docs.coingecko.com/reference';
export const JUPITER_LITE_QUOTE_URL = 'https://lite-api.jup.ag/swap/v1/quote';
export const SOLANA_NETWORK = 'solana';

export const WRAPPED_SOL_MINT = 'So11111111111111111111111111111111111111112';
export const NATIVE_SOL_BALANCE_ADDRESS = '11111111111111111111111111111111';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';

export const STABLECOIN_MINTS = new Set([
  USDC_MINT,
  USDT_MINT,
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA',  // USDS
  'USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB',  // USD1
]);

export const STABLECOIN_SYMBOLS = new Set(['USDC', 'USDT', 'PYUSD', 'USDS', 'DAI', 'USD1', 'FDUSD', 'EURC']);

export const SUPPORTED_FIAT_CURRENCIES = [
  { code: 'NGN', symbol: '₦', name: 'Nigerian Naira', cgKey: 'ngn' },
  { code: 'USD', symbol: '$', name: 'US Dollar', cgKey: 'usd' },
  { code: 'EUR', symbol: '€', name: 'Euro', cgKey: 'eur' },
  { code: 'GBP', symbol: '£', name: 'British Pound', cgKey: 'gbp' },
  { code: 'CAD', symbol: 'C$', name: 'Canadian Dollar', cgKey: 'cad' },
  { code: 'AUD', symbol: 'A$', name: 'Australian Dollar', cgKey: 'aud' },
  { code: 'MYR', symbol: 'RM', name: 'Malaysian Ringgit', cgKey: 'myr' },
  { code: 'PHP', symbol: '₱', name: 'Philippine Peso', cgKey: 'php' },
];

export const SOLANA_LAUNCHPADS = [
  { id: 'pump-fun', name: 'Pump.fun', category: 'Bonding Curve' },
  { id: 'pumpswap', name: 'PumpSwap', category: 'Graduated AMM' },
  { id: 'raydium-launchlab', name: 'Raydium LaunchLab', category: 'Launchpad' },
  { id: 'meteora-dbc', name: 'Meteora DBC', category: 'Dynamic Curve' },
  { id: 'boop-fun', name: 'Boop.fun', category: 'Launchpad' },
  { id: 'daos-fun', name: 'Daos.fun', category: 'DAO Launchpad' },
];

export const SOLANA_NARRATIVE_CATEGORIES = [
  { id: 'meme-token', label: 'Memes' },
  { id: 'artificial-intelligence', label: 'AI & Agents' },
  { id: 'depin', label: 'DePIN' },
  { id: 'tokenized-stock', label: 'Tokenized Stocks' },
  { id: 'real-world-assets-rwa', label: 'RWA' },
  { id: 'stablecoins', label: 'Stablecoins' },
  { id: 'decentralized-finance-defi', label: 'DeFi' },
  { id: 'rwa-protocol', label: 'RWA Protocols' },
];

// Curated Solana RWA issuers known to deploy SPL tokens with issuer-managed mint/freeze authorities by design
export const PRIORITY_RWA_ISSUERS = [
  'xstocks-ecosystem',
  'ondo-finance',
  'backed-finance',
  'superstate',
  'paxos',
  'tether-gold',
  'remora-markets',
  'securitize',
];

// Mandatory hackathon attribution & computed-field disclosure strings (see IMPORTANT_COINGECKO_LONG_TAIL_HACKATHON_DOSSIER.md)
export const COINGECKO_ATTRIBUTION = {
  text: 'Data by CoinGecko API',
  url: 'https://www.coingecko.com/en/api',
  onchainText: 'On-chain data by CoinGecko API / GeckoTerminal',
  onchainUrl: 'https://www.geckoterminal.com',
  guideUrl: 'https://brand.coingecko.com/resources/attribution-guide',
};

export function getComputedFieldDisclaimer(appName = 'Qelvo') {
  return `Safety verdicts, risk scores, survival grades, and policy decisions are computed by ${appName} from live CoinGecko API market data and are not official CoinGecko fields or financial advice.`;
}

export const SOLANA_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(value) {
  return typeof value === 'string' && SOLANA_ADDRESS_REGEX.test(value.trim());
}

export function assertValidSolanaAddress(value, label = 'Solana address') {
  const clean = String(value || '').trim();
  if (!SOLANA_ADDRESS_REGEX.test(clean)) {
    throw new Error(`Invalid ${label}. Must be a valid Base58 Solana public key.`);
  }
  return clean;
}

// Default empirical safety thresholds (can be dynamically refined by Efua's live cohort benchmarks)
export const DEFAULT_SAFETY_THRESHOLDS = {
  minSafeLiquidityUsd: 25_000,
  minCautionLiquidityUsd: 10_000,
  maxSafeTop10ExclLpPct: 45,
  maxCautionTop10ExclLpPct: 65,
  maxSafeDevHoldPct: 10,
  maxCautionDevHoldPct: 20,
  minSafeGtScore: 55,
  minCautionGtScore: 40,
  minPoolAgeHoursSafe: 72,
  maxSafeQuoteDivergencePct: 2.0,
  maxCautionQuoteDivergencePct: 5.0,
};
