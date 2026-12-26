# How gym works

This is the technical tour: what runs where, how a request finds its code, and the rules that hold it together. The [README](../README.md) covers running and deploying; [CLAUDE.md](../CLAUDE.md) covers how to add a feature.

Written against `origin/master` at `3ab2060` (food log, training calendar, type-aware lint).

## The big picture

One Cloudflare Worker serves everything. Three kinds of client reach it, and all of them end up in the same server code and the same D1 database.

```
 Web app / PWA            Native app (Expo)            AI coach (Claude, any MCP client)
 TanStack Start screens   React Native screens         MCP over HTTP
       │                        │                              │
       │ server functions       │ POST /api/v1/...             │ POST /mcp  (OAuth bearer)
       │ (session cookie)       │ (Bearer session token)       │
       ▼                        ▼                              ▼
 ┌───────────────────────────────── src/server.ts ─────────────────────────────────┐
 │  OAuthProvider (@cloudflare/workers-oauth-provider)                              │
 │    /mcp, /oauth/token, /oauth/register  ── handled by the provider / mcpHandler  │
 │    everything else ── appHandler:                                                │
 │        /oauth/authorize → consent page                                           │
 │        /api/v1/*        → src/server/http.ts                                     │
 │        anything else    → TanStack Start (SSR + server functions)                │
 └──────────────────────────────────────────────────────────────────────────────────┘
       │                        │                              │
  src/functions/api.ts    src/server/http.ts            src/server/mcp.ts
       └──────────┬─────────────┘                              │
                  ▼                                            │
          src/server/calls.ts  (one table of calls)            │
                  └───────────────┬────────────────────────────┘
                                  ▼
     src/server/repo.ts · health.ts · nutrition.ts · auth.ts   (Effect + effect/sql)
                                  ▼
          D1 (SQLite)  ·  KV: OAuth grants and tokens only
```

## Repository layout

| Path | What it holds |
| --- | --- |
| `src/server.ts` | Worker entry. Wraps everything in the OAuth provider and routes by path. |
| `src/domain/` | Pure logic and schemas shared by the server, the web app and the native app: progression rule, input schemas, call inputs, exercise library, how-to steps, plate maths, charts, weeks, days, health and nutrition rules, starter plans. |
| `src/server/` | Effect code that touches the database: `repo.ts` (plans, workouts, sets, measurements, notes), `health.ts` (Apple Health import), `nutrition.ts` (food log), `auth.ts` (passwords, sessions), `calls.ts` (the call table), `http.ts` (JSON API), `mcp.ts` (MCP server), `runtime.ts`, `errors.ts`. |
| `src/functions/api.ts` | TanStack server functions the web screens call. |
| `src/routes/` | Web screens (TanStack Router, file-based). |
| `src/components/` | Web UI pieces. |
| `apps/mobile/` | The native app (Expo / React Native). Its own `package.json` and lockfile. |
| `migrations/` | D1 schema, applied in order on every deploy and in `bun run dev`. |
| `alchemy.run.ts` | Infrastructure as code: Worker, D1, KV, per-stage. |
| `seed/`, `tools/seed/` | Real training history and the loader for it. |
| `tools/blender/` | The pipeline that renders exercise demonstration videos. |
| `tools/oxlint/` | Vendored custom lint rules. |
| `test/`, `apps/mobile/test/` | Vitest suites. |

## Infrastructure and stages

`alchemy.run.ts` declares the whole stack. `alchemy deploy --stage <name>` creates or updates one independent copy:

- **Worker** built from Vite with `src/server.ts` as `main`. Compatibility flags `nodejs_compat` and `global_fetch_strictly_public`.
- **D1 database** (binding `DB`), migrated from `./migrations`.
- **KV namespace** (binding `OAUTH_KV`), used only by the OAuth provider for client registrations, grants and tokens.
- **`SIGNUP_CODE`** secret, optional.

Stages:

| Stage | Who makes it | Notes |
| --- | --- | --- |
| `prod` | push to `master` (after CI) | Keeps its pre-Alchemy resource names (`gym`, `gym`, `gym-oauth-kv`). D1 and KV have a removal policy that stops Alchemy from deleting or replacing them. |
| `pr-<n>` | pull request from this repo | Empty database. The URL is posted as a PR comment. Destroyed when the PR closes. |
| anything else | `bun run deploy` | Your own sandbox (`live_<user>` by default). |

Alchemy keeps its state in the Cloudflare account (a dedicated `gym-state-store` Worker), so CI and laptops agree on what exists. `bun run dev` is `alchemy dev`: a local Worker on `localhost:1337` with a local D1.

