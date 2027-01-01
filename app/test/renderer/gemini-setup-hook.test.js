'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

test('editing a Gemini home or binary discards hook state and late install results', async t => {
  if (!fs.existsSync(chromium.executablePath())) return t.skip('local Chromium is required');
  const { outputFiles } = require('esbuild').buildSync({
    stdin: { resolveDir: path.resolve(__dirname, '../../src/renderer/setup'), loader: 'jsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ProvidersStep } from './steps/ProvidersStep.jsx';
      import model from './wizard-model.cjs';
      const detected = { homedir: '/first', providers: { gemini: { found: true, path: 'agy.exe' } } };
      window.reads = 0;
      window.harbor = { setup: {
        readHome: async ({ home }) => { window.reads++; return { status: 'signedIn', hook: home === '/first' ? 'installed' : 'missing' }; },
        geminiHook: () => new Promise(resolve => { window.finish = () => resolve({ ok: true, hook: 'installed' }); }),
      } };
      function App() {
        const [state, patch] = React.useState(() => model.initialState(detected));
        return <ProvidersStep {...{state, patch, detected, errors: []}} />;
      }
      createRoot(document.body).render(<App />);
    ` }, write: false, bundle: true, define: { 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch({ headless: true, channel: 'chromium' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.addScriptTag({ content: outputFiles[0].text });
  const card = page.locator('[data-provider="gemini"]');
  const row = card.locator('.setup-account');
  await row.getByText('Questions come to Harbor as forms').waitFor();
  await card.getByPlaceholder('/first').fill('/second');
  assert.doesNotMatch(await row.innerText(), /Questions|Send them/);
  await row.getByText('Check again').click();
  await row.getByText('Send them as forms').click();
  await card.getByPlaceholder('agy', { exact: true }).fill('other.exe');
  assert.doesNotMatch(await row.innerText(), /Questions|Send them/);
  await row.getByText('Check again').click();
  await row.getByText('Send them as forms').waitFor();
  await page.evaluate(async () => { window.finish(); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); });
  assert.match(await row.innerText(), /Send them as forms/);
  assert.equal(await page.evaluate(() => window.reads), 3);
});
