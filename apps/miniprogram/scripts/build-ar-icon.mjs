import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const require = createRequire('C:/Users/chuji/Downloads/glb-preview/package.json');
const { chromium } = require('playwright');
const browser = await chromium.launch({ headless: true,
  executablePath: 'C:/Users/chuji/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe' });
try {
  const svg = await readFile(new URL('../src/static/icons/lucide/model-back.svg', import.meta.url), 'utf8');
  const page = await browser.newPage({ viewport: { width: 24, height: 24 }, deviceScaleFactor: 3 });
  await page.setContent('<style>html,body{margin:0;background:transparent}svg{display:block;width:24px;height:24px}</style>' + svg);
  await page.screenshot({ path: fileURLToPath(new URL('../src/static/icons/lucide/model-back-cover.png', import.meta.url)), omitBackground: true });
} finally { await browser.close(); }
