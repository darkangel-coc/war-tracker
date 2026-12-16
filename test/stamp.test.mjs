import test from 'node:test';
import assert from 'node:assert/strict';
import { applyStamp, stripStamps, versionOf } from '../scripts/stamp.mjs';

test('html: css and app.js references get the stamp, others do not', () => {
  const html = '<link href="css/style.css"><script src="js/app.js"></script><a href="data/index.json">';
  assert.equal(
    applyStamp('html', html, 'abcd1234'),
    '<link href="css/style.css?v=abcd1234"><script src="js/app.js?v=abcd1234"></script><a href="data/index.json">',
  );
});

test('js: relative imports get the stamp', () => {
  assert.equal(applyStamp('js', "import { a } from './stats.js';", 'abcd1234'), "import { a } from './stats.js?v=abcd1234';");
});

test('restamping replaces the old stamp instead of stacking', () => {
  const once = applyStamp('js', "import x from './a.js';", '11111111');
  assert.equal(applyStamp('js', once, '22222222'), "import x from './a.js?v=22222222';");
  assert.equal(stripStamps(once), "import x from './a.js';");
});

test('version ignores existing stamps but changes with content', () => {
  const a = versionOf([['f.js', "import x from './a.js?v=11111111';"]]);
  const b = versionOf([['f.js', "import x from './a.js?v=22222222';"]]);
  const c = versionOf([['f.js', "import x from './b.js';"]]);
  assert.equal(a, b);
  assert.notEqual(a, c);
});
