# Threads Auto

Account 2 trend batches: before each group of three successful root posts, relevant US trend titles can inform three original topic ideas. Titles are refreshed before drafting each post; missing/irrelevant trends use evergreen topics. Replies and failed publications do not advance the batch. No viral-post training is included. Add Actions secret `THREADS_APP_ACCESS_TOKEN` containing a valid Threads app access token from the same Meta app to activate the feed. This is different from the account's user token. Without it, logs explicitly report evergreen fallback. Trend AI requests share the existing live monthly budget. Raw trend feeds are not saved to Git. Meta's Trending Topics feature access may also be required.

Account 2 uses a persisted 6–8 slot daily plan in America/New_York, 08:00–22:00, with two promotion slots and rotating books. GitHub delays may reduce daily totals or extend gaps. Covers are optional `coverUrl` values on approved books; absent covers use text only. Never add interior ebook pages.

Account 2 reserves $0.01 before each live AI request and reconciles reported OpenRouter costs afterward. Failed/unknown-cost calls retain the reservation. It pauses generation at a $2 UTC-calendar-month budget; preview calls are outside this ledger. Set an OpenRouter key spending limit as an independent account-wide safeguard. Weekly insights prefer styles with better engagement per view, retaining 25% exploration; insights/search failures do not prevent normal posting. Public search requires Meta approval to discover other users; a successful empty result is not evidence of approval. Current automatic replies are bounded to recent conversations, so not every historical comment is guaranteed coverage.

A small Node.js bot running on GitHub Actions. Uses `z-ai/glm-5.3-flash` through **only `wafer/us`**, with provider fallbacks disabled. No Hermes, Vercel, database subscription, or npm dependencies needed. Your computer can be offline.

## Finish setup

Multiple accounts: use the **Threads accounts** workflow. `config/accounts.json` registers account numbers with separate brand files, credential names, enable variables and state branches. Account 1 keeps its original settings/history. Account 2 uses `THREADS_ACCESS_TOKEN_2`, `THREADS_USER_ID_2`, `BOT_ENABLED_2`, `config/brand-2.json` and `bot-state-2`.

For account 3 and beyond, add a row with suffix `_3`, its own brand JSON and unique `bot-state-3` branch name; repeat for further accounts. State branches initialize automatically. Never share a state branch between accounts. Each account runs independently; a failure does not cancel the others.

Each brand JSON provides different voice, audience, language, topics, facts and limits. Complete it and set `configured=true` before enabling that account's Actions variable. Account 2 defaults to paused when `BOT_ENABLED_2` is absent. The same OpenRouter key is reused.

Manual runs take an account number or `all`, and mode `preview`, `live` or `test`. Test requires a single account with a matching numeric ID and publishes exactly `hi how is your day today`, without AI or finished brand instructions; saved history prevents repeating it. Scheduled and manual AI live runs require that account's enable flag. The older Threads bot workflow is manual-only to prevent duplicate schedules.

