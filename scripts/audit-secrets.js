/**
 * Pre-commit / pre-push compliance scanner for the CoinGecko Long Tail Hackathon.
 * Scans source files AND built client bundles (dist/) while ignoring node_modules/.git/.env.
 * Fails with exit code 1 if any real CoinGecko, Google Gemini, OpenAI, or Anthropic API key is detected.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TARGET_DIR = path.resolve(process.argv[2] || path.resolve(__dirname, '..'));

// Intentionally DO NOT ignore 'dist' so built Vite client bundles are verified free of leaked keys!
const IGNORE_DIRS = new Set(['node_modules', '.git', '.next', '.vercel', 'output']);
const IGNORE_FILES = new Set(['.env', '.env.local', 'package-lock.json']);
const BINARY_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.mp3', '.wav', '.woff', '.woff2', '.ico', '.wasm']);

const SECRET_PATTERNS = [
  { name: 'CoinGecko API Key', regex: /\bCG-[A-Za-z0-9]{18,}\b/g },
  { name: 'Google AI Key (AQ.)', regex: /\bAQ\.[A-Za-z0-9_-]{30,}\b/g },
  { name: 'Google API Key (AIza)', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { name: 'OpenAI/Anthropic Key', regex: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}\b/g },
];

const findings = [];
let scannedFiles = 0;

function scan(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scan(full);
    } else {
      const ext = path.extname(entry.name).toLowerCase();
      if (IGNORE_FILES.has(entry.name) || BINARY_EXTS.has(ext)) {
        continue;
      }
      scannedFiles += 1;
      const text = fs.readFileSync(full, 'utf8');
      for (const { name, regex } of SECRET_PATTERNS) {
        regex.lastIndex = 0;
        if (regex.test(text)) {
          findings.push({ file: path.relative(TARGET_DIR, full), type: name });
        }
      }
    }
  }
}

scan(TARGET_DIR);

if (findings.length > 0) {
  console.error('FAILED SECRET AUDIT! Potential real API keys detected in tracked/built files:');
  for (const f of findings) {
    console.error(`  - [${f.type}] ${f.file}`);
  }
  process.exit(1);
}

console.log(`PASSED SECRET AUDIT: 0 leaked keys detected across ${scannedFiles} files (incl. dist/) in ${TARGET_DIR}`);
