import test from 'node:test';
import assert from 'node:assert/strict';
import { triggerWorkflow } from '../worker/src/index.js';

const env = { GITHUB_REPO: 'darkangel-coc/war-tracker', WORKFLOW_FILE: 'fetch.yml', GITHUB_TOKEN: 'secret-token' };

test('posts a workflow_dispatch for main with the token', async () => {
  let seen;
  await triggerWorkflow(env, async (url, init) => { seen = { url, init }; return new Response(null, { status: 204 }); });
  assert.equal(seen.url, 'https://api.github.com/repos/darkangel-coc/war-tracker/actions/workflows/fetch.yml/dispatches');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers.Authorization, 'Bearer secret-token');
  assert.deepEqual(JSON.parse(seen.init.body), { ref: 'main' });
});

test('throws with the status when GitHub refuses', async () => {
  await assert.rejects(
    triggerWorkflow(env, async () => new Response('Bad credentials', { status: 401 })),
    /401 Bad credentials/,
  );
});
