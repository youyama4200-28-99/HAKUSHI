const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const {createServer} = require('node:http');
const path = require('node:path');
const {chromium} = require('playwright');

async function openPage(t) {
  const html = await readFile(path.join(__dirname, '..', 'index.html'));
  const server = createServer((request, response) => {
    if (request.url !== '/HAKUSHI/') return response.writeHead(404).end();
    response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'}).end(html);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => server.close());
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const page = await browser.newPage({reducedMotion: 'reduce', locale: 'ja-JP'});
  const errors = [];
  const url = `http://127.0.0.1:${server.address().port}/HAKUSHI/`;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (route.request().url() === url) return route.continue();
    errors.push(route.request().url());
    return route.abort();
  });
  await page.goto(url);
  t.after(() => assert.deepEqual(errors, []));
  return page;
}

function source(page) {return page.getByLabel('観測する軌道');}
function step(page) {return page.getByLabel('区間の長さ');}

async function expectStats(page, count) {
  await page.locator('#areal-stats').waitFor({state: 'visible', timeout: 5000});
  assert.equal(await page.locator('#areal-count').textContent(), String(count));
  return Promise.all(['mean', 'deviation'].map(async name => {
    const text = await page.locator('#areal-' + name).textContent();
    assert.notEqual(text, '');
    const value = Number(text.replace('−', '-'));
    assert.ok(Number.isFinite(value));
    return value;
  }));
}

async function expectNoStats(page, message) {
  assert.match(await page.locator('#areal-status').innerText(), message);
  assert.equal(await page.locator('#areal-chart').isVisible(), false);
  assert.equal(await page.locator('#areal-stats').isVisible(), false);
  assert.equal(await page.locator('#areal-mean').textContent(), '');
}

async function pasteCSV(page, csv) {
  if (!(await page.locator('#settings').evaluate(details => details.open))) await page.locator('#open').click();
  await page.locator('#paste').fill(csv);
  await page.locator('#import').click();
}

function trackRows(id, count, coordinates) {
  return Array.from({length: count}, (_, i) => {
    const time = i / 64;
    return [id, time, ...coordinates(time, i)].join(',');
  });
}

async function solveAndSave(page) {
  await page.getByRole('button', {name: '法則を探す'}).click();
  await page.locator('#result').waitFor({timeout: 45000});
  await page.getByRole('button', {name: '検証の内訳を見る'}).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#download').click()]);
  assert.equal(file.suggestedFilename(), 'hakushi-result.json');
  return JSON.parse(await readFile(await file.path(), 'utf8'));
}

test('the page opens the lab before searching and plots both clocks at mobile width', async t => {
  const page = await openPage(t);
  await page.setViewportSize({width: 320, height: 780});
  await page.locator('#areal summary').focus();
  await page.keyboard.press('Enter');
  await page.locator('#areal-chart').waitFor({state: 'visible'});
  assert.equal(await page.locator('#areal-training option').count(), 3);
  assert.match(await page.locator('#areal-training').getAttribute('label'), /仮想の星/);
  await source(page).selectOption('steady');
  const [equalMean] = await expectStats(page, 256);
  assert.ok(Math.abs(equalMean - Math.sin(1 / 64) * 32) < 1e-6);
  await step(page).focus();
  await page.keyboard.press('End');
  assert.equal(await step(page).inputValue(), '16');
  const [wideMean] = await expectStats(page, 241);
  assert.ok(Math.abs(wideMean - 2 * Math.sin(0.25)) < 1e-6);
  await source(page).selectOption('speeding');
  const [changingMean, deviation] = await expectStats(page, 241);
  assert.ok(changingMean < wideMean);
  assert.ok(deviation > 0.26);
  assert.match(await page.locator('#areal-example').textContent(), /t\/4/);
  assert.equal(await page.getByRole('button', {name: '法則を探す'}).isEnabled(), true);
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({width, height: 780});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const statsFit = await page.locator('#areal-stats dd').evaluateAll(items =>
      items.every(item => item.clientWidth > 0 && item.scrollWidth <= item.clientWidth + 1));
    assert.ok(statsFit, `numbers overflow at ${width}px`);
  }
  const plottedHeights = await page.locator('#areal-plot').evaluate(canvas => {
    const {width, height} = canvas;
    const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    return [[.27, .34], [.52, .6], [.85, .92]].map(([start, end]) => {
      let painted = 0, sum = 0;
      for (let y = 0; y < height; y++) {
        for (let x = Math.ceil(start * width); x < end * width; x++) {
          const index = 4 * (y * width + x);
          const [red, green, blue, alpha] = pixels.subarray(index, index + 4);
          if (alpha > 128 && red > green + 20 && blue > red + 30) {
            painted++;
            sum += y / height;
          }
        }
      }
      return painted ? sum / painted : null;
    });
  });
  assert.ok(plottedHeights.every(height => height !== null), 'the purple data series must span the plot');
  const [left, middle, right] = plottedHeights;
  assert.ok(left > middle + 0.1 && middle > right + 0.1, 'the data series must rise as time advances');
});

