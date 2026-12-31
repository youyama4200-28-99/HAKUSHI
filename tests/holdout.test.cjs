const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Exercise the same inline math as the page, without needing a browser or a second build.
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
function lab() {
  const context = vm.createContext({});
  vm.runInContext(script.split(/^const \$\s*=/m)[0], context);
  return context;
}
function near(actual, expected, tolerance = 1e-12) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `expected ${expected} ± ${tolerance}, got ${actual}`);
}

test('include both endpoints, normalize each group separately and preserve model order', () => {
  const rows = [{r: 0.5, a: 1}, {r: 1, a: 2}, {r: 1.25, a: 5}, {r: 2, a: 4}, {r: 3, a: 3}];
  const models = [{f: r => 2*r}, {f: () => 1}];
  const cmp = lab().compareHoldoutByRadius(models, rows, 1, 2);
  assert.deepEqual([cmp.minRadius, cmp.maxRadius, cmp.insideCount, cmp.outsideCount], [1, 2, 3, 2]);
  const [first, second] = cmp.errors;
  near(first.inside, Math.sqrt(6.25/45));
  near(first.outside, Math.sqrt(9/10));
  near(first.overall, Math.sqrt(15.25/55));
  near(second.inside, Math.sqrt(26/45));
  near(second.outside, Math.sqrt(4/10));
  near(second.overall, Math.sqrt(30/55));
});

test('no points, zero denominator, nonfinite prediction and a finite signed residual differ', () => {
  const {compareHoldoutByRadius: compare} = lab();
  const models = [{f: r => r}, {f: r => r < 1 ? NaN : r}];
  const rows = [{r: 0.5, a: 0.5}, {r: 1, a: -1}];
  const mixed = compare(models, rows, 1, 2);
  assert.equal(mixed.errors[0].outside, 0);
  assert.equal(mixed.errors[1].inside, 2);
  assert.equal(mixed.errors[1].outside, Infinity);
  assert.equal(mixed.errors[1].overall, Infinity);
  const zero = compare(models, [{r: 1, a: 0}], 1, 2);
  assert.equal(zero.errors[0].inside, Infinity);
  assert.equal(zero.errors[0].outside, null);
  const outside = compare(models, rows, 2, 3);
  assert.equal(outside.errors[0].inside, null);
  assert.equal(outside.errors[0].outside, outside.errors[0].overall);
});

test('a finite ratio survives overflow or underflow of intermediate squares', () => {
  const {compareHoldoutByRadius: compare, relativeRMSE} = lab();
  for (const [prediction, observed, expected] of [
    [1e200, 2, 5e199],
    [1e-200, 2e-200, 0.5],
    [0, 1e-200, 1],
    [-Number.MAX_VALUE, Number.MAX_VALUE, 2]
  ]) {
    const model = {f: () => prediction};
    const rows = [{r: 1, a: observed}, {r: 3, a: observed}];
    const [error] = compare([model], rows, 1, 2).errors;
    for (const group of ['overall', 'inside', 'outside']) near(error[group] / expected, 1);
  }
  // Four residuals of size m have norm 2m. Dividing each by 2 first would erase them.
  const m = Number.MIN_VALUE;
  assert.equal(relativeRMSE([2, m, m, m, m], [2, 0, 0, 0, 0]), m);
});

test('the demo uses analytic ellipses and holds back the wider orbit', () => {
  const app = lab();
  const data = app.loadCSV(app.exampleCSV());
  assert.equal(data.source, 'csv');
  assert.equal(data.tracks.length, 1);
  for (const [track, a, b] of [[data.tracks[0], 1.35, 1.15], [data.test, 2.4, 0.55]]) {
    assert.equal(track.length, 257);
    track.forEach(({x, y, t}, i) => {
      near(t, i/64);
      near(x, a*Math.cos(t));
      near(y, b*Math.sin(t));
    });
  }
  const sample = app.observations(data);
  const engine = app.isolated();
  const fit = engine({op: 'fit', rows: sample.rows, isSim: false});
  assert.equal(fit.models[0].expr, 'r');
  assert.equal(fit.plan, null);
  const result = engine({op: 'check', test: data.test, noise: 0});
  const cmp = result.radiusComparison;
  assert.equal(cmp.errors.length, fit.models.length);
  assert.deepEqual([cmp.insideCount, cmp.outsideCount], [14, 211]);
  assert.equal(cmp.errors[0].overall, result.accelError);
  near(cmp.errors[0].overall, 0, 1e-9);
  assert.ok(cmp.errors.some(e => e.inside < 0.001 && e.outside > 0.02));
  assert.equal(result.ok, true);
});

test('validation neither refits nor reorders even when a lower candidate is better', () => {
  const app = lab();
  const training = [{r: 1, a: 1}, {r: 1.5, a: 1.5}];
  let calls = 0;
  app.discover = rows => {
    assert.equal(rows, training);
    calls++;
    // The last candidate is omitted. Printed expressions cannot reconstruct these values.
    return {identifiable: true, count: 9, models: Array.from({length: 9}, (_, i) => ({
      f: r => [1, 2.25, 1.0000004][i%3]*r, expr: i%3===1 ? '2.25·r' : 'r', err: 0, cost: 1
    }))};
  };
  const engine = app.isolated();
  const fit = engine({op: 'fit', rows: training, isSim: false});
  assert.equal(fit.models.length, 8);
  // x'' = −ω²x, y'' = −ω²y. At ω=1.5 the first candidate misses by 5/9.
  const test = Array.from({length: 257}, (_, i) => ({
    t: i/64, x: 2*Math.cos(1.5*i/64), y: 0.8*Math.sin(1.5*i/64)
  }));
  const result = engine({op: 'check', test, noise: 0});
  const {errors, minRadius, maxRadius} = result.radiusComparison;
  assert.equal(calls, 1);
  assert.equal(errors.length, 8);
  assert.deepEqual([minRadius, maxRadius], [1, 1.5]);
  assert.equal(result.ok, false);
  near(result.accelError, 5/9, 1e-9);
  for (const group of ['overall', 'inside', 'outside']) {
    near(errors[0][group], 5/9, 1e-9);
    near(errors[1][group], 0, 1e-9);
    near(errors[2][group], 1-1.0000004/2.25, 1e-9);
  }
});
