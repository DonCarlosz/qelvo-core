import {
  SOLANA_LAUNCHPADS,
  SOLANA_NARRATIVE_CATEGORIES,
  getComputedFieldDisclaimer,
} from './constants.js';
import { ProvenanceCollector } from './provenance.js';

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function extractBaseTokenMint(poolItem) {
  const id = poolItem?.relationships?.base_token?.data?.id || '';
  return id.startsWith('solana_') ? id.slice('solana_'.length) : id;
}

function parsePoolSummary(poolItem, dexId) {
  const a = poolItem?.attributes || {};
  const createdTs = a.pool_created_at ? Date.parse(a.pool_created_at) : null;
  const ageHours = createdTs && Number.isFinite(createdTs) ? Math.max(0, (Date.now() - createdTs) / 3_600_000) : null;
  return {
    poolAddress: a.address || '',
    name: a.name || 'Unknown Pool',
    dexId,
    baseTokenMint: extractBaseTokenMint(poolItem),
    priceUsd: num(a.base_token_price_usd, 0),
    reserveUsd: Math.round(num(a.reserve_in_usd, 0)),
    volume24hUsd: Math.round(num(a.volume_usd?.h24, 0)),
    priceChange24hPct: Number(num(a.price_change_percentage?.h24, 0).toFixed(2)),
    tx24h: num(a.transactions?.h24?.buys, 0) + num(a.transactions?.h24?.sells, 0),
    buys24h: num(a.transactions?.h24?.buys, 0),
    sells24h: num(a.transactions?.h24?.sells, 0),
    createdAt: a.pool_created_at || null,
    ageHours: ageHours !== null ? Number(ageHours.toFixed(1)) : null,
  };
}

/**
 * Empirical Solana Launchpad Survival & Liquidity Mortality Observatory Engine.
 * Powers Efua's live cohort studies, writer embeds, and 60s video studio,
 * AND exports real empirical mortality benchmarks that calibrate Talvo & Nchedo!
 */
