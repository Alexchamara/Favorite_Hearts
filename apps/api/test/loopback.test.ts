import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withLoopbackTwins } from '../src/lib/loopback.ts';

test('development trusts each loopback origin under both names, and leaves real domains alone', () => {
  assert.deepEqual(withLoopbackTwins(['http://localhost:4321', 'http://127.0.0.1:5173', 'https://favoritehearts.com']), [
    'http://localhost:4321',
    'http://127.0.0.1:5173',
    'https://favoritehearts.com',
    'http://127.0.0.1:4321',
    'http://localhost:5173',
  ]);
  assert.deepEqual(withLoopbackTwins(['http://localhost:4321', 'http://127.0.0.1:4321']), ['http://localhost:4321', 'http://127.0.0.1:4321']);
});
