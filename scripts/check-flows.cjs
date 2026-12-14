
const { chromium } = require('playwright-core');
const fs = require('fs');
const base = process.argv[2] || 'http://127.0.0.1:4173';
const shots = process.argv[3] || './flow-shots';
fs.mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

async function check(name, fn) {
  try { await fn(); results.push('PASS ' + name); }
  catch (e) { results.push('FAIL ' + name + ': ' + String(e.message).split('\n')[0]); }
}

async function run(kind) {
  const browser = await chromium.launch({ executablePath: '/usr/local/bin/chromium', args: ['--no-sandbox'] });
  const ctx = kind === 'phone'
    ? await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' })
    : await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const app = page.locator('.device');
  const tap = async (loc) => (kind === 'phone' ? loc.tap() : loc.click());
  const see = (text, timeout = 4000) => app.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout });
  const gone = (text, timeout = 4000) => app.getByText(text, { exact: false }).first().waitFor({ state: 'hidden', timeout });
  const go = async (s) => { await page.goto(base + '/?s=' + s); };
  const shot = (n) => page.screenshot({ path: shots + '/' + kind + '-' + n + '.png' });
  const logIn = () => app.getByRole('button', { name: 'Have an account? Log in' });
  const locked = async () => { await see('Welcome back'); await see('@ana'); };

  await check(kind + ' New: splash > welcome > opening > home', async () => {
    await go('new');
    await app.locator('.splash').waitFor({ state: 'visible', timeout: 4000 });
    await shot('new-1-splash');
    await see('Have an account?');
    await sleep(700); await shot('new-2-welcome');
    await tap(app.getByRole('button', { name: 'Get started' }));
    await see('Opening your wallet');
    await sleep(500); await shot('new-3-opening');
    await see('Home', 5000); await see('Placeholder');
    await shot('new-4-home');
  });

  await check(kind + ' Log in: sheet, close back to welcome, then passkey > opening > home', async () => {
    await go('login');
    await see('Have an account?');
    await sleep(600);
    await tap(logIn());
    await see('Use Selected Passkey');
    await sleep(700); await shot('login-1-sheet');
    await tap(app.getByRole('button', { name: 'Close' }));
    await gone('Use Selected Passkey');
    await see('Have an account?');
    await tap(logIn());
    await see('Use Selected Passkey');
    await sleep(600);
    await tap(app.getByRole('button', { name: 'Use Selected Passkey' }));
    await sleep(500); await shot('login-2-verifying');
    await see('Opening your wallet', 4000);
    await see('Home', 5000);
  });

  await check(kind + ' No passkey: cant find > try again > sheet > use passkey > home', async () => {
    await go('no-passkey');
    await see('Have an account?');
    await sleep(600);
    await tap(logIn());
    await see("Can't find your passkey?");
    await sleep(700); await shot('nopasskey-1-sheet');
    await tap(app.getByRole('button', { name: 'Try again' }));
    await see('Use Selected Passkey');
    await gone("Can't find your passkey?");
    await sleep(700); await shot('nopasskey-2-ios-sheet');
    await tap(app.getByRole('button', { name: 'Use Selected Passkey' }));
    await see('Opening your wallet', 4000);
    await see('Home', 5000);
  });

  await check(kind + ' No passkey: cant find > Get started > opening > home', async () => {
    await go('no-passkey');
    await see('Have an account?');
    await sleep(600);
    await tap(logIn());
    await see("Can't find your passkey?");
    await sleep(600);
    await tap(app.getByRole('button', { name: 'New to zk.money? Get started' }));
    await see('Opening your wallet');
    await see('Home', 5000);
  });

  await check(kind + ' No passkey: dismiss sheet by tapping the dim', async () => {
    await go('no-passkey');
    await see('Have an account?');
    await sleep(600);
    await tap(logIn());
    await see("Can't find your passkey?");
    await sleep(600);
    const box = await app.boundingBox();
    const sheet = await app.locator('.np-sheet').boundingBox();
    const y = box.y + 60 + (sheet.y - box.y - 60) / 2;
    if (kind === 'phone') await page.touchscreen.tap(box.x + box.width / 2, y);
    else await page.mouse.click(box.x + box.width / 2, y);
    await gone("Can't find your passkey?");
  });

  await check(kind + ' Returning: locked > Unlock app > Face ID > opening > home', async () => {
    await go('returning');
    await locked();
    await sleep(700); await shot('returning-1-locked');
    await tap(app.getByRole('button', { name: 'Unlock app' }));
    await see('Face ID');
    await sleep(500); await shot('returning-2-faceid');
    await see('Opening your wallet', 4000);
    await see('Home', 5000);
  });

  await check(kind + ' Returning: Use passkey instead > close > use passkey > home', async () => {
    await go('returning');
    await locked();
    await sleep(600);
    await tap(app.getByRole('button', { name: 'Use passkey instead' }));
    await see('Use Selected Passkey');
    await sleep(600); await shot('returning-3-sheet');
    await tap(app.getByRole('button', { name: 'Close' }));
    await gone('Use Selected Passkey');
    await locked();
    await tap(app.getByRole('button', { name: 'Use passkey instead' }));
    await see('Use Selected Passkey');
    await sleep(600);
    await tap(app.getByRole('button', { name: 'Use Selected Passkey' }));
    await see('Opening your wallet', 4000);
    await see('Home', 5000);
  });

  if (kind === 'desktop') {
    await check('desktop picker + Restart', async () => {
      await page.goto(base + '/');
      await page.getByRole('radio', { name: /Returning/ }).click();
      await locked();
      if (!page.url().includes('s=returning')) throw new Error('url not updated');
      await tap(app.getByRole('button', { name: 'Unlock app' }));
      await see('Opening your wallet', 4000);
      await page.getByRole('button', { name: 'Restart' }).click();
      await locked();
      await page.getByRole('radio', { name: /^Log in with no passkey/ }).click();
      await see('Have an account?');
    });
    await check('desktop small window scales phone to fit', async () => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(base + '/?s=new');
      await sleep(2500);
      const b = await page.locator('.phone').boundingBox();
      if (b.height > 720 || b.y < 0) throw new Error('phone does not fit: ' + JSON.stringify(b));
      await shot('small-window');
    });
  } else {
    await check('phone landing picker + long-press test controls + Restart', async () => {
      await page.goto(base + '/');
      await page.getByText('Pick a scenario to start.').waitFor({ timeout: 4000 });
      await shot('landing');
      await page.getByRole('radio', { name: /Returning/ }).tap();
      await locked();
      await sleep(500); await shot('fullscreen-locked');
      await page.mouse.move(195, 20); await page.mouse.down(); await sleep(900); await page.mouse.up();
      await page.getByText('Test controls').waitFor({ timeout: 3000 });
      await shot('test-controls');
      await page.getByRole('button', { name: 'Restart' }).tap();
      await page.getByText('Test controls').waitFor({ state: 'hidden', timeout: 3000 });
      await locked();
    });
    await check('phone fills the screen', async () => {
      const b = await page.locator('.device').boundingBox();
      if (Math.abs(b.width - 390) > 1 || Math.abs(b.height - 844) > 1) throw new Error(JSON.stringify(b));
    });
  }
  if (errors.length) results.push('CONSOLE ERRORS (' + kind + '): ' + errors.slice(0, 5).join(' | '));
  await browser.close();
}

(async () => {
  await run('desktop');
  await run('phone');
  console.log(results.join('\n'));
  if (results.some((r) => r.startsWith('FAIL') || r.startsWith('CONSOLE'))) process.exit(1);
})();
