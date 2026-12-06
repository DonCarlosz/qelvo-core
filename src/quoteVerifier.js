import {
  DEFAULT_SAFETY_THRESHOLDS,
  JUPITER_LITE_QUOTE_URL,
  SUPPORTED_FIAT_CURRENCIES,
  USDC_MINT,
  WRAPPED_SOL_MINT,
  assertValidSolanaAddress,
  getComputedFieldDisclaimer,
} from './constants.js';
import { ProvenanceCollector } from './provenance.js';
import { analyzeTokenSafety } from './safetyEngine.js';

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Converts a merchant fiat invoice (NGN, EUR, GBP, USD, CAD, AUD, MYR, PHP) into USDC & SOL
 * using live CoinGecko /simple/price FX rates.
 */
export async function convertFiatToUsdc(
  cgClient,
  fiatAmount,
  fiatCode = 'NGN',
  { appName = 'Talvo', provenance = new ProvenanceCollector(appName) } = {}
) {
  const amount = num(fiatAmount, 0);
  if (amount < 0.01 || amount > 100_000_000) {
    throw new Error('Fiat amount must be between 0.01 and 100,000,000.');
  }

  const currency = SUPPORTED_FIAT_CURRENCIES.find((c) => c.code === String(fiatCode).toUpperCase());
  if (!currency) {
    throw new Error(`Unsupported fiat currency: ${fiatCode}. Supported: ${SUPPORTED_FIAT_CURRENCIES.map((c) => c.code).join(', ')}`);
  }

  const fxRes = await cgClient.getSimplePrice(['usd-coin', 'solana'], ['usd', currency.cgKey], {
    include24h: true,
    ttlMs: 10_000,
    provenance,
  });

  const usdcPerFiatUnit = num(fxRes.data?.['usd-coin']?.[currency.cgKey], 0);
  const solPerFiatUnit = num(fxRes.data?.solana?.[currency.cgKey], 0);
  const usdcUsd = num(fxRes.data?.['usd-coin']?.usd, 1);

  if (usdcPerFiatUnit <= 0) {
    throw new Error(`Unable to fetch live CoinGecko FX rate for ${currency.code}.`);
  }

  const usdcAmount = Number((amount / usdcPerFiatUnit).toFixed(6));
  const usdEquivalent = Number((usdcAmount * usdcUsd).toFixed(2));
  const solEquivalent = solPerFiatUnit > 0 ? Number((amount / solPerFiatUnit).toFixed(6)) : null;

  return {
    fiat: {
      code: currency.code,
      symbol: currency.symbol,
      name: currency.name,
      amount,
    },
    fx: {
      fiatPerUsdc: Number(usdcPerFiatUnit.toFixed(4)),
      fiatPerSol: solPerFiatUnit ? Number(solPerFiatUnit.toFixed(4)) : null,
      usdcUsdPrice: usdcUsd,
    },
    settlement: {
      targetToken: 'USDC',
      targetMint: USDC_MINT,
      usdcAmount,
      usdEquivalent,
      solEquivalent,
    },
    provenance: provenance.toEnvelope(),
  };
}

const MAX_INPUT_AMOUNT_UI = 100_000_000_000;
const MAX_SOLANA_U64 = 18_446_744_073_709_551_615n;

function toAtomicAmountString(amtUi, decimals) {
  const fixed = amtUi.toFixed(Math.min(decimals, 12));
  const [wholeRaw, fracRaw = ''] = fixed.split('.');
  const whole = wholeRaw.replace(/^0+(?=\d)/, '') || '0';
  const fracPadded = fracRaw.slice(0, decimals).padEnd(decimals, '0');
  const combined = `${whole}${fracPadded}`.replace(/^0+(?=\d)/, '') || '0';
  let bi = BigInt(combined);
  if (bi < 1n) bi = 1n;
  if (bi > MAX_SOLANA_U64) bi = MAX_SOLANA_U64;
  return bi.toString();
}

/**
 * Compares a live Jupiter Lite swap quote against CoinGecko's live onchain market price.
 * Used both by Talvo (merchant checkout verification) and Nchedo (AI trade firewall).
 */
