import assert from 'node:assert/strict';
import { test } from 'node:test';
import { windowSize } from '../src/window';

test('the window fits the work area but keeps the supported width', () => {
  assert.deepEqual(windowSize({ width: 1920, height: 1040 }), { width: 1440, height: 900, minWidth: 1280, minHeight: 720 });
  assert.deepEqual(windowSize({ width: 1366, height: 672 }), { width: 1366, height: 672, minWidth: 1280, minHeight: 672 });
  assert.deepEqual(windowSize({ width: 1024, height: 743 }), { width: 1280, height: 743, minWidth: 1280, minHeight: 720 });
});
