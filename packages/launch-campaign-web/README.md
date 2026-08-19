# @obsidion/launch-campaign-web

zk.money waitlist flow front end (ULT-560 and sub-issues ULT-562..566). React + Vite, desktop-first
(designed at 1280x832). Front end only: every dynamic value is mocked, no backend calls.

```shell
pnpm dev        # Vite dev server
pnpm build      # Production build to dist/
pnpm typecheck  # tsc --noEmit
```

## Deploy

`.github/workflows/deploy-launch-campaign.yml` deploys prebuilt to Vercel: `vercel build` runs in CI
and `vercel deploy --prebuilt` uploads the result, so Vercel's build container never runs. The
Vercel project has no connected Git repository, making this workflow the only deploy path: anyone
who can push or PR to this repo (including bots) triggers deploys without being a Vercel team
member. A push to `main` hits the project's production slot; a push to `next` deploys to the
`staging` custom environment; PRs touching this package get a preview from ready-for-review (drafts
and fork PRs deploy nothing). The `vercel-deploy` label opts a draft PR into previews, and removing
and re-adding it re-triggers a deploy on any PR (the path filter still applies). Build/output
settings are pinned in `vercel.json`.

Previews take two workflows, and the split is a security boundary rather than a convenience.
`.github/workflows/ci-vercel-pages.yml` builds the bundle from PR code holding no secrets and
uploads it as an artifact; the deploy workflow picks that artifact up over `workflow_run`, which
always runs the default branch's copy of the file. A `pull_request`-triggered deploy would instead
run the PR's own copy of the workflow with the Vercel token in scope, and a `pnpm install` lifecycle
script could hijack any later step even without editing the file. So the deploy job checks out the
PR's **base** commit, never its head, and rewrites `vercel.json`'s `buildCommand` — executable code
in its own right — to a no-op before `vercel build`, which then runs only to turn the trusted
rewrites and headers into the deployment's route config. A build run whose head no longer matches
the PR's is skipped rather than deployed, so the artifact, the stable alias, and the GitHub
Deployment record always name the same commit. Branch and dispatch deploys have no build run and
build in-job from already-merged code.

One-time setup:

- Vercel dashboard: Root Directory empty (the CLI runs with `--cwd packages/launch-campaign-web`),
  no connected Git repository (deploys come only from the workflow).
- Vercel dashboard: a custom environment named `staging` (Project Settings > Environments). The
  `next` deploy runs `vercel pull --environment=staging` and fails if it doesn't exist.
- GitHub secrets: `VERCEL_LAUNCH_CAMPAIGN_PROJECT_ID`, plus the shared `VERCEL_TOKEN` /
  `VERCEL_ORG_ID`. Every deploy is attributed to the shared token; selecting a per-actor
  `VERCEL_TOKEN_<ACTOR>` required handing `toJSON(secrets)` — the whole repository secret store — to
  the deploy job, which is not a trade worth a display name on the Vercel dashboard. The GitHub
  Deployment record and the run link already identify who deployed.

## Screens and flows

- **Landing** (`src/screens/Landing.tsx`): hero + blinking "EARLY ACCESS OPEN" badge + live rolling
  24h join counter. The CTA simulates the native X OAuth round-trip via `mocks.joinWithX()`.
- **Verified** (`src/screens/Verified.tsx`): one-time post-verification prompt. Confetti on entry,
  live queue position, dynamically generated share card. "Share on X" opens X compose AND hands off
  to Queue Actions with the Notifications modal open; "Skip" does the same minus the compose.
- **Queue Actions** (`src/screens/QueueActions.tsx`): live position/delta/wait + four action rows.
  "Past zk.money user" reads "Early access"; the other rows read "Queue jump".
- **Verify flows** (`src/flows/VerifyFlow.tsx`, ULT-563/564): one component, two flavors. Connect
  wallet skips address search; pasting an address triggers the lookup automatically. One signature
  verifies every role on the address; dual-role always lands on the zk-flavored success screen.
  Already-claimed surfaces only at signature time, and dismissing it returns to the form with the
  address kept plus the inline amber warning.
