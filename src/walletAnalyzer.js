import {
  NATIVE_SOL_BALANCE_ADDRESS,
  STABLECOIN_MINTS,
  STABLECOIN_SYMBOLS,
  USDC_MINT,
  WRAPPED_SOL_MINT,
  getComputedFieldDisclaimer,
} from './constants.js';
import { ProvenanceCollector } from './provenance.js';

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const DEFAULT_TREASURY_POLICY = {
  minStablecoinRunwayPct: 35,
  maxSingleVolatileTokenPct: 40,
  minPoolLiquidityUsd: 25_000,
  maxPoolExitSharePct: 5, // Never draft a rebalance trade larger than 5% of pool reserve
};

/**
 * Audits a Solana wallet / Squads DAO multisig treasury using CoinGecko Wallet Balances + PnL.
 * Handles null value_usd safely (spam/look-alike tokens) and drafts liquidity-capped
 * Squads rebalance proposals whenever policy thresholds are breached.
 */
export async function auditSolanaTreasury(
  cgClient,
  walletAddress,
  {
    policy = DEFAULT_TREASURY_POLICY,
    appName = 'Nchedo',
    provenance = new ProvenanceCollector(appName),
  } = {}
) {
  const addr = String(walletAddress || '').trim();
  if (!addr || addr.length < 32) {
    throw new Error('Invalid Solana wallet / Squads vault address.');
  }

  const [balRes, pnlRes] = await Promise.allSettled([
    cgClient.getWalletBalances(addr, { valueUsdMin: 1, provenance }),
    cgClient.getWalletPnl(addr, { provenance }),
  ]);

  if (balRes.status !== 'fulfilled') {
    throw new Error(`Failed to fetch CoinGecko wallet balances: ${balRes.reason?.message}`);
  }

  const balAttr = balRes.value.data?.data?.attributes || {};
  const pnlAttr = pnlRes.status === 'fulfilled' ? pnlRes.value.data?.data?.attributes || {} : {};
  const rawBalances = Array.isArray(balAttr.balances) ? balAttr.balances : [];

  const pnlByMint = new Map();
  for (const stat of pnlAttr.token_stats || []) {
    if (stat.token_address) pnlByMint.set(stat.token_address, stat);
  }

  const holdings = [];
  let unpricedSpamCount = 0;
  let totalVerifiedValueUsd = 0;
  let stablecoinValueUsd = 0;

  for (const item of rawBalances) {
    // Handle null value_usd safely per CoinGecko KIT.md Solana gotcha!
    if (item.value_usd === null || item.value_usd === undefined || !Number.isFinite(Number(item.value_usd))) {
      unpricedSpamCount += 1;
      continue;
    }
    const valueUsd = num(item.value_usd, 0);
    if (valueUsd <= 0) continue;

    const isNativeSol = item.address === NATIVE_SOL_BALANCE_ADDRESS;
    const mint = isNativeSol ? WRAPPED_SOL_MINT : item.address;
    const symbol = String(item.symbol || 'TOKEN').toUpperCase();
    const isStablecoin = STABLECOIN_MINTS.has(mint) || STABLECOIN_SYMBOLS.has(symbol);
    const reserveUsd = num(item.total_reserve_in_usd, 0);
    const pnlStat = pnlByMint.get(item.address) || pnlByMint.get(mint) || null;

    totalVerifiedValueUsd += valueUsd;
    if (isStablecoin) stablecoinValueUsd += valueUsd;

    holdings.push({
      address: item.address,
      mint,
      name: item.name || symbol,
      symbol,
      decimals: item.decimals ?? (isNativeSol ? 9 : 6),
      coingeckoCoinId: item.coingecko_coin_id || null,
      balance: num(item.balance, 0),
      priceUsd: num(item.price_usd, 0),
      valueUsd: Number(valueUsd.toFixed(2)),
      change24hPct: Number(num(item.h24_price_change_percentage, 0).toFixed(2)),
      poolReserveUsd: Math.round(reserveUsd),
      isStablecoin,
      isNativeSol,
      exitShareOfPoolPct: reserveUsd > 0 ? Number(((valueUsd / reserveUsd) * 100).toFixed(3)) : null,
      realizedPnlUsd: pnlStat ? Number(num(pnlStat.realized_pnl_usd, 0).toFixed(2)) : null,
      unrealizedPnlUsd: pnlStat ? Number(num(pnlStat.unrealized_pnl_usd, 0).toFixed(2)) : null,
    });
  }

  // Sort largest USD allocation first & attach sharePct
  holdings.sort((a, b) => b.valueUsd - a.valueUsd);
  for (const h of holdings) {
    h.allocationPct = totalVerifiedValueUsd > 0 ? Number(((h.valueUsd / totalVerifiedValueUsd) * 100).toFixed(2)) : 0;
  }

  const stablecoinRunwayPct =
    totalVerifiedValueUsd > 0 ? Number(((stablecoinValueUsd / totalVerifiedValueUsd) * 100).toFixed(2)) : 0;

  // Evaluate policy breaches & synthesize liquidity-capped Squads rebalance proposals
  const breaches = [];
  const proposedActions = [];

  if (totalVerifiedValueUsd > 0 && stablecoinRunwayPct < policy.minStablecoinRunwayPct) {
    const shortfallUsd = Number((((policy.minStablecoinRunwayPct - stablecoinRunwayPct) / 100) * totalVerifiedValueUsd).toFixed(2));
    breaches.push({
      code: 'STABLECOIN_RUNWAY_BREACH',
      severity: 'HIGH',
      message: `Stablecoin runway is ${stablecoinRunwayPct}% (below ${policy.minStablecoinRunwayPct}% policy floor; shortfall $${shortfallUsd.toLocaleString()}).`,
    });

    // Pick largest liquid volatile asset to trim toward USDC
    const candidate = holdings.find((h) => !h.isStablecoin && h.poolReserveUsd >= policy.minPoolLiquidityUsd);
    if (candidate) {
      const maxPoolSafeTradeUsd = candidate.poolReserveUsd * (policy.maxPoolExitSharePct / 100);
      const tradeUsd = Math.min(shortfallUsd, candidate.valueUsd * 0.8, maxPoolSafeTradeUsd);
      if (tradeUsd >= 1) {
        const sellAmount = Number((tradeUsd / candidate.priceUsd).toFixed(Math.min(6, candidate.decimals)));
        proposedActions.push({
          actionType: 'SQUADS_REBALANCE_SWAP',
          targetProtocol: 'Squads v4 Multisig + Jupiter Swap',
          sellMint: candidate.mint,
          sellSymbol: candidate.symbol,
          sellAmount,
          sellValueUsd: Number(tradeUsd.toFixed(2)),
          buyMint: USDC_MINT,
          buySymbol: 'USDC',
          liquidityCapApplied: tradeUsd < shortfallUsd,
          estimatedPoolImpactSharePct: Number(((tradeUsd / candidate.poolReserveUsd) * 100).toFixed(3)),
          rationale: `Restores stablecoin runway toward ${policy.minStablecoinRunwayPct}% while capping swap size at <=${policy.maxPoolExitSharePct}% of pool reserve ($${candidate.poolReserveUsd.toLocaleString()}).`,
        });
      }
    }
  }

  for (const h of holdings) {
    if (!h.isStablecoin && h.allocationPct > policy.maxSingleVolatileTokenPct) {
      const excessPct = Number((h.allocationPct - policy.maxSingleVolatileTokenPct).toFixed(2));
      const excessUsd = Number(((excessPct / 100) * totalVerifiedValueUsd).toFixed(2));
      breaches.push({
        code: 'CONCENTRATION_BREACH',
        severity: 'MEDIUM',
        message: `${h.symbol} is ${h.allocationPct}% of treasury (exceeds ${policy.maxSingleVolatileTokenPct}% single-asset cap by $${excessUsd.toLocaleString()}).`,
      });

      if (!proposedActions.some((a) => a.sellMint === h.mint) && h.poolReserveUsd >= policy.minPoolLiquidityUsd && excessUsd >= 1) {
        const maxPoolSafeTradeUsd = h.poolReserveUsd * (policy.maxPoolExitSharePct / 100);
        const tradeUsd = Math.min(excessUsd, maxPoolSafeTradeUsd);
        const sellAmount = Number((tradeUsd / h.priceUsd).toFixed(Math.min(6, h.decimals)));
        proposedActions.push({
          actionType: 'SQUADS_CONCENTRATION_TRIM',
          targetProtocol: 'Squads v4 Multisig + Jupiter Swap',
          sellMint: h.mint,
          sellSymbol: h.symbol,
          sellAmount,
          sellValueUsd: Number(tradeUsd.toFixed(2)),
          buyMint: USDC_MINT,
          buySymbol: 'USDC',
          liquidityCapApplied: tradeUsd < excessUsd,
          estimatedPoolImpactSharePct: Number(((tradeUsd / h.poolReserveUsd) * 100).toFixed(3)),
          rationale: `Trims ${h.symbol} down toward the ${policy.maxSingleVolatileTokenPct}% cap without exceeding ${policy.maxPoolExitSharePct}% of available pool depth.`,
        });
      }
    }

    if (!h.isStablecoin && h.poolReserveUsd > 0 && h.poolReserveUsd < policy.minPoolLiquidityUsd) {
      breaches.push({
        code: 'ILLIQUID_TREASURY_HOLDING',
        severity: 'LOW',
        message: `${h.symbol} ($${h.valueUsd.toLocaleString()}) trades in thin liquidity ($${h.poolReserveUsd.toLocaleString()} < $${policy.minPoolLiquidityUsd.toLocaleString()}).`,
      });
    }
  }

  const status = breaches.some((b) => b.severity === 'HIGH')
    ? 'ACTION_REQUIRED'
    : breaches.length > 0
      ? 'WATCH'
      : 'COMPLIANT';

  return {
    walletAddress: addr,
    summary: {
      totalVerifiedValueUsd: Number(totalVerifiedValueUsd.toFixed(2)),
      stablecoinValueUsd: Number(stablecoinValueUsd.toFixed(2)),
      stablecoinRunwayPct,
      holdingsCount: holdings.length,
      unpricedSpamIgnored: unpricedSpamCount,
      totalRealizedPnlUsd: pnlAttr.total_realized_pnl_usd != null ? Number(num(pnlAttr.total_realized_pnl_usd).toFixed(2)) : null,
      totalUnrealizedPnlUsd: pnlAttr.total_unrealized_pnl_usd != null ? Number(num(pnlAttr.total_unrealized_pnl_usd).toFixed(2)) : null,
    },
    policy,
    status, // COMPLIANT | WATCH | ACTION_REQUIRED
    breaches,
    proposedActions,
    holdings,
    computedDisclaimer: getComputedFieldDisclaimer(appName),
    provenance: provenance.toEnvelope(),
  };
}