The Effect runtime (`src/server/runtime.ts`) is built once per isolate from `env` in `cloudflare:workers`, with `D1Client` set to turn `snake_case` columns into `camelCase` fields.

## Request routing (`src/server.ts`)

Every request first goes to an `OAuthProvider` instance. One provider is made per origin and cached, because the provider must know its own public URL. That way the same build works on localhost, `workers.dev` and a custom domain.

- **`/mcp`** is the provider's protected API route. The provider checks the OAuth access token. Then `mcpHandler` decodes the grant's `props` (`{ userId }`) with a Schema, loads the user, and hands off to `handleMcpRequest`.
- **`/oauth/token`, `/oauth/register`** are handled by the provider. It supports dynamic client registration and Client ID Metadata Documents.
- **`/oauth/authorize`** is the app's own consent page. A signed-out user is sent to `/login?redirect=...`. A signed-in user sees what the client will be able to do, and approving completes the grant with `props: { userId }`.
- **`/api/v1/*`** goes to the JSON API.
- **Everything else** goes to TanStack Start.

## Accounts and sessions (`src/server/auth.ts`)

- Passwords: PBKDF2-SHA256, 100,000 iterations (the Workers cap), 16-byte salt, stored as `pbkdf2$<iter>$<salt>$<hash>`. Compared in constant time. Sign-in hashes even when the email is unknown, so timing does not reveal which accounts exist.
- Sessions: a random 32-byte token. Only its SHA-256 is stored in `sessions`. Sessions last 90 days, and expired rows are swept whenever a new session is made.
- The web app carries the token in an `httpOnly`, `SameSite=Lax` cookie (`gym_session`). The native app carries the same kind of token as `Authorization: Bearer`. The JSON API never reads cookies, so a web page cannot make signed-in API calls for someone else.
- Sign-up: the first account needs nothing. After that it needs `SIGNUP_CODE` (compared in constant time), and is closed if no code is set.
- The AI coach never sees a session token. It holds an OAuth token that maps to the user id.

## One table of calls

This is the central idea. Anything a signed-in client can do is a named **call**:

1. `src/domain/calls.ts` holds `CallInputs`: an Effect Schema for each call's input (`logSet`, `finishWorkout`, `getNutrition`, ...).
2. `src/server/calls.ts` holds `Calls`: for each name, `run` (what it does, as an Effect that needs `SqlClient` and `CurrentUser`) and `handle` (decode unknown JSON with the schema, then `run`). The `satisfies` clause makes TypeScript fail the build if a name in `CallInputs` has no implementation.
3. Two transports expose the same table:
   - **Web**: `src/functions/api.ts` wraps calls in `createServerFn`, validates with `Schema.toStandardSchemaV1`, gets the user from the cookie, and provides `CurrentUser`. `Unauthorized` becomes a redirect to `/login`. Other failures become an `Error` with a readable message.
   - **Native**: `src/server/http.ts` handles `POST /api/v1/call/<name>`, reads the Bearer token, and runs `Calls[name].handle(body)`.
4. `CallInput<K>` and `CallOutput<K>` are derived types. The native app imports them (types only) so its calls are checked against the server at compile time.

Since both clients run the same `run`, a rule lives in exactly one place.

### The JSON API contract

- Every request is `POST` with a JSON body, at most 64 KB. An empty body counts as `{}`.
- `account/signup-status`, `account/sign-up`, `account/sign-in` and `account/sign-out` need no token. Sign-up and sign-in answer `{ token, user }`.
- `call/<name>` needs `Authorization: Bearer <token>`.
- The answer is always `{ ok: true, value }` or `{ ok: false, error: { code, message } }`:

| Error | Status | `code` |
| --- | --- | --- |
| `Unauthorized` | 401 | `unauthorized` |
| `NotFound` | 404 | `not_found` |
| `Invalid` | 400 | `invalid` |
| `SchemaError` | 400 | `invalid` |
| `SqlError` (logged) | 500 | `server` |

The domain errors are `Data.TaggedError`s in `src/server/errors.ts`, and every transport maps them with `catchTags`.

## Data model (D1)

Weights are stored in the user's unit (`users.unit`, `kg` or `lb`). Timestamps are epoch milliseconds. Calendar days (Health daily numbers, food) are `YYYY-MM-DD` strings in the phone's own time zone, because the server never knows the user's time zone and never works out "today" itself.

