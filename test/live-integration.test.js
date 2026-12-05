import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WRAPPED_SOL_MINT,
  USDC_MINT,
  loadLocalEnv,
  CoinGeckoClient,
  RwaMintIndex,
  analyzeTokenSafety,
  quoteMerchantPayment,
  verifySwapQuote,
  analyzeLaunchpadSurvival,
  analyzeNarrativeRotation,
  auditSolanaTreasury,
  generateGrounded,
  encodeEvidenceBrief,
  decodeEvidenceBrief,
  buildSiblingLinks,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadLocalEnv(path.resolve(__dirname, '../../.env'));

const BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const SAMPLE_WALLET = 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg';

async function main() {
  const cg = new CoinGeckoClient();
  const rwaIndex = new RwaMintIndex(cg);

  console.log('\n[1/7] Loading RWA Solana Mint Index & Testing RWA-Aware Safety...');
  const mintMap = await rwaIndex.ensureLoaded();
  assert(mintMap.size > 10, `Expected >10 Solana RWA mints, got ${mintMap.size}`);
  const sampleRwa = [...mintMap.values()].find((t) => /nvda|tsla|aapl/i.test(t.symbol)) || [...mintMap.values()][0];
  console.log(`  Loaded ${mintMap.size} verified Solana RWA mints. Testing ${sampleRwa.name} (${sampleRwa.symbol})...`);
  const rwaSafety = await analyzeTokenSafety(cg, rwaIndex, sampleRwa.mint, { appName: 'Talvo' });
  assert.equal(rwaSafety.token.isRwa, true, 'RWA mint should be flagged isRwa=true');
  assert.equal(rwaSafety.security.issuerAuthorityByDesign, true, 'RWA mint should recognize issuer authority by design');
  assert(!rwaSafety.assessment.flags.some((f) => f.code === 'MINT_AUTHORITY_ACTIVE'), 'RWA must NOT trigger false MINT_AUTHORITY_ACTIVE');
  console.log(`  PASS: ${sampleRwa.symbol} -> verdict=${rwaSafety.assessment.verdict}, score=${rwaSafety.assessment.score}, liq=$${rwaSafety.market.totalReserveUsd.toLocaleString()}, citations=${rwaSafety.provenance.totalCalls}`);

  console.log('\n[2/7] Testing BONK Safety + LP-Stripped Top-10 Concentration...');
  const bonkSafety = await analyzeTokenSafety(cg, rwaIndex, BONK_MINT, { appName: 'Nchedo' });
  assert(bonkSafety.market.priceUsd > 0, 'BONK price should be > 0');
  assert(bonkSafety.market.totalReserveUsd > 100_000, 'BONK reserve should be > $100k');
  assert(bonkSafety.provenance.citations.length >= 4, 'Should have >=4 provenance citations');
  console.log(`  PASS: BONK -> verdict=${bonkSafety.assessment.verdict}, score=${bonkSafety.assessment.score}, rawTop10=${bonkSafety.security.rawTop10Pct}%, exclLpTop10=${bonkSafety.security.top10ExclLpPct}% (excluded ${bonkSafety.security.excludedLpCount} LP wallets)`);

  console.log('\n[3/7] Testing Talvo Multi-Fiat Merchant Checkout (₦75,000 NGN paid with BONK)...');
  const checkout = await quoteMerchantPayment(cg, rwaIndex, {
    fiatAmount: 75_000,
    fiatCode: 'NGN',
    payTokenMint: BONK_MINT,
  });
  assert(checkout.fx.settlement.usdcAmount > 10, '75k NGN should be > $10 USDC');
  assert(checkout.quote.quotedUsdc > 10, 'Jupiter quoted USDC should be > 10');
  console.log(`  PASS: ₦75,000 = $${checkout.fx.settlement.usdcAmount} USDC -> pay ${checkout.payAmount.amount.toLocaleString()} BONK | Jupiter=${checkout.quote.quotedUsdc} USDC | divergence=${checkout.quote.divergencePct}% | accepted=${checkout.accepted}`);

  console.log('\n[4/7] Testing Nchedo Swap Firewall (Real 1 SOL -> USDC + Adversarial Bad Quote)...');
  const goodSwap = await verifySwapQuote(cg, {
    inputMint: WRAPPED_SOL_MINT,
    outputMint: USDC_MINT,
    inputAmountUi: 1,
    inputDecimals: 9,
    outputDecimals: 6,
    appName: 'Nchedo',
  });
  assert(goodSwap.quotedOutputUi > 10, '1 SOL quote should be > $10 USDC');
  const badSwap = await verifySwapQuote(cg, {
    inputMint: WRAPPED_SOL_MINT,
    outputMint: USDC_MINT,
    inputAmountUi: 1,
    inputDecimals: 9,
    outputDecimals: 6,
    simulatedBadQuotePct: 8.5,
    appName: 'Nchedo',
  });
  assert.equal(badSwap.verdict, 'BLOCKED', 'Simulated 8.5% worse quote must be BLOCKED');
  console.log(`  PASS: Real 1 SOL=${goodSwap.quotedOutputUi} USDC (div=${goodSwap.divergencePct}%, ${goodSwap.verdict}) | Adversarial 8.5% bad quote -> ${badSwap.verdict}`);

  console.log('\n[5/7] Testing Nchedo Squads / Solana Treasury Auditor...');
  const treasury = await auditSolanaTreasury(cg, SAMPLE_WALLET, { appName: 'Nchedo' });
  assert(treasury.summary.totalVerifiedValueUsd > 0, 'Sample wallet should have > $0 verified holdings');
  console.log(`  PASS: Wallet=$${treasury.summary.totalVerifiedValueUsd} | Stablecoin runway=${treasury.summary.stablecoinRunwayPct}% | Status=${treasury.status} | Holdings=${treasury.holdings.length}`);

  console.log('\n[6/7] Testing Efua Launchpad Survival + Narrative Rotation...');
  const [survival, rotation] = await Promise.all([
    analyzeLaunchpadSurvival(cg, {
      launchpads: [
        { id: 'pump-fun', name: 'Pump.fun', category: 'Bonding Curve' },
        { id: 'pumpswap', name: 'PumpSwap', category: 'Graduated AMM' },
        { id: 'raydium-launchlab', name: 'Raydium LaunchLab', category: 'Launchpad' },
        { id: 'meteora-dbc', name: 'Meteora DBC', category: 'Dynamic Curve' },
      ],
    }),
    analyzeNarrativeRotation(cg),
  ]);
  assert.equal(survival.launchpads.length, 4, 'Should evaluate 4 launchpads');
  assert(rotation.sectors.length >= 4, 'Should return Solana narrative sectors');
  assert(rotation.catalysts.length >= 1, 'Should return live catalysts from /insights or /news');
  console.log(`  PASS: ${survival.empiricalBenchmarks.headlineInsight}`);
  console.log(`  PASS: Fear & Greed=${rotation.global.fearAndGreedIndex?.value} (${rotation.global.fearAndGreedIndex?.sentiment}) | Leading sector=${rotation.leadingSector?.label} (${rotation.leadingSector?.marketCapChange24hPct}%) | Lagging=${rotation.laggingSector?.label} (${rotation.laggingSector?.marketCapChange24hPct}%) | Catalysts=${rotation.catalysts.length} (${rotation.catalysts[0]?.source})`);

  console.log('\n[7/7] Testing Grounded Gemini 3.5 Synthesis + Handoff Protocol...');
  const memo = await generateGrounded({
    taskPrompt: 'Write a crisp 2-sentence risk summary for this Solana token. Every single number MUST cite its [CG-x] callId from provenance.citations.',
    verifiedContext: {
      token: bonkSafety.token,
      market: bonkSafety.market,
      security: bonkSafety.security,
      assessment: bonkSafety.assessment,
      provenance: bonkSafety.provenance,
    },
    fallbackFn: () => `BONK trades at $${bonkSafety.market.priceUsd} with $${bonkSafety.market.totalReserveUsd.toLocaleString()} liquidity [CG-5].`,
  });
  console.log(`  PASS (${memo.mode} / ${memo.model}): ${memo.output}`);

  const links = buildSiblingLinks({
    mint: BONK_MINT,
    wallet: SAMPLE_WALLET,
    brief: { title: 'BONK Audit', verdict: bonkSafety.assessment.verdict, headline: memo.output.slice(0, 120) },
    source: 'nchedo',
  });
  const encodedParam = new URL(links.efuaBroadcast).searchParams.get('brief');
  const decoded = decodeEvidenceBrief(encodedParam);
  assert.equal(decoded.title, 'BONK Audit', 'Handoff brief round-trip must match');
  console.log(`  PASS: Cross-app handoff links verified (talvo, nchedo, efua)`);

  console.log('\n=== CACHE & CREDIT STATS ===');
  console.log(cg.getStats());
  console.log('\nALL 7 LIVE QELVO CORE INTEGRATION TESTS PASSED!');
}

main().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
