#!/usr/bin/env node
/**
 * Rebuild the Tailwind CSS embedded in a standalone Lumi widget script.
 * The generated selectors are scoped to #lumi-widget-root so the host page
 * does not receive Tailwind's reset or utility styles.
 *
 * Install once: npm --prefix tools/lumi-css-builder install
 * Rebuild:      npm --prefix tools/lumi-css-builder run rebuild
 * Public copy:  npm --prefix tools/lumi-css-builder run rebuild:public
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const postcss = require('postcss');
const tailwind = require('tailwindcss');

const ROOT = '#lumi-widget-root';
const START = '/*LUMI-TW-START*/';
const END = '/*LUMI-TW-END*/';

const file = path.resolve(process.argv[2] || '../../lumi-widget.js');
const src = fs.readFileSync(file, 'utf8');
const startMatches = [...src.matchAll(/\/\*LUMI-TW-START\*\//g)];
const endMatches = [...src.matchAll(/\/\*LUMI-TW-END\*\//g)];

if (startMatches.length !== 1 || endMatches.length !== 1 || startMatches[0].index >= endMatches[0].index) {
  console.error(`Expected exactly one ordered Tailwind marker pair in ${file}`);
  process.exit(1);
}

const start = startMatches[0].index;
const end = endMatches[0].index;
const scanDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-css-scan-'));
const scanFile = path.join(scanDir, 'lumi-scan.js');

const runTailwind = async (css, config) =>
  (await postcss([tailwind(config)]).process(css, { from: undefined })).css;

const minifyCss = css =>
  css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,>])\s*/g, '$1')
    .trim();

const scopePlugin = () => ({
  postcssPlugin: 'lumi-scope',
  Once(root) {
    root.walkRules(rule => {
      if (rule.parent?.type === 'atrule' && /keyframes/i.test(rule.parent.name)) return;

      const scoped = [];
      for (const selector of rule.selectors) {
        const trimmed = selector.trim();
        if (['html', ':host', 'body', ':root'].includes(trimmed)) scoped.push(ROOT);
        else if (trimmed === '*') scoped.push(ROOT, `${ROOT} *`);
        else scoped.push(`${ROOT} ${trimmed}`);
      }
      rule.selectors = [...new Set(scoped)];
    });
  }
});
scopePlugin.postcss = true;

(async () => {
  try {
    const content = [scanFile];
    const scanSource = `${src.slice(0, start + START.length)}""${src.slice(end)}`;
    fs.writeFileSync(scanFile, scanSource, 'utf8');

    const baseCss = await runTailwind('@tailwind base;', { content });
    const scopedBase = (await postcss([scopePlugin()]).process(baseCss, { from: undefined })).css;
    const utilities = await runTailwind('@tailwind components;@tailwind utilities;', {
      content,
      important: ROOT,
      corePlugins: { preflight: false, container: false }
    });
    let css = minifyCss(scopedBase) + minifyCss(utilities);
    css = css
      .replace(/@keyframes bounce/g, '@keyframes lumiBounce')
      .replace(/animation:bounce /g, 'animation:lumiBounce ');

    const output = `${src.slice(0, start + START.length)}${JSON.stringify(css)}${src.slice(end)}`;
    fs.writeFileSync(file, output, 'utf8');
    console.log(`Updated ${file} (${Buffer.byteLength(css, 'utf8')} bytes of scoped CSS)`);
  } finally {
    fs.rmSync(scanDir, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
