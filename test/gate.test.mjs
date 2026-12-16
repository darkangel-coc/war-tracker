import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTag, isClanMember } from '../js/gate.js';

const members = [{ tag: '#RJVYJYGY' }, { tag: '#2J9R2R2PP' }];

test('normalizeTag handles case, hash, spaces and letter O', () => {
  assert.equal(normalizeTag(' rjvyjygy '), '#RJVYJYGY');
  assert.equal(normalizeTag('#2j9r2r2pp'), '#2J9R2R2PP');
  assert.equal(normalizeTag('#OABC'), '#0ABC');
  assert.equal(normalizeTag(''), '');
});

test('isClanMember', () => {
  assert.equal(isClanMember('rjvyjygy', members), true);
  assert.equal(isClanMember('#NOPE', members), false);
  assert.equal(isClanMember('', members), false);
  assert.equal(isClanMember('#', members), false);
});