```
users ─┬─ sessions
       ├─ exercises (per user, unique name, NOCASE)
       ├─ plans ── plan_days ── plan_exercises ──┐ (target_weight, increment, rep range,
       │                                          │  auto_progress, miss_streak)
       ├─ workouts ─┬─ workout_sets ─────────────┘ (weight, reps, rpe, duration, distance, client_key)
       │            ├─ workout_swaps   (planned exercise → stand-in, this workout only)
       │            └─ workout_extras  (exercises added on the day)
       ├─ adjustments   (every target-weight change: source rule | ai | user, old, new, reason)
       ├─ coach_notes
       ├─ body_measurements (health_id when it came from Apple Health)
       ├─ health_workouts   (every Health workout; workout_id when it joined one in the log)
       ├─ health_daily      (user, day, metric) → value
       └─ food_entries      (day, description, calories, macros, source user | ai)
```

Points worth knowing:

- **Exercises are per user and created lazily.** The library (`src/domain/catalog.ts`) is plain data in the code. A user's `exercises` row is made, matched by name, the first time they plan or log that exercise. A name outside the library still works but has no muscles or demonstration.
- **One active plan.** `plans.status` is `active` or `archived`. `createPlan` archives the old one.
- **The next day rotates.** `nextPlanDayId` is the plan day after the last planned workout, wrapping around.
- **Cardio** is a set with `weight 0`, `reps 0`, a `duration_seconds` and an optional `distance` (km for kg users, miles for lb users).
- **Idempotency keys.** `workout_sets.client_key` is unique per workout, so the phone can resend a set safely. Health records keep their Health id and are unique per user.

Migrations are append-only files in `migrations/`. Alchemy applies them on deploy and in dev.

## Workouts and the progression rule

The life of a workout (`src/server/repo.ts`):

1. `startWorkout(planDayId)` or `startOpenWorkout()` creates a `workouts` row.
2. `logSet` checks ownership and that the workout is not finished. It returns the existing id if the `clientKey` was seen before. It requires a duration for cardio, links the set to the matching `plan_exercise` for that day, and numbers it with `MAX(set_number) + 1`.
3. `swapExercise` and `addWorkoutExercise` change this workout only. The plan stays as it is.
4. `finishWorkout`:
   - If no sets were logged, the workout is discarded.
   - Otherwise it sets `finished_at` and joins any Apple Health workout that overlaps it.
   - Then it runs the progression rule on each planned exercise that has `autoProgress` on and was neither swapped out nor cardio.

The rule (`src/domain/progression.ts`) is pure, so it is easy to test and share:

- **No target yet:** the heaviest set of the first session becomes the target.
- **Every prescribed set at the target weight reaches `repMax`:** add one `increment`.
- **Half or more of the prescribed sets miss `repMin` (or fall below the weight):** increase `miss_streak`. At 2 in a row, drop to 90% rounded to the increment, and reset the streak.
- **Anything else:** hold, and reset the streak.

Each change writes an `adjustments` row with a readable reason, and the home screen lists them. Changes the coach makes through `update_plan_exercise` write the same kind of row with `source = 'ai'` and the coach's reason, so the user sees everything that moved a weight in one place.

## The MCP server (`src/server/mcp.ts`)

The AI coach is any MCP client. It runs on the user's own AI subscription, so the app has no LLM costs.

- Built with `effect/ai`: each tool is a `Tool.make` with Schema parameters, and `Toolkit.make` collects them. The handlers get `SqlClient` and `CurrentUser` from context. Failures come back as `{ error: message }` (`failureMode: "return"`), so the model can read them and act on them.
- `INSTRUCTIONS` (sent at `initialize`) explains the domain to the model: units, RPE, swaps, cardio, the progression rule (its numbers come from the code), the library, and what to ask before replacing a plan.
- The tools:
  - **Read:** `get_overview` (call first), `get_training_history`, `get_exercise_progress`, `list_exercises`, `search_exercise_library`, `get_body_measurements`, `get_health_metrics`, `get_nutrition`.
  - **Write:** `create_plan`, `update_plan_exercise`, `add_plan_exercise`, `remove_plan_exercise`, `update_profile`, `add_coach_note`, `log_workout`, `log_body_measurement`, `log_food`, `delete_food`.
- MCP tools call `Repo`, `Health` and `Nutrition` directly rather than going through `Calls`, because they shape their answers for a model (ISO dates, units spelled out). Anything a tool writes still lands in the same tables the clients read.
- **Protocol versions:** `2026-07-28` (no sessions) plus `2025-11-25`, `2025-06-18` and `2025-03-26` for older clients. The older revisions keep a session in memory, but a Worker isolate can be replaced at any time. When a request arrives with a session id this isolate does not know, `handleMcpRequest` opens a fresh session here (`initialize` and `notifications/initialized`) and replays the request. That is safe because the tools hold no state. Session-based revisions also need the synchronous scheduler on Workers.

