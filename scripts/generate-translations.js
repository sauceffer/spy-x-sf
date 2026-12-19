/* eslint-env node */
/**
 * Regenerates server/translations.json, the locale completeness map that the
 * standalone server normally computes from public/i18n at boot. Serverless
 * bundles do not include the public folder, so they fall back to this file.
 *
 * Usage: node scripts/generate-translations.js
 */
const fs = require('fs');
const path = require('path');

const i18nDir = path.join(__dirname, '..', 'public', 'i18n');
const outFile = path.join(__dirname, '..', 'server', 'translations.json');

const read = (file) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(i18nDir, file), 'utf8'));
  } catch (err) {
    return null;
  }
};

const source = read('en-US.json') || {};
const sourceKeys = Object.keys(source);
const result = {};

fs.readdirSync(i18nDir)
  .filter((file) => file.endsWith('.json'))
  .sort()
  .forEach((file) => {
    const lang = file.replace(/\.json$/, '');
    const data = read(file);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const filled = sourceKeys.filter((key) => typeof data[key] === 'string' && data[key].trim() !== '').length;
    result[lang] = sourceKeys.length ? Math.round((filled / sourceKeys.length) * 100) : 0;
  });

fs.writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
console.log(`Wrote ${path.relative(process.cwd(), outFile)} (${Object.keys(result).length} locales)`);
