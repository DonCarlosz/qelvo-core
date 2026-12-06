/**
 * Open Google-style cross-app handoff helpers (Talvo <-> Nchedo <-> Efua).
 * Zero hard lock-in: every app runs 100% standalone, and optionally accepts or generates
 * signed-format Evidence Cards & deep links for sibling products.
 */

export function encodeEvidenceBrief(briefObj) {
  const json = JSON.stringify(briefObj);
  return Buffer.from(json, 'utf8').toString('base64url');
}

function cleanStr(v, max = 140) {
  return String(v ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, max);
}

export function decodeEvidenceBrief(encoded) {
  if (!encoded || typeof encoded !== 'string' || encoded.length > 4096) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    const json = Buffer.from(encoded, 'base64url').toString('utf8');
    if (json.length > 4096) return null;
    const raw = JSON.parse(json);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

    // Strict field whitelist to prevent prototype pollution or script injection
    const stats = Array.isArray(raw.stats)
      ? raw.stats
          .slice(0, 4)
          .filter((s) => s && typeof s === 'object')
          .map((s) => ({
            label: cleanStr(s.label, 40),
            value: cleanStr(s.value, 48),
          }))
      : [];

    return {
      title: cleanStr(raw.title, 120),
      verdict: raw.verdict ? cleanStr(raw.verdict, 40) : null,
      mint: raw.mint ? cleanStr(raw.mint, 50) : null,
      symbol: raw.symbol ? cleanStr(raw.symbol, 20) : null,
      headline: cleanStr(raw.headline, 240),
      source: cleanStr(raw.source || 'qelvo', 32),
      createdAt: raw.createdAt ? cleanStr(raw.createdAt, 40) : null,
      stats,
    };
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
    talvo: process.env.TALVO_PUBLIC_URL || 'https://talvo-pay.onrender.com',
    nchedo: process.env.NCHEDO_PUBLIC_URL || 'https://nchedo-solana-agent.onrender.com',
    efua: process.env.EFUA_PUBLIC_URL || 'https://efua-solana-observatory.onrender.com',
    oja: process.env.OJA_PUBLIC_URL || 'https://oja-solana-desk.onrender.com',
  },
} = {}) {
  const talvoBase = String(urls.talvo || 'https://talvo-pay.onrender.com').replace(/\/+$/, '');
  const nchedoBase = String(urls.nchedo || 'https://nchedo-solana-agent.onrender.com').replace(/\/+$/, '');
  const efuaBase = String(urls.efua || 'https://efua-solana-observatory.onrender.com').replace(/\/+$/, '');
  const ojaBase = String(urls.oja || 'https://oja-solana-desk.onrender.com').replace(/\/+$/, '');
  const links = {};

  if (mint) {
    links.talvoPayCheck = `${talvoBase}/check?mint=${encodeURIComponent(mint)}&from=${encodeURIComponent(source)}`;
    links.nchedoAudit = `${nchedoBase}/firewall?out=${encodeURIComponent(mint)}&from=${encodeURIComponent(source)}`;
    links.efuaEmbed = `${efuaBase}/embeds?type=token&mint=${encodeURIComponent(mint)}&from=${encodeURIComponent(source)}`;
    links.ojaBacktest = `${ojaBase}/backtest?mint=${encodeURIComponent(mint)}&from=${encodeURIComponent(source)}`;
  }

  if (wallet) {
    links.nchedoTreasury = `${nchedoBase}/treasury?wallet=${encodeURIComponent(wallet)}&from=${encodeURIComponent(source)}`;
    links.ojaSlippage = `${ojaBase}/slippage?wallet=${encodeURIComponent(wallet)}&from=${encodeURIComponent(source)}`;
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
    links.efuaBroadcast = `${efuaBase}/broadcast?brief=${encodeURIComponent(encodeEvidenceBrief(compact))}&from=${encodeURIComponent(source)}`;
  }

  return links;
}
