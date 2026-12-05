import { PRIORITY_RWA_ISSUERS } from './constants.js';

/**
 * Builds and caches a Solana RWA (tokenized stocks, gold, treasuries) mint lookup map
 * from CoinGecko's /rwas/issuers endpoints.
 *
 * Critical Solana insight: regulated RWA issuers (e.g., xStocks, Ondo, Superstate)
 * intentionally retain mint_authority and freeze_authority for compliance/redemption.
 * Checking this index first prevents false-positive "rug" alerts on real tokenized stocks.
 */
export class RwaMintIndex {
  constructor(cgClient, { ttlMs = 24 * 60 * 60 * 1000 } = {}) {
    this.cg = cgClient;
    this.ttlMs = ttlMs;
    this.mintMap = null;
    this.loadedAt = 0;
    this.loadingPromise = null;
  }

  async ensureLoaded({ provenance = null, scanAllIssuers = false } = {}) {
    if (this.mintMap && Date.now() - this.loadedAt < this.ttlMs) {
      return this.mintMap;
    }
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      const map = new Map();
      const issuersRes = await this.cg.getRwaIssuersList({ ttlMs: this.ttlMs, provenance });
      const allIssuers = Array.isArray(issuersRes.data) ? issuersRes.data : [];

      const prioritySet = new Set(PRIORITY_RWA_ISSUERS);
      const targetIssuers = scanAllIssuers
        ? allIssuers.map((i) => i.id)
        : allIssuers
            .filter((i) => prioritySet.has(i.id) || /xstock|ondo|backed|superstate|remora|paxos|gold|treasur/i.test(`${i.id} ${i.name}`))
            .map((i) => i.id);

      // Fetch in gentle batches of 4 to respect rate limits cleanly
      for (let idx = 0; idx < targetIssuers.length; idx += 4) {
        const batch = targetIssuers.slice(idx, idx + 4);
        const settled = await Promise.allSettled(
          batch.map((id) => this.cg.getRwaIssuer(id, { ttlMs: this.ttlMs, provenance }))
        );
        for (const item of settled) {
          if (item.status !== 'fulfilled') continue;
          const issuer = item.value.data;
          if (!issuer || !Array.isArray(issuer.tokens)) continue;
          for (const tok of issuer.tokens) {
            const solMint = tok?.platforms?.solana;
            if (!solMint) continue;
            map.set(solMint, {
              issuerId: issuer.id,
              issuerName: issuer.name,
              tokenId: tok.id,
              symbol: tok.symbol,
              name: tok.name,
              mint: solMint,
            });
          }
        }
      }

      this.mintMap = map;
      this.loadedAt = Date.now();
      return map;
    })();

    try {
      return await this.loadingPromise;
    } finally {
      this.loadingPromise = null;
    }
  }

  async lookupSolanaMint(mint, { provenance = null } = {}) {
    const map = await this.ensureLoaded({ provenance });
    return map.get(mint) || null;
  }
}
