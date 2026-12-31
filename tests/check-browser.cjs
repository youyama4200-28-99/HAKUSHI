const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const {createServer} = require('node:http');
const path = require('node:path');
const {chromium} = require('playwright');

async function solveAndSave(page) {
  await page.locator('#go').click();
  await page.locator('#result').waitFor({timeout: 45000});
  await page.getByRole('button', {name: '検証の内訳を見る'}).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
  assert.equal(file.suggestedFilename(), 'hakushi-result.json');
  return JSON.parse(await readFile(await file.path(), 'utf8'));
}

test('the actual page delivers the same comparison with a Worker and without one', async t => {
  const html = await readFile(path.join(__dirname, '..', 'index.html'));
  const server = createServer((req, res) => {
    if (req.url !== '/HAKUSHI/') return res.writeHead(404).end();
    res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}).end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/HAKUSHI/`;
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const errors = [];
  let reference;

  for (const useWorker of [true, false]) {
    const page = await browser.newPage({reducedMotion: 'reduce', locale: 'ja-JP'});
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      if (route.request().url() === url) return route.continue();
      errors.push(route.request().url());
      return route.abort();
    });
    await page.addInitScript(enabled => {
      window.replies = 0;
      if (!enabled) window.Worker = undefined;
      else window.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', event => {if (event.data.value) window.replies++});
        }
      };
    }, useWorker);
    await page.goto(url);
    await page.locator('#open').click();
    await page.locator('#paste').fill('t,x,y\n0,1,0');
    await page.getByRole('button', {name: '合成の楕円軌道を試す'}).click();
    assert.equal(await page.locator('#paste').inputValue(), 't,x,y\n0,1,0');
    const result = await solveAndSave(page);
    assert.equal(await page.evaluate(() => window.replies), useWorker ? 2 : 0);
    const cmp = result.validation.radiusComparison;
    assert.deepEqual([cmp.insideCount, cmp.outsideCount], [14, 211]);
    assert.equal(cmp.errors[0].overall, result.validation.acceleration);
    assert.equal(cmp.errors.length, result.candidates.length);
    assert.equal(result.accepted, true);
    assert.equal(result.gatePlan, null);
    assert.deepEqual(await page.getByRole('rowheader').allTextContents(), result.candidates.map(c => c.expr));
    if (reference) assert.deepEqual(result, reference);
    reference = result;

    for (const width of [320, 701, 901, 1151, 1440]) {
      await page.setViewportSize({width, height: 840});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await page.getByRole('columnheader').count(), 6);
      const numbersFit = await page.locator('#rank td').evaluateAll(cells => cells.every(td => {
        const range = document.createRange();
        range.selectNodeContents(td.lastChild);
        return range.getClientRects().length === 1 && td.scrollWidth <= td.clientWidth + 1;
      }));
      assert.ok(numbersFit, `numbers wrap or overflow at ${width}px`);
    }

    await page.locator('#reset').click();
    assert.equal(await page.locator('#evidence').isVisible(), false);
    await page.locator('#open').click();
    if (useWorker) {
      // A constant-acceleration training track and a stationary holdout at r = 1.5.
      const lines = ['track,t,x,y'];
      for (let i = 0; i < 97; i++) lines.push([1, i/64, 2 - (i/64)**2/2, 0].join(','));
      for (let i = 0; i < 70; i++) lines.push([2, i/64, 1.5, 0].join(','));
      await page.locator('#paste').fill(lines.join('\n'));
      await page.locator('#import').click();
      const still = await solveAndSave(page);
      assert.equal(still.accepted, false);
      assert.deepEqual(still.validation.radiusComparison.errors[0],
        {overall: 'invalid', inside: 'invalid', outside: null});
      assert.match(await page.locator('#meaning').innerText(), /算出できません/);
      assert.match(await page.locator('#rank').innerText(), /算出不能/);
    } else {
      await page.locator('#file').setInputFiles(path.join(__dirname, '..', 'HAKUSHI-blind.csv'));
      await page.waitForFunction(() => document.getElementById('paste').value.startsWith('track,t,x,y'));
      await page.locator('#import').click();
      const blind = await solveAndSave(page);
      const check = blind.validation.radiusComparison;
      assert.deepEqual([check.insideCount, check.outsideCount], [369, 0]);
      assert.ok(check.errors.every(e => e.inside === e.overall && e.outside === null));
      assert.match(await page.locator('#rank').innerText(), /該当なし/);
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
});