## Apple Health (`src/server/health.ts`, `apps/mobile/src/features/health/`)

Only the iPhone app reads Health (HealthKit through `@kingstinct/react-native-healthkit`). It never writes to Health.

- **The phone side** (`health-sync.ts`) syncs when the app opens or returns to the front, at most every 5 minutes. It uses HealthKit anchors for changes, and backfills 90 days the first time. It splits the data into batches that fit `HEALTH_IMPORT_LIMITS` and calls `importHealth`. Anchors are saved only after every batch succeeds, so a half-finished sync resends, and the server ignores duplicates. Sync state is kept per account, and a generation counter stops a sync if the account changes partway through.
- **The server side** (`importHealth`):
  - It first removes records that were deleted in Health.
  - Body samples go into `body_measurements` with `INSERT OR IGNORE` on `health_id`, converted to the user's units.
  - Each workout goes into `health_workouts`. If it overlaps a workout in the app, it joins that workout. Otherwise, if it is cardio, it becomes a cardio workout of its own (`source = 'health'`, note "From Apple Health"). Any other workout stays unjoined, for the coach to read.
  - Daily metrics are upserted into `health_daily`. A value of 0 deletes that day's number, for example food removed again in a tracker.
  - Inserts are split into chunks to stay under D1's 100-values-per-statement limit.
- **Metrics:** sleep, resting heart rate, HRV, steps, active energy, VO2 max, and nutrients from food trackers. The coach reads them through `get_health_metrics`, and Today shows a recovery card.

## Food log (`src/server/nutrition.ts`, `src/domain/nutrition.ts`)

The food log is deliberately light. Each entry is a meal or a day's total, with calories and whichever macros are known. There is no food database. Entries come from the app (`source = 'user'`) or from the coach estimating a described meal (`source = 'ai'`). `getNutrition(from, to)` returns each day's totals against `users.calorie_target` and `protein_target`, with food from a tracker via Health shown apart as `health` so nothing is counted twice. A request can cover at most `MAX_NUTRITION_DAYS` days.

## The web app

- **TanStack Start** with file routes in `src/routes/`. `/login` and `/signup` are public. `_app` is the signed-in layout with a tab bar for Today, Plan, Exercises, History and Settings, plus the workout, exercise, calendar and nutrition screens.
- `_app` uses `ssr: "data-only"`: data loads on the server, but screens render in the browser, so dates use the phone's time zone from the first paint. `beforeLoad` calls `getSession` and redirects to `/login` when there is no user.
- Tailwind v4, Barlow Condensed, dark only.
- **Installable as a PWA** through `public/manifest.webmanifest` (Add to Home Screen in Safari).
- **Rest timer sound** (`src/restAlert.ts`): browsers only play audio that starts from a tap, so the end-of-rest tones are scheduled on the Web Audio clock at the moment the set is logged, rather than fired by a timer later.

## The native app (`apps/mobile`)

Expo SDK 58, React Navigation (a tab navigator inside a native stack), Uniwind for class-name styling with the same tokens as the web app, and TanStack Query.

**Sharing code without shipping the server.** `~/` resolves to the repository's `src/` (`tsconfig.json` paths plus a Metro resolver), and `@/` is the app's own `src/`. The app imports values from `src/domain` and `src/format.ts`. From `src/server/*`, `domain/schema` and `domain/calls` it imports **types only**. `test/imports.test.ts` fails if any such line is not `import type`, so Effect and server code never end up in the phone bundle.

**Talking to the server:**

- `api/client.ts` has `post()`: a 15-second timeout, and the `{ok, value | error}` envelope turned into an `ApiError` with a `code`. `network` means the server was never reached.
- `api/session.ts` holds who is signed in and to which server. The token lives in the keychain (`expo-secure-store`). The server URL and profile live in `expo-sqlite/kv-store`. The server address can be changed on the sign-in screen or with `EXPO_PUBLIC_GYM_SERVER_URL`.
- `data/calls.ts` has `useCall(name, input)`, a typed `useQuery` keyed `[name, input]`, and `useAction()`, which runs a change and then invalidates every query.

**Offline:**