export async function verifySwapQuote(
  cgClient,
  {
    inputMint,
    outputMint = USDC_MINT,
    inputAmountUi,
    inputDecimals = 9,
    outputDecimals = 6,
    slippageBps = 50,
    maxSafeDivergencePct = DEFAULT_SAFETY_THRESHOLDS.maxSafeQuoteDivergencePct,
    maxCautionDivergencePct = DEFAULT_SAFETY_THRESHOLDS.maxCautionQuoteDivergencePct,
    simulatedBadQuotePct = null, // Optional demo/stress-test hook explicitly labeled as simulation
    appName = 'Qelvo',
    provenance = new ProvenanceCollector(appName),
  }
) {
  const cleanInputMint = assertValidSolanaAddress(inputMint, 'inputMint');
  const cleanOutputMint = assertValidSolanaAddress(outputMint, 'outputMint');
  const amtUi = num(inputAmountUi, 0);
  if (amtUi <= 0 || amtUi > MAX_INPUT_AMOUNT_UI) {
    throw new Error('inputAmountUi must be greater than 0 and at most 100,000,000,000.');
  }
  const cleanInputDecimals = Math.max(0, Math.min(18, Math.round(num(inputDecimals, 9))));
  const cleanOutputDecimals = Math.max(0, Math.min(18, Math.round(num(outputDecimals, 6))));
  const cleanSlippageBps = Math.max(1, Math.min(5000, Math.round(num(slippageBps, 50))));
  if (
    simulatedBadQuotePct !== null &&
    simulatedBadQuotePct !== undefined &&
    (!Number.isFinite(Number(simulatedBadQuotePct)) || Number(simulatedBadQuotePct) < 0 || Number(simulatedBadQuotePct) > 99)
  ) {
    throw new Error('simulatedBadQuotePct must be between 0 and 99.');
  }

  const mintsToPrice = Array.from(new Set([cleanInputMint, cleanOutputMint]));
  const CANONICAL_SPOT_IDS = {
    [WRAPPED_SOL_MINT]: 'solana',
    [USDC_MINT]: 'usd-coin',
  };
  const spotIds = mintsToPrice.map((m) => CANONICAL_SPOT_IDS[m]).filter(Boolean);

  const [cgPriceRes, spotRes] = await Promise.all([
    cgClient.getOnchainTokenPrices(mintsToPrice, { provenance }),
    spotIds.length > 0 ? cgClient.getSimplePrice(spotIds, 'usd', { include24h: false, ttlMs: 10_000, provenance }) : Promise.resolve(null),
  ]);

  const prices = cgPriceRes.data?.data?.attributes?.token_prices || {};
  const reserves = cgPriceRes.data?.data?.attributes?.total_reserve_in_usd || {};

  // Use fastest CEX+DEX spot price for canonical SOL/USDC; onchain pool price for all 52M+ long-tail mints
  const spotPriceFor = (m) => {
    const id = CANONICAL_SPOT_IDS[m];
    return id && spotRes?.data?.[id]?.usd ? num(spotRes.data[id].usd, 0) : 0;
  };

  const inputPriceUsd = spotPriceFor(cleanInputMint) || num(prices[cleanInputMint], cleanInputMint === USDC_MINT ? 1 : 0);
  const outputPriceUsd = spotPriceFor(cleanOutputMint) || num(prices[cleanOutputMint], cleanOutputMint === USDC_MINT ? 1 : 0);
  const inputReserveUsd = num(reserves[cleanInputMint], 0);

  if (inputPriceUsd <= 0 || outputPriceUsd <= 0) {
    throw new Error('CoinGecko could not price one of the swap tokens onchain.');
  }

  const inputValueUsd = amtUi * inputPriceUsd;
  const expectedOutputUi = inputValueUsd / outputPriceUsd;

  // Same-token transfer (e.g. paying directly in USDC) needs no DEX swap
  if (cleanInputMint === cleanOutputMint) {
    return {
      isDirectTransfer: true,
      inputMint: cleanInputMint,
      outputMint: cleanOutputMint,
      inputAmountUi: amtUi,
      inputPriceUsd,
      outputPriceUsd,
      inputValueUsd: Number(inputValueUsd.toFixed(4)),
      expectedOutputUi: Number(amtUi.toFixed(6)),
      quotedOutputUi: Number(amtUi.toFixed(6)),
      divergencePct: 0,
      priceImpactPct: 0,
      routeDexes: ['Direct SPL Transfer'],
      verdict: 'SAFE',
      reason: 'Direct USDC settlement with zero swap slippage or quote divergence.',
      computedDisclaimer: getComputedFieldDisclaimer(appName),
      provenance: provenance.toEnvelope(),
    };
  }

  const atomicIn = toAtomicAmountString(amtUi, cleanInputDecimals);
  const jupUrl = `${JUPITER_LITE_QUOTE_URL}?inputMint=${encodeURIComponent(cleanInputMint)}&outputMint=${encodeURIComponent(cleanOutputMint)}&amount=${atomicIn}&slippageBps=${cleanSlippageBps}`;

  const t0 = Date.now();
  let jupRes;
  try {
    jupRes = await fetch(jupUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const jupMs = Date.now() - t0;
    provenance.record({
      provider: 'jupiter',
      endpoint: '/swap/v1/quote',
      params: { inputMint, outputMint, amount: atomicIn, slippageBps },
      latencyMs: jupMs,
      status: 504,
      summary: `Jupiter quote timed out or unreachable (${err.message})`,
    });
    return {
      isDirectTransfer: false,
      inputMint,
      outputMint,
      inputAmountUi: amtUi,
      inputPriceUsd,
      outputPriceUsd,
      inputValueUsd: Number(inputValueUsd.toFixed(4)),
      expectedOutputUi: Number(expectedOutputUi.toFixed(6)),
      quotedOutputUi: null,
      divergencePct: null,
      priceImpactPct: null,
      routeDexes: [],
      verdict: 'BLOCKED',
      reason: `Jupiter quote oracle timed out or could not be reached (${err.message}).`,
      computedDisclaimer: getComputedFieldDisclaimer(appName),
      provenance: provenance.toEnvelope(),
    };
  }
  const jupMs = Date.now() - t0;

  if (!jupRes.ok) {
    const errTxt = await jupRes.text();
    provenance.record({
      provider: 'jupiter',
      endpoint: '/swap/v1/quote',
      params: { inputMint, outputMint, amount: atomicIn, slippageBps },
      latencyMs: jupMs,
      status: jupRes.status,
      summary: `Jupiter quote unavailable (${jupRes.status})`,
    });
    return {
      isDirectTransfer: false,
      inputMint,
      outputMint,
      inputAmountUi: amtUi,
      inputPriceUsd,
      outputPriceUsd,
      inputValueUsd: Number(inputValueUsd.toFixed(4)),
      expectedOutputUi: Number(expectedOutputUi.toFixed(6)),
      quotedOutputUi: null,
      divergencePct: null,
      priceImpactPct: null,
      routeDexes: [],
      verdict: 'BLOCKED',
      reason: `No executable Jupiter route found for this token (${errTxt.slice(0, 120)}).`,
      computedDisclaimer: getComputedFieldDisclaimer(appName),
      provenance: provenance.toEnvelope(),
    };
  }

  const jupData = await jupRes.json();
  provenance.record({
    provider: 'jupiter',
    endpoint: '/swap/v1/quote',
    params: { inputMint, outputMint, amount: atomicIn, slippageBps },
    latencyMs: jupMs,
    status: 200,
    summary: `Live Jupiter swap quote (${jupData.routePlan?.length || 1} leg route)`,
  });

  let quotedOutputUi = num(jupData.outAmount, 0) / 10 ** cleanOutputDecimals;
  const priceImpactPct = Number((num(jupData.priceImpactPct, 0) * 100).toFixed(3));
  const routeDexes = (jupData.routePlan || [])
    .map((leg) => leg?.swapInfo?.label)
    .filter(Boolean);

  // Explicit simulation mode ONLY when requested for firewall stress-testing
  let isSimulatedAdversarialQuote = false;
  if (typeof simulatedBadQuotePct === 'number' && simulatedBadQuotePct > 0) {
    isSimulatedAdversarialQuote = true;
    quotedOutputUi = quotedOutputUi * (1 - simulatedBadQuotePct / 100);
  }

  // Positive divergencePct means user gets LESS than CoinGecko market fair value
  const divergencePct = Number((((expectedOutputUi - quotedOutputUi) / expectedOutputUi) * 100).toFixed(2));
  const absDivergence = Math.abs(divergencePct);

  let verdict = 'SAFE';
  let reason = `Jupiter quote matches CoinGecko market price within ${absDivergence}% (${priceImpactPct}% price impact).`;

  if (divergencePct > maxCautionDivergencePct || priceImpactPct > maxCautionDivergencePct) {
    verdict = 'BLOCKED';
    reason = `Quote delivers ${divergencePct}% worse than CoinGecko live market truth (exceeds ${maxCautionDivergencePct}% hard guardrail).`;
  } else if (divergencePct > maxSafeDivergencePct || priceImpactPct > maxSafeDivergencePct) {
    verdict = 'CAUTION';
    reason = `Quote deviates ${divergencePct}% from CoinGecko live price (above ${maxSafeDivergencePct}% warning cap).`;
  }

  return {
    isDirectTransfer: false,
    isSimulatedAdversarialQuote,
    inputMint,
    outputMint,
    inputAmountUi: amtUi,
    inputPriceUsd,
    outputPriceUsd,
    inputReserveUsd: Math.round(inputReserveUsd),
    inputValueUsd: Number(inputValueUsd.toFixed(4)),
    expectedOutputUi: Number(expectedOutputUi.toFixed(6)),
    quotedOutputUi: Number(quotedOutputUi.toFixed(6)),
    divergencePct,
    priceImpactPct,
    routeDexes,
    verdict,
    reason,
    computedDisclaimer: getComputedFieldDisclaimer(appName),
    provenance: provenance.toEnvelope(),
  };
}

/**
 * Full Talvo Merchant Checkout Quote:
 * Fiat Invoice -> Live CoinGecko FX -> Token Safety Shield -> Exact Pay Token Amount -> Jupiter Rate Check.
 */
export async function quoteMerchantPayment(
  cgClient,
  rwaIndex,
  { fiatAmount, fiatCode = 'NGN', payTokenMint = WRAPPED_SOL_MINT, strictMerchantMode = true }
) {
  const provenance = new ProvenanceCollector('Talvo');

  const [fx, safety] = await Promise.all([
    convertFiatToUsdc(cgClient, fiatAmount, fiatCode, { appName: 'Talvo', provenance }),
    analyzeTokenSafety(cgClient, rwaIndex, payTokenMint, { appName: 'Talvo', provenance }),
  ]);

  // Use canonical CoinGecko spot rate for SOL/USDC to avoid onchain pool lag during sharp volatility
  const isUsdc = payTokenMint === USDC_MINT;
  const isSol = payTokenMint === WRAPPED_SOL_MINT;
  const canonicalSolUsd =
    isSol && fx.settlement.solEquivalent > 0
      ? fx.settlement.usdEquivalent / fx.settlement.solEquivalent
      : 0;
  const tokenPriceUsd = isUsdc
    ? fx.fx.usdcUsdPrice || 1
    : isSol && canonicalSolUsd > 0
      ? canonicalSolUsd
      : safety.market.priceUsd;

  if (!tokenPriceUsd || tokenPriceUsd <= 0) {
    return {
      accepted: false,
      blockReason: 'CoinGecko has no reliable live USD price for this token.',
      fx,
      safety,
      quote: null,
      provenance: provenance.toEnvelope(),
    };
  }

  // Add tiny 0.5% slippage buffer for non-USDC pay tokens so merchant receives >= invoiced USDC
  const requiredTokenAmount = Number(
    ((fx.settlement.usdEquivalent / tokenPriceUsd) * (isUsdc ? 1 : 1.005)).toFixed(
      Math.min(6, safety.token.decimals || 6)
    )
  );

  let quote;
  if (!Number.isFinite(requiredTokenAmount) || requiredTokenAmount <= 0 || requiredTokenAmount > MAX_INPUT_AMOUNT_UI) {
    quote = {
      isDirectTransfer: false,
      expectedOutputUi: fx.settlement.usdcAmount,
      quotedOutputUi: null,
      divergencePct: null,
      priceImpactPct: null,
      routeDexes: [],
      verdict: 'BLOCKED',
      reason: 'Token unit price is too microscopic to settle this invoice cleanly via DEX liquidity.',
    };
  } else {
    quote = await verifySwapQuote(cgClient, {
      inputMint: payTokenMint,
      outputMint: USDC_MINT,
      inputAmountUi: requiredTokenAmount,
      inputDecimals: safety.token.decimals || 6,
      outputDecimals: 6,
      appName: 'Talvo',
      provenance,
    });
  }

  const safetyBlocked =
    safety.assessment.verdict === 'BLOCKED' ||
    (strictMerchantMode && safety.assessment.verdict === 'CAUTION' && safety.market.totalReserveUsd < 15_000);
  const quoteBlocked = quote.verdict === 'BLOCKED';
  const accepted = !safetyBlocked && !quoteBlocked;

  let blockReason = null;
  if (safetyBlocked) {
    blockReason = safety.assessment.plainEnglishSummary[0] || 'Token failed merchant safety & liquidity shield.';
  } else if (quoteBlocked) {
    blockReason = quote.reason;
  }

  return {
    accepted,
    blockReason,
    payAmount: {
      mint: payTokenMint,
      symbol: safety.token.symbol,
      amount: requiredTokenAmount,
      decimals: safety.token.decimals,
      estimatedUsd: Number((requiredTokenAmount * tokenPriceUsd).toFixed(2)),
    },
    fx: {
      fiat: fx.fiat,
      rates: fx.fx,
      settlement: fx.settlement,
    },
    safety: {
      token: safety.token,
      market: safety.market,
      security: safety.security,
      assessment: safety.assessment,
    },
    quote: {
      isDirectTransfer: quote.isDirectTransfer,
      expectedUsdc: quote.expectedOutputUi,
      quotedUsdc: quote.quotedOutputUi,
      divergencePct: quote.divergencePct,
      priceImpactPct: quote.priceImpactPct,
      routeDexes: quote.routeDexes,
      verdict: quote.verdict,
      reason: quote.reason,
    },
    provenance: provenance.toEnvelope(),
  };
}