export async function analyzeLaunchpadSurvival(
  cgClient,
  {
    launchpads = SOLANA_LAUNCHPADS,
    appName = 'Efua',
    provenance = new ProvenanceCollector(appName),
  } = {}
) {
  const results = [];

  // Query each launchpad in parallel batches of 3 for fast cold-load latency without spiking rate limits
  for (let i = 0; i < launchpads.length; i += 3) {
    const batch = launchpads.slice(i, i + 3);
    const batchSettled = await Promise.all(
      batch.map(async (lp) => {
        const [recentRes, aged7dRes, aged30dRes] = await Promise.allSettled([
          cgClient.getMegafilterPools(
            { dexes: lp.id, sort: 'pool_created_at_desc', page: 1 },
            { ttlMs: 45_000, provenance }
          ),
          cgClient.getMegafilterPools(
            { dexes: lp.id, pool_created_hour_min: 168, sort: 'h24_volume_usd_desc', page: 1 },
            { ttlMs: 45_000, provenance }
          ),
          cgClient.getMegafilterPools(
            { dexes: lp.id, pool_created_hour_min: 720, reserve_in_usd_min: 10_000, sort: 'h24_volume_usd_desc', page: 1 },
            { ttlMs: 55_000, provenance }
          ),
        ]);

        const recentPools = (recentRes.status === 'fulfilled' ? recentRes.value.data?.data || [] : []).map((p) =>
          parsePoolSummary(p, lp.id)
        );
        const aged7dPools = (aged7dRes.status === 'fulfilled' ? aged7dRes.value.data?.data || [] : []).map((p) =>
          parsePoolSummary(p, lp.id)
        );
        const aged30dSurvivors = (aged30dRes.status === 'fulfilled' ? aged30dRes.value.data?.data || [] : []).map((p) =>
          parsePoolSummary(p, lp.id)
        );

        const recentCount = recentPools.length;
        const recentOver10k = recentPools.filter((p) => p.reserveUsd >= 10_000).length;
        const aged7dCount = aged7dPools.length;
        const aged7dOver10k = aged7dPools.filter((p) => p.reserveUsd >= 10_000).length;
        const aged7dOver50k = aged7dPools.filter((p) => p.reserveUsd >= 50_000).length;
        const aged7dOver250k = aged7dPools.filter((p) => p.reserveUsd >= 250_000).length;

        const survivalRate7dPct = aged7dCount > 0 ? Number(((aged7dOver10k / aged7dCount) * 100).toFixed(1)) : 0;
        const deepSurvival7dPct = aged7dCount > 0 ? Number(((aged7dOver50k / aged7dCount) * 100).toFixed(1)) : 0;
        const freshAbove10kPct = recentCount > 0 ? Number(((recentOver10k / recentCount) * 100).toFixed(1)) : 0;

        const totalVol24hUsd = aged7dPools.reduce((s, p) => s + p.volume24hUsd, 0);
        const medianAgedReserveUsd = Math.round(median(aged7dPools.map((p) => p.reserveUsd)));
        const medianFreshReserveUsd = Math.round(median(recentPools.map((p) => p.reserveUsd)));

        return {
          dexId: lp.id,
          name: lp.name,
          category: lp.category,
          metrics: {
            sampledFreshPools: recentCount,
            freshAbove10kPct,
            medianFreshReserveUsd,
            sampled7dActivePools: aged7dCount,
            survivalRate7dPct,      // % of top 7d+ pools retaining >= $10k real liquidity
            deepSurvival7dPct,      // % retaining >= $50k real liquidity
            poolsOver250k7d: aged7dOver250k,
            survivors30dOver10kCount: aged30dSurvivors.length,
            medianAgedReserveUsd,
            totalAged24hVolumeUsd: totalVol24hUsd,
          },
          topSurvivors: aged7dPools.slice(0, 5),
          newestLaunches: recentPools.slice(0, 3),
        };
      })
    );
    results.push(...batchSettled);
  }

  // Sort by 7d deep survival + volume
  results.sort((a, b) => b.metrics.totalAged24hVolumeUsd - a.metrics.totalAged24hVolumeUsd);

  const avgFreshAbove10kPct = results.length
    ? Number((results.reduce((s, r) => s + r.metrics.freshAbove10kPct, 0) / results.length).toFixed(1))
    : 0;
  const avg7dSurvivalPct = results.length
    ? Number((results.reduce((s, r) => s + r.metrics.survivalRate7dPct, 0) / results.length).toFixed(1))
    : 0;

  // Empirical benchmarks exported to calibrate Talvo & Nchedo risk thresholds!
  const empiricalBenchmarks = {
    generatedAt: new Date().toISOString(),
    avgFreshPoolAbove10kPct: avgFreshAbove10kPct,
    avg7dLiquiditySurvivalPct: avg7dSurvivalPct,
    recommendedMinLiquidityUsd: avgFreshAbove10kPct < 30 ? 25_000 : 15_000,
    recommendedMinPoolAgeHours: 72,
    highestSurvivalVenue: [...results].sort((a, b) => b.metrics.deepSurvival7dPct - a.metrics.deepSurvival7dPct)[0]?.name || 'PumpSwap',
    headlineInsight: `Only ${avgFreshAbove10kPct}% of brand-new Solana launchpad pools hold >= $10K liquidity at launch, while ${avg7dSurvivalPct}% of top 7-day-old active pools sustain >= $10K depth.`,
  };

  return {
    launchpads: results,
    empiricalBenchmarks,
    computedDisclaimer: getComputedFieldDisclaimer(appName),
    provenance: provenance.toEnvelope(),
  };
}

/**
 * Analyzes Solana sector/narrative rotation, global sentiment (Fear & Greed),
 * daily top gainers/losers, trending Solana pools, and CoinGecko AI Coin Insights.
 */
