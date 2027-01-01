const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const app = vm.createContext({});
vm.runInContext(script.split(/^const \$\s*=/m)[0], app);
const {arealExample, measureArealVelocity: measure} = app;

function near(actual, expected, tolerance = 1e-12) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `expected ${expected} ± ${tolerance}, got ${actual}`);
}

test('equal arcs with different clocks follow distinct analytic rates at every interval', () => {
  for (const speeding of [false, true]) {
    const track = arealExample(speeding);
    assert.equal(track.length, 257);
    track.forEach(({t, x, y}, i) => {
      const time = i / 64;
      const angle = speeding ? time ** 2 / 4 : time;
      assert.equal(t, time);
      near(x, Math.cos(angle));
      near(y, Math.sin(angle));
    });
    for (const step of [1, 4, 16]) {
      const result = measure(track, step);
      assert.equal(result.intervals.length, 257 - step);
      const gap = step / 64;
      // The determinant for a unit circle is sin of the angle swept in the interval.
      // For the quadratic clock its angular change is gap times midpoint / 2.
      const expected = Array.from({length: 257 - step}, (_, i) => {
        const midpoint = (i + step / 2) / 64;
        return Math.sin(speeding ? gap * midpoint / 2 : gap) / (2 * gap);
      });
      result.intervals.forEach(({time, rate}, i) => {
        assert.equal(time, (i + step / 2) / 64);
        near(rate, expected[i]);
      });
      const mean = expected.reduce((sum, rate) => sum + rate, 0) / expected.length;
      const deviation = Math.hypot(...expected.map(rate => rate - mean)) / Math.sqrt(expected.length);
      near(result.mean, mean);
      near(result.deviation, deviation);
      if (speeding) {
        assert.ok(result.intervals[0].rate < 0.04);
        assert.ok(result.intervals.slice(1).every(({rate}, i) => rate > result.intervals[i].rate));
        assert.ok(result.intervals.at(-1).rate < result.intervals.at(-1).time / 4);
      } else {
        assert.ok(result.mean < 0.5);
        near(result.deviation, 0);
      }
    }
  }
});

test('use signed endpoint areas, actual elapsed times and population deviation', () => {
  const points = [
    {t: 14, x: 1, y: 0}, {t: 15, x: 0, y: 2},
    {t: 17, x: 4, y: 0}, {t: 18, x: 8, y: 0},
  ];
  const result = measure(points, 1);
  assert.deepEqual(Array.from(result.intervals, p => [p.time, p.rate]), [[0.5, 1], [2, -2], [3.5, 0]]);
  near(result.mean, -1 / 3);
  near(result.deviation, Math.sqrt(14) / 3);
  const reversed = measure(arealExample(false).map(({t, x, y}) => ({t, x, y: -y})), 16);
  assert.ok(reversed.intervals.every(({rate}) => rate < 0));
  near(reversed.mean, -2 * Math.sin(0.25));
  const still = measure(points.map(({t}) => ({t, x: 2, y: 3})), 1);
  assert.ok(still.intervals.every(({rate}) => rate === 0));
  assert.equal(still.mean, 0);
  assert.equal(still.deviation, 0);
});

test('the triangle alone cannot distinguish a counterclockwise three-quarter turn from a clockwise quarter turn', () => {
  const start = {t: 0, x: 1, y: 0}, end = {t: 1, x: 0, y: -1};
  assert.equal(measure([start, end], 1).mean, -0.5);
});

test('the signed average retains a small remainder when larger rates cancel', () => {
  const small = 2 ** -54;
  const points = Array.from({length: 70}, (_, i) => ({t: i / 2, x: 1, y: 0}));
  points[0].y = small;
  points[3].y = 1;
  const result = measure(points, 1);
  assert.equal(result.intervals.length, 69);
  assert.equal(result.mean, -small / 69);
  points.forEach(point => {point.y *= -1;});
  assert.equal(measure(points, 1).mean, small / 69);
});

test('measure the last available interval and retain tiny signed rates', () => {
  const points = Array.from({length: 17}, (_, i) => ({t: 8 + i / 8, x: 1, y: -i / 16}));
  const [{time, rate}] = measure(points, 16).intervals;
  assert.equal(time, 1);
  assert.equal(rate, -0.25);
  assert.equal(measure(points, 16).deviation, 0);

  const small = measure([{t: 0, x: 1, y: 0}, {t: 1, x: 1, y: -2e-200}, {t: 2, x: 1, y: 0}], 1);
  assert.equal(small.intervals[0].rate, -1e-200);
  assert.equal(small.intervals[1].rate, 1e-200);
  assert.equal(small.mean, 0);
  near(small.deviation / 1e-200, 1);
});

test('reject an entire calculation when a point or interval is unusable', () => {
  const points = arealExample(false).slice(0, 17);
  for (const input of [null, {}, [], points.slice(0, 16)]) assert.equal(measure(input, 16), null);
  for (const step of [0, 2, 17, '4', NaN]) assert.equal(measure(points, step), null);
  for (const invalid of [
    null, {t: 2 / 64, x: 1, y: 0}, {t: -1, x: 1, y: 0}, {t: NaN, x: 1, y: 0},
    {t: 3 / 64, x: Infinity, y: 0}, {t: 3 / 64, x: '1', y: 0}, {t: 3 / 64, x: 1},
  ]) {
    // Even a corrupted interior observation must fail when it is not an endpoint.
    assert.equal(measure(points.with(3, invalid), 16), null);
  }
  assert.equal(measure([{t: 0, x: 1e308, y: 0}, {t: 1, x: 0, y: 1e308}], 1), null);
  assert.equal(measure([{t: -1e308, x: 1, y: 0}, {t: 1e308, x: 1, y: 1}], 1), null);
});
