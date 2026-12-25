// "Taken today" and "Taken yesterday" follow the calendar on the person's wall, not blocks of 24 hours.
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { relativeCaptureAge } from '../public/js/format.mjs';

const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute);
const age = (now, taken) => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now });
  return relativeCaptureAge({ state: 'rendered', capturedAt: taken.toISOString() });
};
afterEach(() => mock.timers.reset());

test('a screenshot from this morning was taken today, however late it is', () => {
  assert.equal(age(at(24, 23, 50), at(24, 0, 10)), 'Taken today');
  assert.equal(age(at(24, 21, 30), at(24, 8, 30)), 'Taken today');
});

test('a screenshot from the day before was taken yesterday, whatever the hour', () => {
  assert.equal(age(at(24, 0, 10), at(23, 23, 50)), 'Taken yesterday');
  assert.equal(age(at(24, 21, 30), at(23, 9)), 'Taken yesterday');
  assert.equal(age(at(24, 21, 30), at(22, 9)), 'Taken 2 days ago');
});