- **Notifications** (`src/flows/NotificationsFlow.tsx`, ULT-562): auto-opens on first arrival at
  Queue Actions, reopenable via the footer link. Push uses the real browser permission prompt; email
  has empty/invalid error states and a thanks screen.
- **Share your tag** (`src/flows/ShareTagFlow.tsx`, ULT-565): Queue Actions entry point. Modal
  first, compose from inside it, ends on the success screen. Either share path flips the row to "✓
  Completed".
- **Invite friends** (`src/flows/InviteFlow.tsx`, ULT-566): referral link + copy ("✓ Copied!", 2s
  revert pending eng confirmation) + 6-platform share sheet. The row keeps a running joined count
  and never locks.

## Mocks: the single swap point

Everything dynamic lives in `src/mocks/index.ts`; its exported shapes are the contract the backend
integration has to fulfil (real definitions land with ULT-453):

- `WaitlistUser`, `QueueStats` (live feed via `subscribeQueueStats`), `RoleLookupResult`,
  `SignOutcome`, `ReferralStats`
- `joinWithX()`, `lookupRoles(address, flavor)`, `signToVerify(flavor)` (granted roles come from the
  sign response, never from the client), `enablePushNotifications()`, `addNotificationEmail(email)`
- Completed-action persistence is client-side localStorage for now. The notifications-modal-seen
  flag MUST move to a server-side field on the user record at integration, otherwise the modal
  reappears on a new device or after a cache clear.
- The joined state persists too, so a reload (or the return from the real X OAuth redirect at
  integration) resumes at Queue Actions instead of repeating onboarding. The backend session
  replaces this flag at integration.

`src/share.ts` holds the X compose + per-platform share intents. The share card image is attached at
integration time via the invite link's OG card; the intents only carry text.

## Reaching every state (no backend required)

A dev panel (gear button, bottom left) plus URL params drive the mock outcomes. On joined screens,
clicking the header avatar toggles a dev window that overrides the queue position, the user handle,
and the admission status (`queued` / `granted` / `denied` — `granted` shows the "You're in!"
screen). The tools are active in dev builds; production builds exclude them unless
`VITE_ENABLE_DEV_TOOLS=true` is set at build time. The deploy workflow bakes the flag into preview
and staging builds; the production slot never gets it.

- `?screen=landing|verified|queue` — jump to a screen
- `?lookup=not-found|one-role|two-roles` — outcome of the next address lookup
- `?sign=success|already-claimed|failure` — outcome of the next signature attempt
- `?reset=1` — clear all client-side persistence

The panel can also flip each row's verified/completed state, set the referral count, re-arm the
notifications auto-open, and reset everything.

## Design source

Figma: "zk.money (waitlist user)" file, "Launch Campaign - Desktop" section. Static art under
`src/assets/` is exported straight from the Figma nodes (coins hero, verify illustrations, envelope,
gift, share-card backdrop, success badge). Fonts are self-hosted latin subsets (Sen, Outfit, Geist
Mono, Roboto). Design tokens come from `@obsidion/web-ds` (`packages/design-system`), imported in
`src/main.tsx`; campaign-specific values that differ (the `#9c04ff -> #0693ff` CTA gradient) are
defined in `src/app.css`.

## Do not expose publicly while mocked

Every build of this package runs fully on mocks: joining, verification, and email capture create no
server-side records, so a public deployment would tell users they joined the waitlist when nothing
was recorded. Until the real services land (ULT-453), keep every deployment behind the basic auth
gate below or Vercel access protection.

## Basic auth

Optional site-wide HTTP basic auth (`middleware.ts` on Vercel, the `devAuth` Vite plugin locally).
Off by default; enable by setting the `BASIC_AUTH_USER` and `BASIC_AUTH_PASS` envs (on Vercel, or in
`.env.local` for dev). Unset or empty `BASIC_AUTH_USER` disables the gate. The Vercel middleware
reads them from `process.env` at request time, but Vercel snapshots env vars into each deployment,
so setting or rotating them takes effect on the next deploy (no code change needed, just redeploy).
