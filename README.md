# Comp Builder

Team composition optimizer for a fixed group of League of Legends players.
It combines personal champion/role records with a current-patch role-meta prior,
role comfort, and available draft matchup evidence. Mastery and role-game filters
control eligibility. The optimizer and manual picker use the same complete pool,
including low-sample picks with role support. Unsupported roles require the
shared **Allow unproven roles** opt-in, which defaults off.

Shared matches already contribute to personal records. Additional champion-pair
and player-pair win-rate bonuses are excluded from production scoring to avoid
counting that team success repeatedly; the old bonuses remain offline comparisons.

The exact weights, shrinkage constants, and every adjustment term are
documented in [SCORING.md](SCORING.md).

A **Team profile** panel also reads the comp's shape — damage mix
(physical/magic/true), frontline, and crowd control — from per-champion
combat averages over the cached matches (`compute_profiles.py`). It's
advisory only and never feeds the composition score.

Default recommendations require ten personal games in the role or qualifying
role-meta coverage (100 games and 10% role share). Mastery and role-game ranges
still apply. Experimental roles remain available through the explicit opt-in;
manual picks and the optimizer always share the same eligibility rules.

**[Open the app](https://dixob.github.io/comp-builder/)** — pick who plays
which role and let it optimize the champions, or let it optimize the full
role assignment.

In Draft mode (bans and enemy picks entered by hand, or streamed live from
champ select by `lcu_bridge.py`) the composition score becomes a ticker: the
number animates on every draft event, a delta chip attributes each move to
what caused it ("▼ −6.9 pts · Aurora banned"), and a sparkline tracks the whole
draft — hover a dot for the event behind it. Each enemy pick also gets a
**Best answers** row: eligible replacements ranked by the full composition
score when all five picks are set, or by slot score while the draft is incomplete.
Matchup win rates and sample sizes remain visible; tapping an answer locks it in.

## Shared availability

Open **Schedule** to see a single shared month calendar and today's available
players. Pick your roster name, then tap a date: **Available → Unavailable → Not
answered**. Each response applies to the full **8–11 PM Eastern** slot, including
daylight-saving changes. Calendar panels show the number free (for example,
**5 free**) and turn green at five or more. Your marked dates show **✓ You** or
**✕ You**. With no name selected, tapping only inspects the group.

Changes save automatically to a separate Cloudflare Durable Object; other open
schedules refresh every ten seconds. The selected date's player list distinguishes
**✓ Available**, **✕ Unavailable**, and **Not answered**. Blank dates and legacy
weekly response metadata never imply that someone is unavailable. Custom and
partial times are not accepted. Previous/next month controls change the calendar.

The scheduler remembers your identity on your device; the shared play window uses Eastern Time. Dated UTC
intervals preserve times across zones and daylight-saving changes. A missing response is
distinct from an entered response. Local recovery of unsaved edits,
and explicit conflict resolution protect edits when a connection fails or two
devices update the same player.

This is a trusted-group name picker, not authentication: anyone with the app link
can view the schedule and select a roster name. Do not put private calendar
details in it. `/schedule` only accepts registered roster identities and bounded
half-hour intervals; it never accepts or exposes Riot credentials.

Deploy the worker with the `SCHEDULE` binding and `v3` SQLite migration before
publishing the frontend. No seed replacement is needed. The storage retains a
bounded window (six weeks back through fourteen weeks ahead) on each player's
next update. Scheduler data is separate from match-history seeds and refreshes.

## Refreshing the data

```
cp config.example.json config.json   # add your Riot API key + accounts
python3 fetch_data.py                # player history, profiles and leaderboard (requires Node.js)
python3 fetch_meta.py                # current-patch meta win rates
```

Commit the regenerated `data/*.json` and push. `config.json` is gitignored —
never commit an API key.

## Live mode (Cloudflare Worker)

The site can instead load from a free-tier Cloudflare Worker that refreshes
incrementally — a **Refresh** button appears in the header and resumes
persisted match discovery and ingestion. A single Durable Object owns the
history; pending work continues in bounded batches, including background
alarms. Player-history sweeps start every 15 minutes and queue the whole roster
before processing bounded batches. KV snapshots publish only when roster, stats,
configuration, or meta content changes; scan progress and refresh-only timestamps
remain in the Durable Object. Per-key publication fingerprints survive restarts,
and failed publications retry without rewriting successful keys. OP.GG meta and Data Dragon names refresh on a daily cron. The static
`data/*.json` files remain the fallback whenever the worker is unreachable.

One-time deploy (needs a Riot **Personal** API key — dev keys expire daily):

```
cd worker
npx wrangler login
npx wrangler kv namespace create KV        # paste the printed id into wrangler.toml
npx wrangler secret put RIOT_API_KEY
npx wrangler secret put ADMIN_TOKEN        # any random string; guards /seed
npx wrangler deploy                        # prints your workers.dev URL
```

Then seed it from the local data and point the front-end at it:

```
python3 build_seed.py
curl -X POST "https://<your-worker>.workers.dev/seed" \
     -H "x-admin-token: <ADMIN_TOKEN>" --data-binary @worker/seed_state.json
```

Set `WORKER_URL` in `index.html` to the worker URL, commit, push. Re-seed
the same way if you ever change the roster or want to reset state.

## Scoring and validation

The headline is a **composition score out of 100**, not a calibrated win
probability. Current tuning uses a 10-game Emerald+ role prior and no additive
shared-win synergy bonus. Mastery gates familiarity rather than adding score points;
role comfort is shrunk for small samples. The relative grade compares eligible
single-pick alternatives for the same squad and roles; evidence strength is
shown separately. These labels do not establish a probability of winning.
See [SCORING.md](SCORING.md) for formulas and [SCORING_REVIEW.md](SCORING_REVIEW.md)
for the historical audit.

The **Games in role** range counts this player's games on the champion in the
assigned role, within the selected queue view. Both bounds are hard filters.
Cards explain the role sample, prior and score adjustments. The optimizer
searches all eligible manual picks with the same filters and draft constraints.

With the **League bridge running**, complete live drafts automatically save
pregame scores to Cloudflare for evaluation, even when the website is closed.
The worker calculates scores from actual client picks and its published player
snapshot using the same scoring source as the website. Background collection
uses fixed defaults (current-season ranked flex history, standard role weighting), independent
of browser preferences. There are no recording buttons or browser uploads.
The worker collects matching Riot results afterward. Games without a pregame
capture are not reconstructed after the fact.

Developers can download the collection with `python3 scripts/export_evaluation.py`
using the existing admin token. Freeze a queue-specific evaluation plan before
outcomes; see [EVALUATION.md](EVALUATION.md). Collection does not itself establish
an accuracy gain.

The offline tools compare recorded scores and can fit a small regularized model
on earlier outcomes, with separate validation and untouched test periods.
Missing features and incomplete history remain visible. Fitted weights are not
automatically installed in the app. See [EVALUATION.md](EVALUATION.md) for the
plan, matching rules, readiness requirements and CLI.

## Reliable live history

The `StateHub` Durable Object is the sole owner of live roster state. Refresh,
seed and scheduled meta updates are serialized there; KV supplies published
snapshots. The first access backs up the legacy state privately before adopting
it. Do not update the KV `state` key directly after this migration.

Refresh persists pending IDs and per-player discovery progress. It retrieves
pages across the configured window, resumes after failures, and reports when
more work remains. Only verified season records appear while raw match
records are reconstructed; a missing Riot response is not silently treated as
a completed migration.

New local seeds include compact match records and the queue/window policy.
Local fetching, seed rebuilding and combat profiles use NA ranked flex (440)
from the 2026 ranked reset on January 8 at noon Pacific. Matches shorter than
five minutes are excluded. The Worker
recounts stored events on migration. Update the season cutoff and policy ID in
the Worker, Python history policy and frontend when Riot opens the next ranked year.
The checked-in fallback contains 375 qualifying five-stack scoreboards. Its
coverage is labeled incomplete. The leaderboard has a separately dated snapshot of Ranked Flex games where the player and at least two other roster members were on the same team. A normal local fetch regenerates the fallback
from eligible matches across all party sizes.
Rebuild seeds with `python3 build_seed.py`; the large
`worker/seed_state.json` artifact is gitignored.

The worker's new Durable Object migration must be deployed together with its
updated configuration. Keep a private backup before replacing any production
seed. A deployment/reseed is separate from running the tests below.

## Shared background scoring

`python3 scripts/build_worker_scoring.py` generates the static worker scorer from
`index.html`. Run it after scoring changes. Wrangler's build hook checks that the
generated file is current; parity tests compare browser and worker outputs.
No runtime code downloads or `eval` are used.

## Checks

```sh
node --test tests/*.test.mjs
python3 -m unittest discover -s tests -p 'test_*.py'
python3 -m py_compile history_policy.py fetch_data.py build_seed.py compute_profiles.py scripts/evaluate_predictions.py scripts/validate_scoring_models.py
```

Tests use recorded Riot/OP.GG examples and mocked transport/storage. They
verify implementation behavior; they do not establish improved predictive
accuracy. That requires pregame records and later observed outcomes.

### Duo ratings

Open `?page=duos` and select a rating to see its points and sample sizes. Win rate
covers Ranked Flex games played together in those exact roles.
Performance uses shared five-stack scoreboards. Both partners count equally.
The individual Leaderboard and Duos reuse the same role and champion percentile
calculations in `static/role-performance.mjs`. For a metric with n observations
on that champion and role, the champion percentile gets weight n/(n+30).
The remaining weight goes to the role percentile. Duos swap the individual
Leaderboard’s KDA and damage/min weights. They use 40% KDA and 30% damage/min
for bot and mid, 20% and 25% for jungle, and 15% and 35% for support.
More games together break ties in displayed ratings. Equal game counts
and ratings share a rank. The duo average includes
ten neutral games worth 50 points each.

The weights are normalized to 100 points. Without timelines the relative
weights are 60 for win rate and 35 for performance. With timelines they are
40 for win rate, 15 for performance, 15 for combined gold lead at 15 minutes,
5 for XP lead, 10 for team kills involving both partners and 10 for team
epic monsters involving at least one. Each metric uses a separate
sample and per-game percentile within the pairing. Gold and XP also include
the mirrored opponent differences. Missing observations are excluded, and
ten neutral observations temper each metric. The filter never changes which
model is used.

Deploying the Pages front end alone enables the scoreboard rating. Deploy
the existing Cloudflare Worker from `worker/` with `npx wrangler deploy` to
enable timeline collection using its configured Riot key and StateHub.
No new secret, binding, seed or migration is required for this feature.
The internal scheduled job requests at most four retained five-stack timelines
at minutes 7, 22, 37 and 52 each hour. Only compact pair summaries are saved.
The published `/data` response includes them in `players.stacks[].timeline`.
Unavailable games are retried later. Historical timelines may be unavailable.

### Updating the browser scorer

After editing `static/role-performance.mjs` or `static/duo-performance.mjs`,
run `node scripts/build_duo_bundle.mjs` and commit the updated `index.html`.
The test suite checks that the bundle matches both modules. The browser
scores each new set of match scoreboards in a local background worker.
It reuses the result across tabs and unchanged data refreshes. If the worker
cannot start or stalls, the same inline scorer runs on the main thread.

## In House

Open [In House](https://dixob.github.io/comp-builder/?page=inhouse) for the
published custom games. Match History uses Eastern time and shows Blue on
the left and Red on the right. Expand any game to compare totals and sort
all ten participants. Stats groups results by player or champion. Select
a column again to reverse the order. On narrow screens, scroll the table
horizontally to see every metric.

KDA uses total kills and assists divided by deaths. Zero deaths displays
Perfect. Kill participation and damage and gold shares use the combined
team totals across the selected player's or champion's games. Per-minute
rates use total game time. CS includes lane and neutral minions.

The public scoreboards in `data/inhouse.json` are a separate, manually
curated dataset. Refresh only updates ranked data. Publish additional games
only with each participant's specific opt-in to share League of Legends
custom history. Keep raw client reports private. Each entry records a unique
platform and game ID, start time in milliseconds, duration in seconds, Blue's
result, and the two five-player scoreboards. Run `node --test tests/inhouse.test.mjs`
to check the dataset and calculations.
