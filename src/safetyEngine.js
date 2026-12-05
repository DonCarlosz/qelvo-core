import {
  DEFAULT_SAFETY_THRESHOLDS,
  STABLECOIN_MINTS,
  WRAPPED_SOL_MINT,
  getComputedFieldDisclaimer,
} from './constants.js';
import { ProvenanceCollector } from './provenance.js';

const LP_LABEL_REGEX = /(raydium|orca|meteora|pumpswap|pump\.fun|pool|vault|authority|amm|clmm|dlmm|liquidity|whirlpool|lifinity|phoenix|openbook|fluxbeam|saros)/i;

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * RWA-aware Solana Long-Tail Token Safety & Liquidity Verifier.
 * Combines Token Info, Top Holders (LP-stripped), Top Pools, Recent Trades,
 * Onchain Price/Liquidity, and the RWA Mint Index into an auditable verdict.
 */
export async function analyzeTokenSafety(
  cgClient,
  rwaIndex,
  mint,
  {
    thresholds = DEFAULT_SAFETY_THRESHOLDS,
    appName = 'Qelvo',
    provenance = new ProvenanceCollector(appName),
  } = {}
) {
  const cleanMint = String(mint || '').trim();
  if (!cleanMint || cleanMint.length < 32) {
    throw new Error('Invalid Solana token mint address.');
  }

  const isWrappedSol = cleanMint === WRAPPED_SOL_MINT;
  const isKnownStablecoin = STABLECOIN_MINTS.has(cleanMint);

  // Fetch all signals concurrently through the cached CoinGecko client
  const [infoRes, holdersRes, poolsRes, tradesRes, priceRes, rwaMatch] = await Promise.allSettled([
    cgClient.getTokenInfo(cleanMint, { provenance }),
    cgClient.getTokenTopHolders(cleanMint, { holders: 20, provenance }),
    cgClient.getTokenPools(cleanMint, { provenance }),
    cgClient.getTokenTrades(cleanMint, { provenance }),
    cgClient.getOnchainTokenPrices(cleanMint, { provenance }),
    rwaIndex ? rwaIndex.lookupSolanaMint(cleanMint, { provenance }) : Promise.resolve(null),
  ]);

  const infoAttr = infoRes.status === 'fulfilled' ? infoRes.value.data?.data?.attributes || {} : {};
  const holdersAttr = holdersRes.status === 'fulfilled' ? holdersRes.value.data?.data?.attributes || {} : {};
  const poolsArr = poolsRes.status === 'fulfilled' && Array.isArray(poolsRes.value.data?.data) ? poolsRes.value.data.data : [];
  const tradesArr = tradesRes.status === 'fulfilled' && Array.isArray(tradesRes.value.data?.data) ? tradesRes.value.data.data : [];
  const priceAttr = priceRes.status === 'fulfilled' ? priceRes.value.data?.data?.attributes || {} : {};
  const rwa = rwaMatch.status === 'fulfilled' ? rwaMatch.value : null;

  const isIssuerControlledByDesign = Boolean(rwa) || isKnownStablecoin;

  // Price & Liquidity
  const priceUsd = num(priceAttr?.token_prices?.[cleanMint], num(poolsArr[0]?.attributes?.base_token_price_usd, 0));
  const priceChange24hPct = num(priceAttr?.h24_price_change_percentage?.[cleanMint], 0);
  const totalReserveUsd = num(
    priceAttr?.total_reserve_in_usd?.[cleanMint],
    poolsArr.reduce((acc, p) => acc + num(p?.attributes?.reserve_in_usd, 0), 0)
  );
  const h24VolumeUsd = num(
    priceAttr?.h24_volume_usd?.[cleanMint],
    poolsArr.reduce((acc, p) => acc + num(p?.attributes?.volume_usd?.h24, 0), 0)
  );

  // Oldest known pool age
  let oldestPoolCreatedAt = null;
  let poolAgeHours = null;
  const poolAddresses = new Set();
  for (const p of poolsArr) {
    const a = p?.attributes || {};
    if (a.address) poolAddresses.add(a.address);
    if (a.pool_created_at) {
      const ts = Date.parse(a.pool_created_at);
      if (Number.isFinite(ts) && (oldestPoolCreatedAt === null || ts < oldestPoolCreatedAt)) {
        oldestPoolCreatedAt = ts;
      }
    }
  }
  if (oldestPoolCreatedAt !== null) {
    poolAgeHours = Math.max(0, (Date.now() - oldestPoolCreatedAt) / 3_600_000);
  }

  // LP-stripped Top-10 concentration calculation
  const rawHolders = Array.isArray(holdersAttr.holders) ? holdersAttr.holders : [];
  const strippedHolders = [];
  const excludedLpHolders = [];
  for (const h of rawHolders) {
    const isPool =
      poolAddresses.has(h.address) ||
      (h.label && LP_LABEL_REGEX.test(h.label));
    if (isPool) {
      excludedLpHolders.push({ address: h.address, label: h.label || 'Liquidity Pool', percentage: num(h.percentage) });
    } else {
      strippedHolders.push({ address: h.address, label: h.label || null, percentage: num(h.percentage), valueUsd: num(h.value) });
    }
  }
  const rawTop10Pct = num(infoAttr?.holders?.distribution_percentage?.top_10, rawHolders.slice(0, 10).reduce((s, h) => s + num(h.percentage), 0));
  const top10ExclLpPct = strippedHolders.length
    ? Number(strippedHolders.slice(0, 10).reduce((s, h) => s + h.percentage, 0).toFixed(2))
    : Number(rawTop10Pct.toFixed(2));

  // Security authorities & GT Score
  const gtScore = infoAttr.gt_score != null ? Number(num(infoAttr.gt_score).toFixed(1)) : null;
  const mintAuthorityEnabled = String(infoAttr.mint_authority || '').toLowerCase() === 'yes';
  const freezeAuthorityEnabled = String(infoAttr.freeze_authority || '').toLowerCase() === 'yes';
  const devHoldingPct = infoAttr.developer_holding_percentage != null ? num(infoAttr.developer_holding_percentage) : null;
  const holderCount = num(infoAttr?.holders?.count, 0);

  // Recent Buy vs. Sell pressure from /trades
  let buys = 0;
  let sells = 0;
  let buyVolUsd = 0;
  let sellVolUsd = 0;
  for (const t of tradesArr.slice(0, 100)) {
    const a = t?.attributes || {};
    const vol = num(a.volume_in_usd, 0);
    if (a.kind === 'buy') {
      buys += 1;
      buyVolUsd += vol;
    } else if (a.kind === 'sell') {
      sells += 1;
      sellVolUsd += vol;
    }
  }
  const totalTradesSampled = buys + sells;
  const sellPressurePct = totalTradesSampled > 0 ? Number(((sells / totalTradesSampled) * 100).toFixed(1)) : null;

  // Deterministic, auditable scoring & hard gates
  const flags = [];
  const plainEnglishReasons = [];
  let score = 100;
  let hardBlock = false;
  let caution = false;

  if (isWrappedSol) {
    plainEnglishReasons.push('Native wrapped SOL with deep ecosystem liquidity across all major Solana DEXes.');
  } else if (rwa) {
    plainEnglishReasons.push(
      `Verified tokenized real-world asset (${rwa.name}) issued by ${rwa.issuerName}. Mint/freeze controls are standard regulated-issuer features.`
    );
  } else if (isKnownStablecoin) {
    plainEnglishReasons.push('Major regulated Solana stablecoin. Issuer mint/freeze controls are expected by design.');
  }

  // Gate 1: Mint & Freeze authority (RWA & major stablecoin aware!)
  if (!isIssuerControlledByDesign && !isWrappedSol) {
    if (mintAuthorityEnabled) {
      hardBlock = true;
      score -= 40;
      flags.push({ code: 'MINT_AUTHORITY_ACTIVE', severity: 'CRITICAL', message: 'Creator can mint unlimited new tokens.' });
      plainEnglishReasons.push('Mint authority is still active — the creator can print more tokens at any time.');
    }
    if (freezeAuthorityEnabled) {
      hardBlock = true;
      score -= 35;
      flags.push({ code: 'FREEZE_AUTHORITY_ACTIVE', severity: 'CRITICAL', message: 'Creator can freeze holder wallets.' });
      plainEnglishReasons.push('Freeze authority is still enabled — wallets holding this token could be frozen.');
    }
  } else if (mintAuthorityEnabled || freezeAuthorityEnabled) {
    flags.push({
      code: 'ISSUER_AUTHORITY_EXPECTED',
      severity: 'INFO',
      message: `Mint/freeze authority is managed by verified issuer (${rwa ? rwa.issuerName : 'regulated stablecoin'}).`,
    });
  }

  // Gate 2: Liquidity Depth
  if (totalReserveUsd < thresholds.minCautionLiquidityUsd) {
    hardBlock = true;
    score -= 40;
    flags.push({
      code: 'CRITICAL_THIN_LIQUIDITY',
      severity: 'CRITICAL',
      message: `Total pool liquidity ($${Math.round(totalReserveUsd).toLocaleString()}) is below $${thresholds.minCautionLiquidityUsd.toLocaleString()}.`,
    });
    plainEnglishReasons.push(`Very thin liquidity ($${Math.round(totalReserveUsd).toLocaleString()}) — swapping could cause heavy loss or fail.`);
  } else if (totalReserveUsd < thresholds.minSafeLiquidityUsd) {
    caution = true;
    score -= 18;
    flags.push({
      code: 'MODERATE_LIQUIDITY',
      severity: 'WARNING',
      message: `Liquidity ($${Math.round(totalReserveUsd).toLocaleString()}) is below the $${thresholds.minSafeLiquidityUsd.toLocaleString()} safe floor.`,
    });
    plainEnglishReasons.push(`Modest liquidity ($${Math.round(totalReserveUsd).toLocaleString()}) — keep trade/payment sizes small.`);
  } else {
    plainEnglishReasons.push(`Healthy pool liquidity ($${Math.round(totalReserveUsd).toLocaleString()} across ${poolsArr.length} tracked pools).`);
  }

  // Gate 3: LP-Stripped Top-10 Holder Concentration
  const maxSafeTop10 = isIssuerControlledByDesign ? 85 : thresholds.maxSafeTop10ExclLpPct;
  const maxCautionTop10 = isIssuerControlledByDesign ? 96 : thresholds.maxCautionTop10ExclLpPct;
  if (!isWrappedSol && top10ExclLpPct > maxCautionTop10) {
    hardBlock = true;
    score -= 25;
    flags.push({
      code: 'EXTREME_WHALE_CONCENTRATION',
      severity: 'CRITICAL',
      message: `Top 10 non-LP wallets hold ${top10ExclLpPct}% of supply.`,
    });
    plainEnglishReasons.push(`High whale risk: top 10 non-pool wallets control ${top10ExclLpPct}% of supply.`);
  } else if (!isWrappedSol && top10ExclLpPct > maxSafeTop10) {
    caution = true;
    score -= 12;
    flags.push({
      code: 'ELEVATED_WHALE_CONCENTRATION',
      severity: 'WARNING',
      message: `Top 10 non-LP wallets hold ${top10ExclLpPct}% of supply.`,
    });
    plainEnglishReasons.push(`Concentrated ownership: top 10 non-pool holders own ${top10ExclLpPct}%.`);
  }

  // Gate 4: Developer holding %
  if (!isIssuerControlledByDesign && devHoldingPct !== null) {
    if (devHoldingPct > thresholds.maxCautionDevHoldPct) {
      hardBlock = true;
      score -= 20;
      flags.push({ code: 'HIGH_DEV_HOLDING', severity: 'CRITICAL', message: `Deployer still holds ${devHoldingPct}% of supply.` });
      plainEnglishReasons.push(`Creator wallet still holds ${devHoldingPct}% of token supply.`);
    } else if (devHoldingPct > thresholds.maxSafeDevHoldPct) {
      caution = true;
      score -= 10;
      flags.push({ code: 'MODERATE_DEV_HOLDING', severity: 'WARNING', message: `Deployer holds ${devHoldingPct}% of supply.` });
    }
  }

  // Gate 5: GT Score
  if (gtScore !== null && gtScore < thresholds.minCautionGtScore && !isIssuerControlledByDesign) {
    caution = true;
    score -= 15;
    flags.push({ code: 'LOW_GT_SCORE', severity: 'WARNING', message: `GeckoTerminal GT Score is ${gtScore}/100.` });
  }

  // Gate 6: Young pool age
  if (poolAgeHours !== null && poolAgeHours < thresholds.minPoolAgeHoursSafe && !isIssuerControlledByDesign && !isWrappedSol) {
    caution = true;
    score -= 10;
    flags.push({
      code: 'YOUNG_POOL',
      severity: 'WARNING',
      message: `Oldest tracked pool is only ${poolAgeHours.toFixed(1)}h old (under ${thresholds.minPoolAgeHoursSafe}h).`,
    });
    plainEnglishReasons.push(`New token pool (${poolAgeHours.toFixed(1)} hours old) — newly launched pools carry higher failure risk.`);
  }

  // Gate 7: Heavy recent sell pressure
  if (sellPressurePct !== null && sellPressurePct >= 75 && totalTradesSampled >= 10) {
    caution = true;
    score -= 8;
    flags.push({
      code: 'HEAVY_SELL_PRESSURE',
      severity: 'WARNING',
      message: `${sellPressurePct}% of the last ${totalTradesSampled} trades were sells.`,
    });
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const verdict = hardBlock ? 'BLOCKED' : caution ? 'CAUTION' : 'SAFE';

  return {
    mint: cleanMint,
    token: {
      name: infoAttr.name || rwa?.name || (isWrappedSol ? 'Wrapped SOL' : 'Unknown Solana Token'),
      symbol: infoAttr.symbol || rwa?.symbol || (isWrappedSol ? 'SOL' : 'TOKEN'),
      decimals: infoAttr.decimals ?? (isWrappedSol ? 9 : 6),
      imageUrl: infoAttr.image_url || infoAttr.image?.small || null,
      coingeckoCoinId: infoAttr.coingecko_coin_id || null,
      isRwa: Boolean(rwa),
      rwaIssuer: rwa ? { id: rwa.issuerId, name: rwa.issuerName, tokenId: rwa.tokenId } : null,
      isStablecoin: isKnownStablecoin,
    },
    market: {
      priceUsd,
      priceChange24hPct: Number(priceChange24hPct.toFixed(2)),
      totalReserveUsd: Math.round(totalReserveUsd),
      h24VolumeUsd: Math.round(h24VolumeUsd),
      poolCount: poolsArr.length,
      poolAgeHours: poolAgeHours !== null ? Number(poolAgeHours.toFixed(1)) : null,
      topPoolAddress: poolsArr[0]?.attributes?.address || null,
      topPoolName: poolsArr[0]?.attributes?.name || null,
    },
    security: {
      gtScore,
      gtScoreDetails: infoAttr.gt_score_details || null,
      mintAuthorityEnabled,
      freezeAuthorityEnabled,
      issuerAuthorityByDesign: isIssuerControlledByDesign,
      holderCount,
      rawTop10Pct: Number(rawTop10Pct.toFixed(2)),
      top10ExclLpPct,
      excludedLpCount: excludedLpHolders.length,
      devHoldingPct,
      recentTrades: {
        sampled: totalTradesSampled,
        buys,
        sells,
        buyVolUsd: Math.round(buyVolUsd),
        sellVolUsd: Math.round(sellVolUsd),
        sellPressurePct,
      },
    },
    assessment: {
      verdict, // SAFE | CAUTION | BLOCKED
      score,   // 0-100 computed by Qelvo/App
      flags,
      plainEnglishSummary: plainEnglishReasons.slice(0, 4),
      computedDisclaimer: getComputedFieldDisclaimer(appName),
    },
    provenance: provenance.toEnvelope(),
  };
}