export async function analyzeNarrativeRotation(
  cgClient,
  { appName = 'Efua', provenance = new ProvenanceCollector(appName) } = {}
) {
  const [globalRes, catRes, moversRes, trendingRes, insightsRes] = await Promise.all([
    cgClient.getGlobal({ provenance }),
    cgClient.getCategories({ provenance }),
    cgClient.getTopGainersLosers({ duration: '24h', provenance }),
    cgClient.getTrendingPools({ provenance }),
    cgClient.getInsightsWithFallback({ perPage: 10, provenance }),
  ]);

  const g = globalRes.data?.data || {};
  const allCats = Array.isArray(catRes.data) ? catRes.data : [];
  const catMap = new Map(allCats.map((c) => [c.id, c]));

  const sectors = SOLANA_NARRATIVE_CATEGORIES.map((s) => {
    const c = catMap.get(s.id);
    if (!c || c.market_cap_change_24h === null || c.market_cap_change_24h === undefined) return null;
    return {
      id: c.id,
      label: s.label,
      name: c.name,
      marketCapUsd: Math.round(num(c.market_cap, 0)),
      marketCapChange24hPct: Number(num(c.market_cap_change_24h, 0).toFixed(2)),
      volume24hUsd: Math.round(num(c.volume_24h, 0)),
      topCoins: c.top_3_coins_id || [],
      topCoinLogos: c.top_3_coins || [],
    };
  })
    .filter(Boolean)
    .sort((a, b) => b.marketCapChange24hPct - a.marketCapChange24hPct);

  const topGainers = (moversRes.data?.top_gainers || []).slice(0, 6).map((c) => ({
    id: c.id,
    symbol: String(c.symbol || '').toUpperCase(),
    name: c.name,
    image: c.image,
    priceUsd: num(c.usd, 0),
    change24hPct: Number(num(c.usd_24h_change, 0).toFixed(2)),
    volume24hUsd: Math.round(num(c.usd_24h_vol, 0)),
  }));

  const topLosers = (moversRes.data?.top_losers || []).slice(0, 6).map((c) => ({
    id: c.id,
    symbol: String(c.symbol || '').toUpperCase(),
    name: c.name,
    image: c.image,
    priceUsd: num(c.usd, 0),
    change24hPct: Number(num(c.usd_24h_change, 0).toFixed(2)),
    volume24hUsd: Math.round(num(c.usd_24h_vol, 0)),
  }));

  const trendingSolanaPools = (trendingRes.data?.data || []).slice(0, 8).map((p) => parsePoolSummary(p, 'solana'));

  const rawInsights = Array.isArray(insightsRes.data) ? insightsRes.data : [];
  const catalysts = rawInsights.slice(0, 6).map((item) => ({
    title: item.title,
    description: item.description || item.title,
    relatedCoinIds: item.related_coin_ids || [],
    postedAt: item.posted_at || null,
    url: item.url || null,
    source: insightsRes.source,
  }));

  return {
    global: {
      totalMarketCapUsd: Math.round(num(g.total_market_cap?.usd, 0)),
      totalVolume24hUsd: Math.round(num(g.total_volume?.usd, 0)),
      marketCapChange24hPct: Number(num(g.market_cap_change_percentage_24h_usd, 0).toFixed(2)),
      btcDominancePct: Number(num(g.market_cap_percentage?.btc, 0).toFixed(2)),
      solDominancePct: Number(num(g.market_cap_percentage?.sol, 0).toFixed(2)),
      fearAndGreedIndex: g.fear_and_greed_index
        ? {
            value: num(g.fear_and_greed_index.value, 0),
            sentiment: String(g.fear_and_greed_index.sentiment || 'neutral').replace(/_/g, ' '),
          }
        : null,
    },
    sectors,
    leadingSector: sectors[0] || null,
    laggingSector: sectors[sectors.length - 1] || null,
    topGainers,
    topLosers,
    trendingSolanaPools,
    catalysts,
    computedDisclaimer: getComputedFieldDisclaimer(appName),
    provenance: provenance.toEnvelope(),
  };
}