- **Reads:** the TanStack Query cache is persisted to the phone for 30 days. Screens show the last answer at once and refresh in the background. Only `network` errors are retried. `expo-network` and `AppState` drive the online and focus managers.
- **Logging sets with no signal** (`data/outbox.ts`, `outbox-store.ts`):
  - `logSet` and `deleteSet` go into a persisted outbox, keyed per user, with a random key per item.
  - `withPending` lays the waiting items over the server's last copy of the workout, so the workout screen shows them at once.
  - `flushOutbox` sends items one at a time, oldest first. A `network` or `server` failure stops the flush to try again later. An `invalid` or `not_found` failure drops that item and shows the problem, so one bad item cannot block the queue.
  - The `clientKey` makes resends safe.
  - The outbox flushes when the connection comes back, when the app returns to the front, and every 15 seconds.
  - Starting or finishing a workout and editing the plan still need a connection.

**Only on the native app:**

- The rest-end alert is a local notification scheduled when the set is logged, so it fires with the app closed, the phone locked, or no signal.
- An iOS Live Activity shows the rest countdown on the Lock Screen and in the Dynamic Island.
- The screen stays awake during a workout, and logging a set gives haptic feedback.
- Apple Health.

**Builds:** Expo Go for quick tries. EAS builds for real installs, in three variants chosen by `APP_VARIANT` (`development`, `preview`, `production`) with separate bundle ids so they can sit side by side on one phone.

## Exercise library and demonstrations

- `src/domain/catalog.ts` lists the library entries (name, slug, equipment, primary and secondary muscles). `src/domain/howto/` holds the step-by-step instructions. `searchLibrary` and `mergeLibrary` combine it with the user's own exercises.
- `src/domain/demos.ts` lists which slugs have rendered videos and from which views (`front`, `back` as `-rear`, `muscles` as `-muscles`), with cue text. The files are `public/exercises/<slug><view>.mp4` and `.webp`, served as static assets.
- The native app asks for this list with the `getDemos` call and plays the videos from the server, so a newly rendered exercise appears without a new app build.
- `tools/blender/` renders them: a Z-Anatomy muscle atlas wrapped in an MPFB/MakeHuman skin. The skin opens over the muscles the exercise works, and those muscles glow. `render.sh` runs Blender headless and encodes with ffmpeg. See its README. The renders are CC BY-SA, credited in Settings.

## Quality gates

- `bun run check` at the root runs `oxlint --type-aware` (tsrs for type information, plus the vendored rules in `tools/oxlint/anti-slop`), then `tsc --noEmit`, then `vitest run`. `apps/mobile` has its own `bun run check` (`tsc` and Vitest).
- **CI** (`.github/workflows/ci.yml`) runs both checks on every PR. The root job also installs `apps/mobile`, because the type-aware lint covers it.
- **Deploy** (`deploy.yml`): a push to `master` runs CI, then deploys `prod`. A PR from this repo deploys `pr-<n>`, and closing it destroys that stage. Forks get CI but no preview, since they get no secrets. One deploy runs at a time per stage, and none is cancelled partway.
- Dependabot opens grouped updates weekly. Tooling bumps go in their own PR (see CLAUDE.md).
- Tests mostly target the pure `src/domain` logic (progression, loading, charts, weeks, health, nutrition, the seed file). On mobile they cover the API client, the outbox, Health batching, the calendar, and the import boundary.

## Seed data

`seed/training-history.json` is a real history: 242 workouts and 3,560 sets from November 2022 to July 2026, converted from a Gymverse export. `tools/seed/load.ts` loads it into an existing account, locally (`--local`) or into a deployed stage's D1 through the `cf` CLI (`--database`). Loading twice adds nothing, because every imported workout is tagged with the note `Imported from Gymverse.`, which also makes it easy to delete again.

## Where to look when...

| You want to... | Start at |
| --- | --- |
| Add a feature both clients use | CLAUDE.md. Then `src/domain/calls.ts` → `src/server/calls.ts` → `src/functions/api.ts` + a route → a screen in `apps/mobile/src/features/` |
| Change how weights progress | `src/domain/progression.ts` and `finishWorkout` in `src/server/repo.ts` |
| Give the coach a new ability | `src/server/mcp.ts` (tool, handler, and `INSTRUCTIONS` if the model needs to know a rule) |
| Change the schema | A new `migrations/000N_*.sql`, then the `repo.ts` queries |
| Debug "No Gym server at that address" on the phone | `apps/mobile/src/api/client.ts`: the address answered something other than the API envelope |
| Debug an MCP client losing its session | `handleMcpRequest` in `src/server/mcp.ts` |
