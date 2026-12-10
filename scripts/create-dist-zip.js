const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');
const OUT_ZIP = path.join(DIST_DIR, 'chai-lounge-shop.zip');

const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'uploads',
  '.ocr-cache',
  'graphify-out',
  'dist',
  'youpi-pg',
]);

const EXCLUDED_FILES = new Set([
  '.env',
  'sessions.json',
  'users.json',
  'orders.json',
  'visitors.json',
  'attempts.json',
  'shop-config.json',
  'audit-events.jsonl',
  'audit-outbox.json',
  'fulfillment-alerts-outbox.json',
]);

function isExcludedFile(name) {
  if (EXCLUDED_FILES.has(name)) return true;
  if (name.startsWith('.env.') && name !== '.env.example') return true;
  if (name.includes('.corrupt-') || name.endsWith('.tmp')) return true;
  if (name.startsWith('eng.traineddata')) return true;
  if (name.endsWith('.zip')) return true;
  return false;
}

function collectCleanFiles(dir, relBase = '') {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relBase ? path.join(relBase, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      results.push(...collectCleanFiles(path.join(dir, entry.name), rel));
    } else if (entry.isFile()) {
      if (isExcludedFile(entry.name)) continue;
      results.push(rel);
    }
  }
  return results;
}

function main() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const staging = fs.mkdtempSync(path.join(DIST_DIR, '.staging-'));
  try {
    const files = collectCleanFiles(ROOT);
    for (const rel of files) {
      const src = path.join(ROOT, rel);
      const dest = path.join(staging, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    }
    if (fs.existsSync(OUT_ZIP)) fs.unlinkSync(OUT_ZIP);
    if (process.platform === 'win32') {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Compress-Archive -Path '${staging.replace(/'/g, "''")}\\*' -DestinationPath '${OUT_ZIP.replace(/'/g, "''")}' -Force`,
        ],
        { stdio: 'inherit' }
      );
    } else {
      execFileSync('zip', ['-rq', OUT_ZIP, '.'], { cwd: staging, stdio: 'inherit' });
    }
    console.log(`Created clean distributable ZIP (${files.length} files): ${OUT_ZIP}`);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main();
}

module.exports = { collectCleanFiles, isExcludedFile, EXCLUDED_DIRS, EXCLUDED_FILES };