1. Edit [`config/brand.json`](config/brand.json) in GitHub: enter your real brand, audience, topics, verified facts and optional website. Set `configured` to `true`. The bot refuses to generate with the example configuration. Only use claims you can support. You can reduce the daily caps or increase `minimumPostMinutes`.
2. In [OpenRouter](https://openrouter.ai/settings/keys), create a dedicated API key with a small credit limit, for example $1 initially. Ensure your provider/privacy settings allow Wafer. This is a paid model; routing is locked to Wafer US and fails if it cannot serve the request. No automatic switch to a different provider.
3. In [Meta for Developers](https://developers.facebook.com/apps/), create an app with the **Threads use case**, authorize your Threads account, and obtain a **long-lived Threads user access token**. Request `threads_basic`, `threads_content_publish`, `threads_read_replies`, and `threads_manage_replies`. For your own account in development mode, configure/accept the appropriate tester invitation in Meta/Threads. Other users may require app review. Use the [official Meta setup collection](https://www.postman.com/meta/threads/documentation/dht3nzz/threads-api) and [Threads documentation](https://developers.facebook.com/docs/threads). An OpenRouter key cannot authorize Threads.
4. Open [repository Actions secrets](https://github.com/rizzmasterhelpteam/threads-auto/settings/secrets/actions) and add **repository secrets**:
   - `OPENROUTER_API_KEY`
   - `THREADS_ACCESS_TOKEN`
5. Open **Actions → Threads bot → Run workflow**, select `preview`, and run it. Download the `threads-preview` artifact to review the generated text. Preview reads your account and uses paid AI calls, but never posts or updates publishing state. If there are no unanswered comments, it produces no reply drafts. Failures appear in the run logs without credentials or upstream response payloads.
6. In [repository Actions variables](https://github.com/rizzmasterhelpteam/threads-auto/settings/variables/actions), create `BOT_ENABLED` with value `true`. Optionally add `THREADS_USER_ID` to enforce a specific account ID. Run the workflow manually with `live` once. Scheduled runs then occur at UTC minutes **07, 22, 37, 52** each hour. To pause, change `BOT_ENABLED` to `false` (wait for any already running job to finish).

For GitHub's built-in timer, no personal access token is needed. The workflow uses its own `GITHUB_TOKEN` with contents write access to checkpoint state. Repository/org policies or branch protection must permit workflow writes to `bot-state`.

## Hosted scheduler

The Cloudflare Worker in `scheduler/` sends a workflow dispatch every 15 minutes. The `scheduled` mode honors each account's enable flag, planned posting window, spacing and caps. Threads and OpenRouter credentials stay in GitHub Actions.

1. Sign in to Cloudflare with `npx wrangler login`. Create a fine-grained GitHub token restricted to this repository with **Actions: Read and write**. Set an expiration and store the token only as the Worker's secret.
2. From the repository root, run `npx wrangler secret put GITHUB_DISPATCH_TOKEN --config scheduler/wrangler.toml` and enter the token when prompted. Then run `npx wrangler deploy --config scheduler/wrangler.toml`.
3. Check that **Threads accounts** receives a successful `workflow_dispatch` from the Worker. Then set the repository Actions variable `THREADS_EXTERNAL_SCHEDULER=true` to skip the original GitHub cron. Remove that variable or set it to `false` to switch back to GitHub cron if the Worker is paused.

## What each run does

- Verifies the token's Threads account and reads its most recent posts.
- Generates at most one new post, respecting at least 15 minutes between posts and a rolling 24-hour cap of 96 bot posts.
- Reads conversations under the latest 10 root posts. Generates at most one reply per run, only to an actual unanswered comment from another account, up to 96 replies per rolling day. Checks up to 3 pages per conversation and at most 5 AI reply candidates per run. It does not search other people's posts or send unsolicited promotional replies.
- Uses your brand facts and recent writing as context, rejects overlong drafts, exact repeats and links outside your website domain. AI can still make mistakes; review initial previews and monitor live output.
- Persists post IDs, reply target IDs and recent text on the `bot-state` branch. That branch is **public in a public repository**. Raw incoming comments and API credentials are never saved to it. Never delete/reset this state casually; it prevents repeat replies.

Long threads, older posts, and comments outside the configured window may not be covered. Manual replies outside this bot are not tracked as handled. Reduce posting frequency if you prefer fewer daily posts; 15 minutes can produce up to 96 posts/day. GitHub schedules are approximate, can be delayed/dropped, and are disabled after 60 days of inactivity in public repositories. GitHub Actions usage/billing is separate from OpenRouter and depends on repository visibility and your plan. See [GitHub schedule documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).

## Token maintenance and costs

Threads tokens expire. Check your token's expiry in Meta's debugger and renew/refresh it **before expiry**, then replace the `THREADS_ACCESS_TOKEN` repository secret. This project does not store tokens in Git or refresh them automatically. Long-lived tokens are typically valid for 60 days; use Meta's actual expiry for your token. If authorization is revoked or a token expires, runs fail until you replace it.

Each generated post/reply uses one OpenRouter request. Skipped reply candidates can also consume a request. Pricing varies with provider pricing, input length, output, and reasoning; there is no fixed monthly charge for this bot. Wafer-only settings in `src/core.mjs` are deliberate. The bot disables reasoning and requests up to 1,024 output tokens; if that combination is unsupported by the provider it fails rather than silently changing providers. Set the dedicated OpenRouter key's spend cap to enforce your budget.

## Uncertain publishing outcomes

Before calling Threads publish, the bot pushes a `pending` record to the state branch. If publishing times out or a later checkpoint fails, subsequent runs stop. This favors stopping over duplicate publishing; it is not an exactly-once guarantee from Meta.

1. Pause with `BOT_ENABLED=false` and wait for active runs to finish.
2. Inspect `state.json` on `bot-state`, then check your Threads profile/conversation and container status using Meta's tools.
3. If published, add an entry to `posts` or `replies` with the actual published `id`, `text`, ISO `timestamp`, and (for a reply) `targetId`. If confirmed not published, no history entry is needed.
4. Remove `pending`, commit the correction on `bot-state`, then re-enable. Never clear pending without checking the outcome.

## Local development

Node.js 22 or newer. Copy `.env.example` to `.env` and supply credentials locally; `.env` is ignored by Git. Finish brand configuration first.

```powershell
node --env-file=.env src/bot.mjs --offline
# Offline preview uses OpenRouter only; no Threads reads or writes.
node --env-file=.env src/bot.mjs
# Connected preview reads Threads and writes preview.json, but never publishes.
npm test
```

Use GitHub for live runs so publishing state has durable checkpoints. Local live runs require a valid `.state/state.json`; do not mix a separate local state with GitHub's live scheduler.
