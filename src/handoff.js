/**
 * Open Google-style cross-app handoff helpers (Talvo <-> Nchedo <-> Efua).
 * Zero hard lock-in: every app runs 100% standalone, and optionally accepts or generates
 * signed-format Evidence Cards & deep links for sibling products.
 */

export function encodeEvidenceBrief(briefObj) {
  const json = JSON.stringify(briefObj);
  return Buffer.from(json, 'utf8').toString('base64url');
}

export function decodeEvidenceBrief(encoded) {
  if (!encoded || typeof encoded !== 'string') return null;
  try {
    const json = Buffer.from(encoded, 'base64url').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export function buildSiblingLinks({
  mint = null,
  wallet = null,
  brief = null,
  source = 'qelvo',
  urls = {
    talvo: process.env.TALVO_PUBLIC_URL || 'http://localhost:4001',
    nchedo: process.env.NCHEDO_PUBLIC_URL || 'http://localhost:4002',
    efua: process.env.EFUA_PUBLIC_URL || 'http://localhost:4003',
  },
} = {}) {
  const links = {};

  if (mint) {
    links.talvoPayCheck = `${urls.talvo}/?checkMint=${encodeURIComponent(mint)}&from=${encodeURIComponent(source)}`;
    links.nchedoAudit = `${urls.nchedo}/?mint=${encodeURIComponent(mint)}&from=${encodeURIComponent(source)}`;
    links.efuaEmbed = `${urls.efua}/?embedMint=${encodeURIComponent(mint)}&from=${encodeURIComponent(source)}`;
  }

  if (wallet) {
    links.nchedoTreasury = `${urls.nchedo}/?wallet=${encodeURIComponent(wallet)}&from=${encodeURIComponent(source)}`;
  }

  if (brief) {
    const compact = {
      title: String(brief.title || '').slice(0, 120),
      verdict: brief.verdict || null,
      mint: brief.mint || mint || null,
      symbol: brief.symbol || null,
      headline: String(brief.headline || '').slice(0, 240),
      stats: Array.isArray(brief.stats) ? brief.stats.slice(0, 4) : [],
      source,
      createdAt: new Date().toISOString(),
    };
    links.efuaBroadcast = `${urls.efua}/?brief=${encodeURIComponent(encodeEvidenceBrief(compact))}&from=${encodeURIComponent(source)}`;
  }

  return links;
}