test('training selection excludes a separate holdout and the single-track CSV tail', async t => {
  const page = await openPage(t);
  await page.locator('#areal summary').click();
  const multiple = [
    'track,t,x,y',
    ...trackRows(1, 91, () => [1, 0]),
    ...trackRows(2, 98, time => [Math.cos(time), -Math.sin(time)]),
    ...trackRows(3, 112, time => [2 * Math.cos(2 * time), 2 * Math.sin(2 * time)]),
  ].join('\n');
  await pasteCSV(page, multiple);
  assert.deepEqual(await expectStats(page, 90), [0, 0]);
  assert.match(await page.locator('#areal-training').getAttribute('label'), /CSV/);
  assert.equal(await page.locator('#areal-training option').count(), 2);
  await source(page).selectOption('1');
  await step(page).selectOption('4');
  const [negative] = await expectStats(page, 94);
  assert.ok(Math.abs(negative + 8 * Math.sin(1 / 16)) < 1e-6);
  assert.match(await page.locator('#areal-mean').textContent(), /^−/);
  await page.locator('#open').click();
  await page.locator('#noise').selectOption('0.001');
  assert.equal((await expectStats(page, 94))[0], negative);

  const count = 241, training = Math.floor(count * 0.7);
  const single = ['t,x,y', ...trackRows(1, count, (time, i) =>
    i < training ? [1, 0] : [Math.cos(10 * time), Math.sin(10 * time)]).map(row => row.slice(2))].join('\n');
  await pasteCSV(page, single);
  assert.equal(await source(page).inputValue(), '0');
  assert.equal(await page.locator('#areal-training option').count(), 1);
  assert.deepEqual(await expectStats(page, training - 4), [0, 0]);

  await pasteCSV(page, 't,x,y\n0,1,0');
  assert.match(await page.locator('#formError').innerText(), /70点以上/);
  assert.deepEqual(await expectStats(page, training - 4), [0, 0]);
  await page.locator('#reset').click();
  assert.equal(await page.locator('#areal-training option').count(), 3);
  assert.match(await page.locator('#areal-training').getAttribute('label'), /仮想の星/);
});

