// Timer Worker: asks GitHub to start the "Fetch war data" workflow.
// Secret: GITHUB_TOKEN, a fine-grained token for this one repo with "Actions: Read and write" only.

export async function triggerWorkflow(env, fetchImpl = fetch) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.WORKFLOW_FILE}/dispatches`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'war-tracker-timer',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  // GitHub answers 204 No Content when the run was queued.
  if (res.status !== 204) {
    const body = await res.text().catch(() => '');
    throw new Error(`GitHub refused the trigger: ${res.status} ${body.slice(0, 200)}`);
  }
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(triggerWorkflow(env));
  },
};
