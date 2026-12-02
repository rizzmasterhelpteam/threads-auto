const workflow = 'https://api.github.com/repos/rizzmasterhelpteam/threads-auto/actions/workflows/multi.yml/dispatches';

export default {
  async scheduled(_event, env) {
    if (!env.GITHUB_DISPATCH_TOKEN) throw new Error('Missing GITHUB_DISPATCH_TOKEN.');

    const response = await fetch(workflow, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'threads-auto-scheduler',
      },
      body: JSON.stringify({ ref: 'main', inputs: { account: 'all', mode: 'scheduled' } }),
    });

    if (!response.ok) throw new Error(`GitHub workflow dispatch failed (HTTP ${response.status}).`);
    console.log(`GitHub accepted the Threads workflow dispatch (HTTP ${response.status}).`);
  },
};