test('invalid values and drawing faults clear the lab and leave exploration and saving usable', async t => {
  const page = await openPage(t);
  const csv = ['track,t,x,y',
    ...trackRows(1, 257, time => [1.35 * Math.cos(time), 0.8 * Math.sin(time)]),
    ...trackRows(2, 257, time => [1.7 * Math.cos(time), 0.55 * Math.sin(time)]),
  ].join('\n');
  await pasteCSV(page, csv);
  const baseline = await solveAndSave(page);
  assert.equal(baseline.accepted, true);
  assert.equal(baseline.candidates[0].expr, 'r');
  assert.equal(baseline.format, 'HAKUSHI 2');

  await pasteCSV(page, csv);
  await page.locator('#areal summary').click();
  await expectStats(page, 256);
  await page.evaluate(() => {
    const select = document.getElementById('areal-source');
    for (const value of ['00', 'missing', '9']) select.add(new Option(value, value));
    select.selectedIndex = -1;
    select.dispatchEvent(new Event('change', {bubbles: true}));
  });
  assert.equal(await source(page).inputValue(), '');
  await expectNoStats(page, /計算できません/);
  for (const value of ['00', 'missing', '9']) {
    await source(page).selectOption(value);
    await expectNoStats(page, /計算できません/);
  }
  await source(page).selectOption('0');
  await expectStats(page, 256);
  await page.evaluate(() => {
    const options = document.getElementById('areal-step');
    options.add(new Option('Invalid', '5'));
  });
  await step(page).selectOption('5');
  await expectNoStats(page, /計算できません/);
  await step(page).selectOption('4');
  await expectStats(page, 253);

  await page.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      if (this.id === 'areal-plot' && window.failAreal === 'context') return null;
      return getContext.apply(this, args);
    };
    const stroke = CanvasRenderingContext2D.prototype.stroke;
    CanvasRenderingContext2D.prototype.stroke = function (...args) {
      if (this.canvas.id === 'areal-plot' && window.failAreal === 'stroke') throw Error('drawing failed');
      return stroke.apply(this, args);
    };
    window.failAreal = 'context';
  });
  await source(page).selectOption('steady');
  await expectNoStats(page, /表示できません/);
  await page.evaluate(() => {window.failAreal = 'stroke';});
  await step(page).selectOption('16');
  await expectNoStats(page, /表示できません/);

  assert.deepEqual(await solveAndSave(page), baseline);
  await expectNoStats(page, /表示できません/);
  await page.evaluate(() => {window.failAreal = null;});
  await source(page).selectOption('0');
  await expectStats(page, 241);
  assert.equal(await page.locator('#areal-status').isVisible(), false);
});

test('canvas loss hides existing results until the latest selection can be drawn', async t => {
  const page = await openPage(t);
  await page.locator('#areal summary').click();
  await source(page).selectOption('steady');
  await expectStats(page, 256);

  const canvas = page.locator('#areal-plot');
  const defaultAllowed = await canvas.evaluate(element =>
    element.dispatchEvent(new Event('contextlost', {cancelable: true})));
  assert.equal(defaultAllowed, true);
  await expectNoStats(page, /表示できません/);
  await source(page).selectOption('speeding');
  await step(page).selectOption('16');
  await expectNoStats(page, /表示できません/);
  await canvas.evaluate(element => element.dispatchEvent(new Event('contextrestored')));
  const [, changingDeviation] = await expectStats(page, 241);
  assert.ok(changingDeviation > 0.26);

  const hasLostContext = await canvas.evaluate(element => {
    const prototype = CanvasRenderingContext2D.prototype;
    const isContextLost = prototype.isContextLost;
    prototype.isContextLost = function () {
      if (this.canvas.id === 'areal-plot') return window.arealLossMode === 'lost';
      return isContextLost?.call(this) ?? false;
    };
    const stroke = prototype.stroke;
    prototype.stroke = function (...args) {
      if (this.canvas.id === 'areal-plot') {
        if (window.arealLossMode === 'mid-draw') window.arealLossMode = 'lost';
        if (window.arealLossMode === 'lost') return;
      }
      return stroke.apply(this, args);
    };
    window.arealLossMode = 'lost';
    const context = element.getContext('2d');
    return !!context && context.isContextLost();
  });
  assert.equal(hasLostContext, true);
  await step(page).selectOption('4');
  await expectNoStats(page, /表示できません/);
  await page.evaluate(() => {window.arealLossMode = 'mid-draw';});
  await source(page).selectOption('steady');
  assert.equal(await page.evaluate(() => window.arealLossMode), 'lost');
  await expectNoStats(page, /表示できません/);
  await canvas.evaluate(element => {
    window.arealLossMode = '';
    element.dispatchEvent(new Event('contextrestored'));
  });
  const [mean, deviation] = await expectStats(page, 253);
  assert.ok(Math.abs(mean - 8 * Math.sin(1 / 16)) < 1e-6);
  assert.ok(deviation < 1e-12);
  assert.equal(await page.locator('#areal-status').isVisible(), false);
  assert.equal(await page.getByRole('button', {name: '法則を探す'}).isEnabled(), true);
});
