# @obsidion/launch-campaign-web

zk.money waitlist flow front end (ULT-560 and sub-issues ULT-562..566). React + Vite, desktop-first
(designed at 1280x832). The front end still runs fully on mocks (ULT-453 wires it up); the package
also ships the campaign backend under `/api` (a passkey-backed campaign account via Better Auth's
`siwe` plugin, see "Backend" below — registration-fee.md removed the earlier Sign in with X gate).
The campaign owns picking and reserving a name (`src/screens/Register.tsx`) and hands off to the
wallet (`packages/web-wallet`) for the deposit + register step — see "Registration" below.

```shell
DEBUG=zkmoney pnpm dev   # vite: the whole stack on localhost:3000 (SPA with HMR + the /api backend in-process)
pnpm build               # Production front-end build to dist/
pnpm typecheck           # tsc --noEmit
pnpm test                # Vitest integration tests (a real signer over the siwe flow, in-memory SQLite)
pnpm db:migrate          # Apply pending migrations (DATABASE_URL -> Postgres, else local SQLite)
pnpm access -- list      # Operator queue list and access grants (see "Access grants")
pnpm build:api-lambda    # Bundle the API Lambda (dist-lambda/api-lambda.zip, consumed by iac/launch-campaign)
```

Run dev with `DEBUG=zkmoney` so the backend's diagnostics (src/api/log.ts; currently the OG card
pipeline: scheduling, render timing, store writes) show in the terminal. Plain
`pnpm dev` works too, just silently.

Local development is plain `vite`, nothing else: one process, one port (3000; a busy port falls
back to the next free one, where everything still works), no second server and no CORS. `@hono/vite-dev-server`
mounts the backend (entry `src/api/dev.ts`, which loads `.env` itself) inside the Vite dev server:
only `/api/*` and `/invite/:code` reach it (an inverted `exclude` regex in `vite.config.ts`), so
Vite keeps serving the SPA, HMR and modules while API behavior matches production exactly, JSON
404s for unknown `/api` paths included. No `vercel dev`, SAM, Docker or LocalStack anywhere. The
only prerequisite is a filled-in `.env` (below).

## Backend

The backend is one shared [Hono](https://hono.dev) app: every route lives in `src/api/app.ts`
(domain logic in the sibling `src/api/*.ts` modules); new API routes go there. Deployed, Vercel
hosts **only the static Vite front end** (no Vercel Functions) and AWS hosts the entire backend:
`src/api/lambda.ts` is a thin `hono/aws-lambda` adapter on a single Node 22 Lambda behind an API
Gateway HTTP API (payload v2, `$default` route and stage), provisioned by
`iac/launch-campaign/api.tf`. `vercel.ts` configures external rewrites from `/api/:path*` (and
`/invite/:code`) on the site origin to the API's custom domain (`CAMPAIGN_API_ORIGIN`, a
per-environment Vercel project env var read at `vercel build` time), so the browser stays on one
origin and cookies, the OAuth callback and basic auth behave as before. AWS-specific wiring (KMS
crypto, Secrets Manager, async self-invocation) lives under `src/api/aws/` and is injected;
`app.ts` never imports it. On cold start the Lambda loads its static secrets from one Secrets
Manager JSON document into `process.env` (`src/api/aws/secrets.ts`); the server context (auth, the
Postgres pool, the S3 client, the parsed secrets) is built once per container and reused across
warm invocations.

**CryptoAdapter.** OAuth-provider tokens are encrypted before they reach the `account` table, via
Better Auth `account` create/update hooks and an injected `CryptoAdapter` (`src/api/crypto.ts`):
AWS KMS against a rotated customer-managed key in deployed environments (`src/api/aws/kms.ts`;
Terraform grants the Lambda only `kms:Encrypt`/`kms:Decrypt` on that key), and local AES-256-GCM
keyed off `BETTER_AUTH_SECRET` in dev/tests. Ciphertexts are scheme-prefixed (`kms.v1.`,
`local.v1.`) so a decrypt with the wrong adapter fails loudly. The siwe sign-in path
(registration-fee.md) never populates `accessToken`/`refreshToken`, so these hooks currently have
nothing to encrypt; they stay wired for any OAuth-style provider added later.

**Off-request work.** Serverless has no `waitUntil`: a floated promise freezes when the response
returns. `BackgroundTasks` (`src/api/invites.ts`) abstracts it: in-process locally, and on Lambda
an async (Event-type) self-invocation (`src/api/aws/background.ts`; IAM lets the function invoke
only itself). OG card generation runs through it when it can't complete inline: sign-up waits up
to 15s so the post-redirect page has the card, then overflows here; the invites-poll retry always
lands here.

Routes:

- `/api/auth/*` — Better Auth. The ones the front end uses: `POST /api/auth/siwe/nonce`,
  `POST /api/auth/siwe/verify` (the campaign account sign-in, `src/registration/campaignAccount.ts`
  — a locally-held, passkey-derived key signs a Sign-In-with-Ethereum message; no injected wallet,
  no OAuth redirect), `GET /api/auth/get-session`, `POST /api/auth/sign-out`. No email is
  collected, so Better Auth's required unique account identifier is synthetic
  (`<address>@wallet.invalid`, `emailDomainName` in `createCampaignSiwePlugin`, in the
  `sign_in_identifier` column); the `email` column holds the user-entered notification contact
  email (`contactEmail` in the API, set by the "Add your email" modal via
  `POST /api/auth/update-user`) and stays NULL until then. The picked name lands in the `handle`
  column when `/api/registration/reserve` clears it (see "Registration" below); `update-user` may
  only restate that bound handle.
- `POST /api/registration/reserve` — reserves a name through the claim server
  (`packages/backend/account-service`), proxied so the browser never dials its port-5060 origin
  directly (`src/api/registration.ts`). On a 200 it binds the handle to the caller's user, stamps
  the reservation window, and credits the caller's inviter (see "Invite links" below).
- `POST /api/registration/reservation` — records a reservation the claim server holds but the
  campaign never wrote (a 200 whose recording failed), from the claim server's own ledger
  (`POST /domain/reservation`, signed by the same key) and without another claim.
- `GET /api/registration/owner` — the session's handle and the OxideAccount predicted for its key,
  so the queue page hands a registered tag to the wallet only when the Registry names that account
  (see "Registered tags leave" below).
- `GET /api/invites/mine`, `GET /invite/:code` — invite links (see "Invite links" below).
- `GET /api/admission` (the admission state: queue position, or granted), `POST /api/actions/:action` — reward actions (see "Reward actions" below). The signed-in client fetches admission immediately, refreshes when a visible tab regains focus after at least one minute, and uses a jittered 5–10 minute fallback while visible; polling stops once access is granted.

Every JSON response carries only the fields the web app consumes; `get-session` in particular is
shaped by a `customSession` plugin down to `{ user: { id, name, image, handle,
inviteCountGeneral, inviteCountShareOnX } }` — the session record (token included) and the
synthetic email never leave the server.

Sessions are Better Auth defaults: opaque tokens stored in the `session` table and sent in an
HTTP-only `SameSite=Lax` cookie (`__Secure-` prefixed and `Secure` on https base URLs). No JWT or
cookie cache, so sign-out revokes server-side immediately.

**Database.** Deployed environments use PostgreSQL. `DATABASE_URL` remains in Secrets Manager for direct connections and rollback; Terraform selects that route or supplies IAM-authenticated RDS Proxy settings. `AWS_LAMBDA_FUNCTION_NAME`, set by the runtime itself, is the deployed marker, and environment validation in `src/api/env.ts` fails loudly if neither route is configured. Neon URLs
(`*.neon.tech`, pooled or direct) automatically get the `@neondatabase/serverless` driver
(pg-compatible, WebSocket transport); any other Postgres uses node-postgres. Local dev and tests
use SQLite via `node:sqlite` (dev: `.data/launch-campaign.sqlite`, auto-migrated on boot; tests:
`:memory:`), which is why the package needs Node >= 22.13. Schema lives in versioned per-dialect
SQL files under `migrations/{postgres,sqlite}/`, generated with Better Auth's own migration
compiler (`getMigrations().compileMigrations()`) and applied in filename order by
`src/api/migrate.ts`, which records applied files in `schema_migrations`. Beyond the Better Auth
core tables, the user record carries a `handle` column (the picked name, registration-fee.md
Campaign; the front end derives the payment tag from it, bound by `/api/registration/reserve` on
the claim server's 200 and only restatable via `update-user`), the reservation stamps
(`reserved_at`, `reservation_ends_at`, migration 0019) and the eligibility/invite-attribution flags
the update hook rejects client writes to. The `walletAddress` table (Better Auth's `siwe` plugin schema) holds the
signed-in address; Column names are snake_case throughout while the API keys
stay camelCase: `authSchemaOptions` in `src/api/auth.ts` holds the mapping (`fields` for better-auth
core fields, `fieldName` for our additions) and must accompany every `getMigrations` call —
`createCampaignSiwePlugin`'s own `schema` option does the same for `walletAddress`. Regenerate on
Better Auth upgrades by adding a new numbered file; `tests/migrations.test.ts` fails if the
checked-in schema no longer satisfies what Better Auth expects. Postgres is never migrated at
runtime: run
`pnpm db:migrate:aws <env>` (a Lambda invoke that uses the secret's `DATABASE_URL`) against RDS
environments, or `DATABASE_URL=... pnpm db:migrate` against Neon, before the first deploy and after
adding a migration (the CLI prefers `DATABASE_URL_UNPOOLED` when explicitly set; RDS Proxy pins
the migration session while its advisory lock is held).
`pnpm db:reset` fully resets the same database: it drops every table (cascade on Postgres) and
re-runs all migrations from scratch. It is deliberately unautomatable, taking no flags and
refusing to run without an interactive terminal; the only way through is typing `reset` at its
prompt.

**Env.** Copy `.env.example` to `.env` (the dev server entry and the CLIs load it) and fill it in.
Deployed environments read the same variables from the Secrets Manager JSON document
`iac/launch-campaign` provisions (see "Deploy" below), not from Vercel: the only backend-relevant
Vercel project env var left is `CAMPAIGN_API_ORIGIN` (plus `BASIC_AUTH_*`,
`INVITE_LINK_BASE_URL` and `CAMPAIGN_ORIGIN_SECRET` for the middleware, which snapshot per
deployment as before). All secrets
are server-only: nothing here is `VITE_`-prefixed, and `src/api/` is never imported from client
code. `ACCOUNT_SERVICE_URL` needs no registration anywhere (unlike the removed X OAuth app) — it's
a plain server-to-server HTTP call to the claim server.

**Tests.** `pnpm test` runs the full sign-in/session/sign-out flow against the real handler stack
with a real signer over the siwe nonce/verify round trip (`tests/helpers.ts`'s `signInWithSiwe`,
no stubbing needed — there's no external OAuth provider to fake), plus deployed-runtime
routing tests (`tests/deployed-routing.test.ts`) that drive the actual Lambda entry with API
Gateway payload v2 events, confirming `/api/auth/*` and `/api/invites/*` reach the backend through
the hono/aws-lambda translation (path, query string, cookies) and unknown `/api` routes get the
API's JSON 404 instead of the SPA. Two opt-ins: point `TEST_DATABASE_URL` at a disposable Postgres
to cover the Postgres migrations (it drops the Better Auth tables around the run), and point
`DEPLOYED_URL` (plus `DEPLOYED_BASIC_AUTH=user:pass` if the gate is on) at a real deployment to
run the routing expectations against it live, through the Vercel rewrite.

## Registration (name pick, reserve, hand off to the wallet)

The campaign owns picking and reserving a name (registration-fee.md Campaign); the wallet
(`packages/web-wallet`) owns the deposit + register step, since only it can derive the SIPA — that
needs the wallet's own keys, not this app's reservation credential. `src/screens/Register.tsx` is
the whole flow: a name field, then one click that creates the campaign account and reserves the
name.

**Campaign account** (`src/registration/campaignAccount.ts`). A WebAuthn passkey, run through
`@obsidion/passkey-web` — the same leaf the wallet runs its passkey rules from, so both fronts apply
one policy: which device may answer a ceremony (a laptop asks another device, a phone answers
itself), which PRF slot becomes the master key, and the backup and provider gates. Only the
providers the wallet has measured may create an account, and the backup gate applies to phone
passkeys only, so a hardware security key is accepted: it holds the only copy of what it stores, and
a laptop whose browser cannot reach a phone is offered one instead of a QR code. The
slot's PRF output is reduced to the master key by the package's `deriveMskHexFromPrf` (pinned to
`@obsidion/sdk`'s `Fr` derivation by shared vectors), and from that a secp256k1 "bootstrap" key is
derived in plain `viem` (`src/registration/campaignKeys.ts`) under the `oxide:l1-bootstrap` label —
this app has none of the wallet's Aztec/PXE dependency tree. This IS the wallet's bootstrap key: the
same passkey, the shared `MSK_PRF_SALT`, and the same label derive the same EOA, so the
account-service keyId the campaign reserves under is the one the wallet presents at `/claim` — the
shared credential is the whole hand-off link. The bootstrap key signs the reservation request and,
separately, a Sign-In-with-Ethereum
message that logs the browser into this app's own session (Better Auth's `siwe` plugin, replacing
Sign in with X) — two different signature shapes over the same key, never confused because the siwe
message and the account-service preimage look nothing alike.

**Signing in with an existing passkey.** Every "Sign in" hands over to the wallet's own sign-in (`openWalletEnter`, `<wallet>/enter`): an account lives in the wallet, and the campaign signs nobody back in. A signed-in campaign user's link names their tag (`?handle=`), so the wallet pins that tag's passkey and asks for nothing. The passkey itself carries the tag too: both fronts create it with the tag in the user handle (`@obsidion/passkey-web` `userHandle.ts`), which a discoverable-credential assertion hands back (an allow-list assertion may omit it), so a browser whose data was wiped names its claim or picks its reservation back up without typing; the wallet trusts that name only where it hashes to what the chain or the claim server holds, since neither stores the tag itself. Behind the tag the handle records where the passkey was made as the creating page claimed it (its device class, OS family and the route it asked for, with the OS version and chip where Client Hints give them), which the telemetry below reads back on a sign-in.

**Reserving a name** (`src/registration/accountServiceClient.ts`) calls the claim server's
`/domain/sign` (`packages/backend/account-service`) through this app's own
`POST /api/registration/reserve` proxy (`src/api/registration.ts` — the browser can't reach
account-service's port 5060 directly; every browser blocks it outright). The `userAddress` bound to
the claim is the OxideAccount the wallet will register with: the claim server predicts it from the
identity's bootstrap EOA (`GET /domain/account`, proxied as `/api/registration/account`) against the
same factory the wallet claims with. The claim ledger keys on (keyId, name) and refuses a repeat
under a different address while the claim is live (`claim_conflict`, for the whole validity
window), so binding the wallet's own subject is what lets the wallet's later `/domain/sign` replay
this claim instead of being refused. The reserve body also carries the bare `handle`; the proxy
checks it is the name the `nameHash` commits to (under `VITE_ENS_DOMAIN`) and, on a 200, binds it to
the user who signs in with that key (`src/api/reservations.ts`) along with the reservation window
(the claim server's `hold.deadline` when it reports one, else `RESERVATION_HOLD_DAYS` from now). A
successful reservation returns a real signed `NameClaim` (plus a waiver when the "first 500 free"
cap has room); the response's blocked/reserved-by-another/rate-limited cases map to Register's
taken/blocked/retry steps via `isNameBlocked`/`isNameReserved`/`isTransientConflict`/
`isRateLimited`. The claim server's 200 is relayed even when the campaign fails to record it, since
a retry would spend a claim attempt on a name the claim server already holds; the name-confirming
write then finds no bound handle (409) and the client recovers the record through
`POST /api/registration/reservation` (`recoverReservation`), which binds the handle only when the
claim server holds the name for the key with a signed claim (`issued`, stamped on the hold itself
so it outlives the claim row, and carrying the hold's end so the record ends when the claim
server's hold does; a hold whose sign failed is listed but not issued, and stays pending), and
saves once more.

**Hand-off** (`src/registration/handoff.ts`) is a plain deep link, `<wallet origin>/claim/<handle>`
— the wallet's existing signup wizard (`OnboardingScreen`, `/claim/:handle`). The wallet asserts the
same passkey there (`entry=passkey`), re-derives the same bootstrap key and OxideAccount, and its
own `/domain/sign` replays the campaign's claim while it is in window
(`OXIDE_ACCOUNT_DOMAIN_VALIDITY_WINDOW_SECONDS`, account-service) — no token crosses the link; the
shared credential is the link.

**Registered tags leave** (`src/registration/registryOwner.ts`). A signed-in user whose tag is already on the L1 Registry belongs in the wallet, so the queue page hands them over on arrival instead of showing the waitlist again. The campaign reads that from the chain itself: `VITE_CONFIG_PROFILE_URL` names the config profile the paired wallet boots from (`@obsidion/config-client`), its live version supplies the L1 RPC and the oxide manifest pin, and the manifest's pinned entry names the Registry (`@obsidion/core/oxide`); `ownerOf(nameHash)` non-zero is registered. The owner must also be the user's own account: `GET /api/registration/owner` answers the session's handle and the OxideAccount predicted for the key it signs in with, since a handle stays on a user after their hold lapses and another key may register the tag. A reserved-but-unregistered tag keeps the queue page, whose invite link and deposit route are still the way forward. The page asks again whenever its tab becomes visible, since the tag usually registers from the wallet in another tab or on another device, and hands over at most once. A tag another account registered, no profile URL, or a failed read also keeps the queue page.

**Started in the wallet** (`src/registration/walletPresence.ts`, `@obsidion/passkey-web` `walletPresence.ts`). While the wallet holds an entered account or a registration under way, it sets a `zkm_wallet=1` cookie on the domain it shares with the campaign (7 days, rewritten on every boot), and clears it on sign-out. Tag Reserved then says "Open wallet" instead of "Buy your tag" and drops the price line. The cookie is a bare flag, never the tag: every zk.money host receives it, signed in or not, so it must not identify anyone. It only exists in the browser where the wallet ran.

**Sealed material** (`src/registration/walletHandoff.ts`, `@obsidion/passkey-web` `sealed.ts`): the completion screens seal the passkey's public key, the derived master-key candidates and, when the creation reported them, the passkey's transports under a fresh AES-GCM key while this page still holds the identity it derived. The hand-off click puts the ciphertext in the deep link's fragment (never sent to a server) and the key in a `__Secure-zkm_handoff_<id>` cookie unique to that click on the domain the campaign and wallet share (10 minutes), so the wallet enters without a second passkey prompt, on WebKit too. The wallet takes the key only when its referrer is the campaign origin it was built with (`VITE_CAMPAIGN_URL`, web-wallet), and clears only that hand-off’s cookie after validating the decrypted material. A reloaded screen holds no candidates and seals nothing; the deep link above still works, and the wallet asks for the passkey.


## Eligibility

Private proof that a user controls a past zk.money address (category 1) or an Aztec token sale
address (category 2). One Poseidon2 Merkle tree (depth 19) commits every eligible pair as a leaf
`H(category, address)`; the pieces:

- `lib/eligibility/` — shared constants (`ELIGIBLE_ADDRESS_CATEGORY_ID`, `TREE_DEPTH`,
  `ZERO_LEAF`, `SIGN_MESSAGE`), the Merkle tree implementation (`imt.ts`), the tree builder
  (`tree.ts`, leaves sorted ascending by value), `wire.ts` (the served form: leaf hashes packed as
  32-byte big-endian field elements, the path they are served at, and the binary search over them),
  `local-check.ts`
  (`EligibilityChecker`: instant membership + Merkle paths over a downloaded tree),
  `layer-cache.ts` (the IndexedDB cache of hashed layers), and `prover/` (witness building from the
  wallet signature, the Poseidon2 nullifier, and UltraHonk proving/verification with bb.js;
  `worker.ts` runs proving in a Web Worker, single-threaded WASM so no cross-origin isolation is
  needed). `circuit/eligibility.json` is the compiled artifact both proving and verification load;
  regenerate it with `pnpm build:circuit` after any circuit change.
- `scripts/generate-eligible-address-tree.ts` — cuts a new trust anchor from one-address-per-line
  lists (blank lines and `#` comments allowed):

  ```shell
  pnpm generate:eligibility-tree \
    --zkmoney-addresses lib/eligibility/data/zkmoney-addresses.txt \
    --aztec-token-sale-addresses lib/eligibility/data/aztec-token-sale-addresses.txt \
    --output-merkle-tree lib/eligibility/data/eligible-addresses-tree.json
  ```

  Relative paths resolve against the directory pnpm was invoked from. The output path above is the
  canonical committed location, and the file is small: the root, the leaf count and the hash name,
  no address and no leaves. It is the one root the API accepts proofs against, so regenerating it
  and redeploying rotates that root. Re-run after removing an address (e.g. a leaked key); hashing
  the real list takes a few minutes. Two sets are committed under `data/`: the real lists
  (`zkmoney-addresses.txt`, the contributor and genesis-sequencer whitelists as one past-user list;
  `aztec-token-sale-addresses.txt`, empty since no sale flow is offered) with their anchor
  `eligible-addresses-tree.json`, and the `*.sample.txt` fixtures (well-known dev keys, incl.
  private key 0x11..11 in both lists and Hardhat #0/#1 in one each) with
  `eligible-addresses-tree.sample.json`.

- `scripts/lib/eligibility-artifact.ts` — the leaf hashes themselves, generated into
  `public/eligibility/<root>.bin` (gitignored) while the Vite config resolves, so `vite dev`, a
  preview and production all serve the one path the client asks for. `VITE_ELIGIBILITY_LISTS`
  selects the set on every side at once (the build, the API, the client): `real` is the committed
  real lists and anchor, `sample` the fixtures. Unset, a build takes `real` (what every deploy
  serves, and the only value a production build accepts) and `vite dev` takes `sample`, so a local
  server starts in seconds; vitest pins `sample` for every test. `ELIGIBILITY_ZKMONEY_ADDRESSES` and `ELIGIBILITY_TOKEN_SALE_ADDRESSES` override
  a list's file. **A build whose lists do not hash to the selected root fails there**, naming both
  roots: that is what keeps the served bytes and the root proofs are checked against from drifting
  apart. `pnpm assert:eligibility-artifact` checks that a finished `dist/` shipped the real tree;
  the deploy workflow and `build:frontend` run it after every build.

  Why static and not an endpoint: the client downloads `leafCount × 32` bytes, 11.2 MB for the
  348,996-leaf production list, and `/api/*` reaches a Lambda through API Gateway, whose response
  caps at 6 MB (less, since a binary body is base64-expanded first). Static assets skip the Lambda
  on both hosting paths — Vercel serves `dist/`, and the CloudFront viewer-request function sends
  everything that is not `/api/*` or `/invite/*` to S3 — and naming the file by its root makes it
  immutable, so both paths cache it for a year. The trust anchor is unaffected: the root still comes
  from `/api/eligibility/root`, and the client still refuses bytes that do not reproduce it.

- `circuits/eligibility/` — the Noir circuit (own README), one (category, address) per proof. The
  backend consumes only its public interface: `merkle_root`, `category`, `nullifier`.

**Verify flow (the "Past zk.money user" / "$AZTEC sale participant" modals).** The client asks `GET
/api/eligibility/root` for the current root and downloads `/eligibility/<root>.bin` at app start
(`prefetchEligibilityTree()` in `src/main.tsx`, idle-scheduled off the first paint), then hashes its Merkle layers in a dedicated worker
(`lib/eligibility/tree-worker.ts`, over a minute of Poseidon2 at production tree sizes that must
not jank the UI thread); the layers are kept in IndexedDB keyed by the root
(`lib/eligibility/layer-cache.ts`), so a returning device skips the build and a rotated root misses
and rebuilds. The checker is handed out only once those layers reproduce the published root; from
then on a lookup is one Poseidon2 hash and a binary search over the sorted hashes, so a verify modal
answers instantly, with zero network activity, visibly client-side. Every check is local: pasting an
address, or connecting a wallet (Reown AppKit over WalletConnect; the connected address auto-fills
the same field), answers instantly from the tree, and the address never reaches our servers. An
address eligible only for the other flow gets a "This address is eligible as a X. Click here to
switch" prompt (no valid/invalid verdict) that jumps to the other modal with the address carried
over. Signing `SIGN_MESSAGE` (plain EIP-191, no gas) produces the witness; the UltraHonk proof is
generated in-browser in a Web Worker and submitted to `POST /api/eligibility/claim` as just
`{proof, merkleRoot, nullifier, category}`. Wallet privacy: AppKit runs with `analytics`/`history`
off, `src/wallet/block-wc-telemetry.ts` drops every request to `pulse.walletconnect.org` /
`rpc.walletconnect.org` (the hosts that would carry the address, including WC's mandatory events)
at the fetch/sendBeacon layer, and wagmi state persists in localStorage, never cookies, so the
address can't ride along on authenticated same-origin requests. The dev-panel knobs still force
lookup/sign outcomes for UI testing; their default values run this real path.

**Endpoints.** The leaf hashes are a static file, not an endpoint (above). `POST
/api/eligibility/claim` (session required) rebuilds the public inputs from the server's own root +
the claimed category + the submitted nullifier, verifies the proof with bb.js, and inserts into
`eligibility_claim` (migration 0003) where `(category, nullifier)` is unique: a replay still
verifies but `awarded` comes back false, which the UI shows as "already claimed". An awarded claim
also sets the matching flag on the user row, `past_zkmoney_user` or `aztec_token_sale_participant`
(migration 0004; declared in `authSchemaOptions` so the update hook freezes them against client
writes). `GET
/api/eligibility/claims` (session required) lists the user's claimed categories; the app merges
them into the verified-roles state at session load so claims survive devices. Server-side
verification imports only `lib/eligibility/prover/verify.ts` (bb.js, no @noir-lang packages, whose
WASM cannot load from a bundle); `pnpm build:api-lambda` ships bb.js's wasm beside the bundle and
the Lambda bootstrap points `BB_WASM_PATH` at it, with CRS downloads landing in `/tmp`. After the
first deploy with this stack, confirm a real claim round-trips against the deployed function.

## Reward actions

Point-earning things a user has done, one `reward_action` row each; the queue position function factors the sum of a user's points into their spot. The catalogue lives in `reward_action_type` (seeded by migration 0005, managed by us) and is mirrored in `lib/rewards/constants.ts`; `tests/rewards.test.ts` fails if the two drift. Types: share your tag on X, follow us on X, past zk.money user, Aztec token sale participant, enable web push notifications, add email address, invited friend reserved a tag.

Awarding is idempotent everywhere: the dedupe unique index on `(user, type, invited-user)` makes a repeat award a no-op, so no caller checks first. Rows deliberately inline associated data (the email address for add-email, the invited user's id and handle for invite-signup) so the table reads without joins. How each type gets awarded:

- **Verified proofs** — the eligibility claim endpoint awards past-zkmoney-user / aztec-token-sale-participant alongside the user flags.
- **add-email** — the Better Auth `user.update` after-hook in `src/api/auth.ts` fires when `contactEmail` is saved.
- **invite-signup** — an invited user's first reservation (below) awards the inviter, with the invited user inlined.
- **share-tag-on-x, enable-push-notifications** — client-asserted via `POST /api/actions/:action` (whitelist in `lib/rewards/constants.ts`); the share award trusts the compose click until the X post-verification job (ULT-453) lands, and follow-on-x is seeded but not yet awardable for the same reason.

`GET /api/admission` (session) returns the user's admission state: `{ "status": "queued", "queuePosition": N }` until an operator grants access (`access_granted_at` on the `user` row, set by operators and never through the API), then `{ "status": "granted", "queuePosition": null }`. Sign-up rank is computed over every user and granted rows drop out afterwards, so a grant closes the gap without reordering anyone. Once signed in the app fetches it (the boot splash holds until it answers, so a granted user never sees the queue hub) and re-polls every 30 s (`src/state/useAdmission.ts`); a `granted` answer swaps the queue hub for the "You're in!" screen and stops the poll. The action rows and point values stay server-side (`listRewardActions` in `src/api/rewards.ts`) until a UI consumes them.

## Access grants

Operators admit people from the queue with `pnpm access` (the `.env`-selected database) or `pnpm access:aws <env>` (the same command run inside the environment's API Lambda as the `lcw.access` task in `src/api/aws/db-admin.ts`, beside `lcw.db-migrate`, so the connection string never leaves AWS; `AWS_PROFILE` defaults to `zkmoney-<env>` and the caller needs `lambda:InvokeFunction`). `list` prints the queued total and a page of 50 in queue order (position, handle, points, sign-up date). `grant` only previews until `--apply` is given: `--next N` takes the first N in queue order, `--handles` takes specific X handles (`@name`, `name`, `name.zk.money`), fails before any write when a handle matches zero or several users, and reports already-granted handles as skipped, so re-running a finished command writes nothing. A grant stamps `access_granted_at` on exactly the rows it prints, in one transaction that re-selects its targets (Postgres takes the transaction-scoped advisory lock `727002`) rather than trusting an earlier preview; granted users leave the queue without reordering anyone (see "Reward actions"). Notifying a batch is a separate step: paste the `handles:` line an apply prints into `pnpm push:broadcast`.

```shell
pnpm access -- list [--page 2]
pnpm access -- grant --next 5                                               # preview
pnpm access -- grant --next 5 --apply
pnpm access:aws prod -- grant --handles alice,@bob,carol.zk.money --apply
pnpm push:broadcast -- --title "You're in" --url / --handles <handles printed by the grant>
```

## Invite links

Opaque short links that attribute where a sign-up came from: `invite.zk.money/k7mv2xq` in deployed environments (dedicated domain via `INVITE_LINK_BASE_URL`; the edge middleware in `middleware.ts` rewrites `<invite-host>/<code>` to the AWS API's `/invite/<code>` landing page via `CAMPAIGN_API_ORIGIN`), `http://localhost:3000/invite/k7mv2xq` locally (path flavor, served by the in-process dev backend; deployed app origins proxy it through the `vercel.ts` rewrite). Codes are 7 chars from a 27-symbol alphabet (consonants minus l, digits 2-9: no vowels so codes can't spell words, no 0/1/l ambiguity, ~10.5 billion possibilities), generated with rejection sampling in `src/api/invites.ts`. The share surfaces hand out the tag form instead, `invite.zk.money/@alice` (`tagInviteUrl` in `src/invites.ts`; `/invite/@alice` in the path flavor): the landing page resolves `@<tag>` to the owner's general-invite link, so attribution still rides the coded cookie. The `@` prefix is what tells the two forms apart — a 7-char tag with no vowels is also a valid code, so a bare segment is always read as a code and a prefixed one always as a tag, and coded links already shared keep working. Both edges (`middleware.ts` and the CloudFront function in `iac/launch-campaign/function/viewer-request.js.tftpl`) route both forms; `tests/cloudfront-function.test.ts` and `tests/invites.test.ts` drive them.

Every user gets two links at sign-up (created lazily by `GET /api/invites/mine` for accounts that predate the feature), one per source type: `share-tag-on-x` (pre-filled into the share-on-X compose) and `general-invite` (the copyable link + share sheet). Both carry the same OG card. The `invite_link.user_id` column is nullable so we can mint bot-issued links that attribute to us rather than a user.

**OG cards.** One 1200x630 image per handle: the campaign's reserved-tag card (`TagCardFace`) rendered server-side by `src/api/og-card.ts`, which sets the campaign's Sen font as glyph outlines (fontkit) over the background `lib/invite/og-card-background.jpg` and rasterizes with resvg-wasm, so the tag is spelled exactly. Cards are stored in S3 under `og/v<OG_IMAGE_VERSION>/<handle>.png` and public-read (previews fetch og:image unauthenticated). Generation is ensure-style: S3 is checked first, so a handle is rendered once per design version. A link whose stored key is not the current one (an older design, or a renamed owner) is re-rendered when its owner's invites poll notices it or when anyone opens the link; the landing page renders inline for up to 5s and serves the static site card until the new card exists, so no backfill is needed after a version bump. Sign-up renders inline, blocking the OAuth callback up to 15s so the card exists the moment the redirect lands; past the cap (or on failure) the work moves off-request (`BackgroundTasks`, a Lambda self-invocation in deployed environments) and the invites poll re-ensures. The bucket per environment (separate AWS accounts for dev/staging/prod) is provisioned by `iac/launch-campaign`; the deployed API writes with its Lambda role (no static keys), while the writer IAM user remains for anything running outside AWS; the iac README maps the Terraform outputs onto the `OG_IMAGE_*` env vars. Unset env just disables cards, never the deploy. Local dev without a bucket falls back to a disk store: cards land in `.data/og-images` and `GET /api/og-images/<key>` serves them (deployed environments never use the disk; serverless filesystems are ephemeral). The whole pipeline logs through the debug package under the `zkmoney` namespace: `DEBUG=zkmoney pnpm dev` shows scheduling, render timing, and the store writes.

**Visits and attribution.** `GET /invite/:code` records an `invite_link_visit` row (ip, user agent, referer, accept-language, the edge's geo headers: CloudFront's, else Vercel's), sets the `lcw_invite` cookie (Domain from `INVITE_COOKIE_DOMAIN` so it spans invite.zk.money → zk.money; the redirect also carries `?invite=<code>`, which the app re-sets first-party as a fallback), and serves an HTML page whose OG tags carry the link's card, with an instant redirect to the site for humans. On first sign-up the Better Auth `user.create` after-hook reads the invite code the page arrived with (the `x-lcw-invite` header on the sign-in request, which wins over an older cookie this browser's script cannot replace), else that cookie, and records the referral: `referred_by_invite_code` on the new user row (denormalised for easy reading) and a pending `invite_referral` row referencing both users. The invited-user unique key means a user is attributable exactly once, ever; later sign-ins re-attribute nothing. Migration 0006 holds the tables.

**Credit.** The inviter earns the referral when the invited user reserves a tag, not when they sign in: a reserve that the claim server refuses (taken, blocked, rate-limited) or that never happens adds nothing. On a `/api/registration/reserve` 200, `confirmReferral` (`src/api/invites.ts`) stamps `invite_referral.reserved_at` where it is still null, and only when that touches a row bumps the inviter's per-source-type tally on their own user row (`invite_count_general` / `invite_count_share_on_x`, migration 0007, both starting at 0) and awards the invite-signup reward — once per invitee for life, whatever they reserve later. All of it commits with the handle binding in one transaction; migration 0019 recomputes the tallies from reserved referrals, so a friend counted at sign-in who never reserved is counted once, when they do. `FRIENDS_FOR_FREE_TAG` credited referrals put the inviter in the invites camp (`src/api/campaignStatus.ts`), which pushes their entitlement to account-service inside the invitee's request, bounded by `entitlementsTimeoutMs` so a silent claim server cannot hold the invitee's reserve; the push is retried on the inviter's next poll. The inviter's next `/domain/sign` from the wallet then quotes the reduced schedule without them visiting the campaign. Nothing revokes a credit when a friend's hold lapses. `GET /api/admission` returns the credited count as `friendsReserved`, which the queue screens count against `FRIENDS_FOR_FREE_TAG`.

## Web push

How we reach a user once they're off the waitlist (alongside the opt-in contact email). Modeled on the web-push-api reference; migration 0008 holds the tables, 0009 adds the receipt columns.

**Subscribing.** The notifications modal's Enable button runs the full chain in `src/push.ts`: permission prompt, register `public/push-sw.js` (display + click handling only, no offline caching), `PushManager.subscribe` with the VAPID public key from `GET /api/push/public-key`, and upload to `POST /api/push/subscriptions`. "Enabled" is only shown after the subscription reaches the backend, which stores it in `push_subscription` (upsert by endpoint, so re-subscribes and account switches update in place) and awards the enable-push-notifications reward server-side; the action is no longer client-assertable. With no VAPID keys configured (generate once: `npx web-push generate-vapid-keys`) the flow degrades to the bare permission prompt.

**Broadcasting.** `pnpm push:broadcast -- --title "..." [--body "..."] [--url /] --ids 501,502 | --handles alice,bob` (handles accept `@name`, `name`, or `name.zk.money`). It records one `push_notification` row per target subscription, then dispatches: with `PUSH_SQS_QUEUE_URL` set (staging/production; `iac/launch-campaign` provisions queue + DLQ + IAM user) rows are enqueued to SQS; without it the CLI sends directly and blocks until every row settles, and dev can still opt into the SQS path by setting the env. Delivery is idempotent per row (already-sent rows are skipped), 404/410 marks the subscription gone (`gone_at`; the row is kept for history, excluded from future targeting, and revived if the browser re-subscribes the same endpoint), other 4xx settles the row as failed, and 5xx/429/network leaves it queued so SQS redelivery retries (the DLQ redrive caps attempts at 5). A later authenticated endpoint (api.zk.money/campaign/push, for the Launch Campaign Console and the daily off-waitlist automation) will reuse the same `src/api/push.ts` domain functions.

**Receipts.** The closest practical thing to read receipts Web Push allows: the push payload carries the `push_notification` row id, and the service worker reports back to `POST /api/push/receipts` when it shows the notification (`delivered`), when it's clicked (`clicked`), and on `notificationclose` (`dismissed`). Each event sets its own first-seen timestamp on the row (`delivered_at` / `clicked_at` / `dismissed_at`), independently and only once, so late, repeated, or out-of-order reports (a click racing its own delivered report, an SQS duplicate) never corrupt the record. The endpoint needs no session (receipts outlive sign-out; possession of the unguessable row id is the authorization) and always answers `{ok: true}` for well-formed reports, so it leaks nothing about which ids exist. Interpretation matters more than collection: `clicked_at` is the strongest "read" signal; `dismissed_at` is unreliable (platforms disagree on when `notificationclose` fires, and some fire it for the programmatic close a click performs, so a row can carry both; the click wins); and a sent row with `delivered_at` null means **unknown**, not failed, since receipts are self-reported by a service worker that may never get to run.

**Serverless delivery.** Queued messages are consumed by a Lambda behind an SQS event source mapping (`iac/launch-campaign/lambda.tf`): nothing polls, nothing runs long, scale-to-zero. The handler (`src/api/push-lambda.ts`, bundled by `pnpm build:push-lambda` into the gitignored `dist-lambda/push-lambda.zip` that Terraform consumes) processes each batch and answers with `ReportBatchItemFailures` partial responses, so only transient outcomes return to the queue while everything settled is deleted by Lambda itself. `pnpm push:worker` is the dev-side stand-in when dev opts into SQS: it drains the queue and exits.

## Reminder emails

The reservation reminders (ULT-1048): a confirmation the moment reminders are turned on from the CLAIM TAG pill's notifications modal, and one reminder 24 hours before the reservation lapses. Migration 0020 holds the opt-in state, the `tag_claimed_at` stop signal, and the `reminder_email` send ledger; the domain logic is `src/api/reminders.ts`, the copy is pinned to the issue's strings.

**Enabling.** Saving a contact email from the notifications modal also calls `POST /api/reminders` with the browser's IANA zone (`src/reminders.ts`), and the modal's success sheet waits for that call: a saved email whose opt-in failed shows a retry that only re-runs the opt-in. The off-to-on transition is one conditional update, so of two concurrent requests exactly one wins it, mints the unsubscribe token (kept across re-enables) and sends the confirmation quoting the reservation deadline in the user's local time (UTC, zone shown, otherwise); the loser, like any repeat while on, only refreshes the stored zone. Re-enabling after an unsubscribe clears the opt-out and owes a fresh confirmation; the modal shows the address already saved (`GET /api/reminders`, session-authenticated; get-session never carries it), submitting it unchanged only switches reminders on, and a changed address is saved first. A confirmation not sent at opt-in (no sender configured, a Mailgun refusal, or an earlier opt-in's send still in flight, whose mail confirms this one too if it goes to the same address) stays owed and the sweep delivers it. The emails' claim CTA is `/?claim=<tag>` plus the UTMs: a browser whose campaign session holds that tag shows its reservation, and any other (no session, or another account's) is handed to the wallet's claim for that tag (`claimLinkHandoffUrl`). That hand-off carries no passkey hint and no sealed material, since the passkey this browser last saw may be another account's, and asks the wallet to let the user choose (`choose=1`), so no key the wallet already holds answers; the passkey picked and the claim server decide.

**The sweep.** EventBridge Scheduler invokes the API function with `{"lcwTask":"lcw.send-expiry-reminders"}` every 5 minutes (`iac/launch-campaign/reminders.tf`; `pnpm reminders:send` runs the same sweep locally, and the ±5 minute acceptance window is the schedule's period). Every send is a `reminder_email` row, unique per (user, type, reservation deadline), owed until Mailgun accepts it (`sent_at`). Each attempt takes the row's lease (`lease_id`), and only the lease holder records the receipt, the refusal, or the drop, so an attempt that lost its lease changes nothing; a mail to an address the user replaced while it was on the wire is no receipt, so the send stays owed to the new address; a send someone opted out of meanwhile stays owed, so opting back in delivers it. The sweep delivers what the ledger owes — confirmations that failed at opt-in and the expiry reminders whose 24-hour window has opened — re-reading each recipient under the lease so someone who opted out, claimed, or re-reserved since the sweep listed them gets nothing. A lease older than two minutes, longer than the function can run, is presumed interrupted and taken again, so delivery is at least once: a mail Mailgun accepted just before the function died is sent again. A send Mailgun refused waits 15 minutes. Sends never tried go first, then the ones tried longest ago, so sends that keep failing cannot use up every invocation's budget and crowd out a due reminder. Each invocation is capped at 20 sends and a 20-second budget, so a slow provider cannot run it into the function timeout. A tag whose claim the wallet reported is never reminded: `POST /api/registration/claimed` stamps `tag_claimed_at`, authenticated like `/api/admission/verify` by the bootstrap key's signature over core's `campaignTagClaimedPreimage` and accepted only for the tag reserved to that key; a later reservation of another tag clears the stamp, so a claim silences only the reservation it names. The wallet owes that report whenever it sees the name confirmed on chain (its detection tick, a signup that finds the name already its own, a sign-in that reads it from the Registry), keeps it in storage, and sends it once a session that owns the account is unlocked, retrying with backoff across reloads until the campaign answers (front-core `CampaignClaimNotices`, web-wallet `campaignClaimNotice.ts`). A report that never arrives (the wallet was never reopened after the claim) leaves the reminder in place.

**Sending and opting out.** Mailgun over bare fetch (`src/api/email.ts`, the zkmoney-api /feedback pattern): feature by presence of `MAILGUN_API_KEY` + `MAILGUN_DOMAIN` (`MAILGUN_API_BASE` for EU domains, `REMINDER_EMAIL_FROM` overrides the default `no-reply@` sender). Every email carries the footer's one-click unsubscribe link plus RFC 8058 `List-Unsubscribe` headers; `POST /api/reminders/unsubscribe?token=...` (a mail client's one-click, or the button on the page the footer link's `GET` renders) flips only the reminder opt-out (transactional sends are untouched). `GET` and `HEAD` change nothing, so a mail scanner that follows the link does not opt anyone out. Each method answers identically for known, repeated, and unknown tokens; the page the `POST` renders points back at the CLAIM TAG BEFORE pill and at `/?reminders=on`, which opens the notifications sheet once, when the signed-in reservation shows; the flag is kept for the tab (`captureRemindersIntent`, 15 minutes). A campaign Sign in opens the wallet and never returns here, so only a browser that still holds the campaign session can turn reminders back on. Telemetry: `reminder_email_sent` (`type`, `tag`, `expiry_at`) is captured server-side through the shared PostHog batch sender; a click on the CTA is counted at arrival as the identifier-free `campaign_reminder_clicked` ping (`source=email`), whichever screen it lands on.

## Analytics and consent

The waitlist funnel reports through **identifier-free pings** (`src/lib/metrics.ts`): `campaign_landing_view`, `campaign_reminder_clicked`, `campaign_name_checked`, the reservation attempt (`campaign_reserve_attempted`, `campaign_reserve_started`, `campaign_reserved`, `campaign_reserve_failed`; `src/lib/reserveAttempts.ts`), the screens after a reservation (`campaign_queue_viewed`, `campaign_verified_seen`, `campaign_tag_claimed_seen`, `campaign_granted_seen`) every departure to the wallet (`campaign_wallet_handoff`, sent by `openWalletHandoff` and `openWalletSignIn` in `src/registration/walletHandoff.ts` with the transport the link took: `sealed`, or `plain` and why), and the "Pick a different tag" click (`campaign_tag_switch_clicked`, by screen; `src/components/SwitchTagLink.tsx`), an intentional restart rather than a departure, and the "open this in your browser" card in an app's built-in browser (`campaign_in_app_shown` once per page load per moment, `campaign_in_app_exit` per tap on its controls; `src/lib/inAppPings.ts`), and the laptop help card after a closed passkey sheet (`campaign_phone_help_shown` per card, `campaign_phone_help_exit` per tap, `campaign_phone_help_answer` for the page load's one answer to "What happened?", each with the request's time open, the route chosen and the OS family; `src/lib/phoneHelpPings.ts`). From an app's browser the card's link carries `via=in_app_card` and the app it came from; a page load that arrives with it outside an app's browser marks its `campaign_landing_view` and `campaign_reserved` (`src/lib/escapeMark.ts`). The laptop help card's link to the phone carries `via=phone_link`, which marks the landing view and reservation of a phone that opens it. The mark lasts the page load; the page never stores it. Every ping is a bare count — no id, no cookie (`credentials: "omit"`), closed prop sets (`ReserveFailureCode`, `WalletHandoffProps`, `TagSwitchScreen`, `InAppCardProps` and `EscapeMark` in `src/lib/metrics.ts`), never free text — so step-conversion *rates* are computable and per-device funnels deliberately are not. The canonical test suite refuses any fetch that leaves loopback (`tests/setup/loopbackFetchOnly.ts`), so a test that forgets to mock the metrics module fails instead of posting to the staging ingest.

**The consent decision, explicitly:** identifier-free pings process no personal data, so they need no consent surface — the same footing as the paylink-web landing beacon. Pings after the reservation (the screen views and `campaign_wallet_handoff`) stay on that identifier-free footing rather than graduating to a per-user stream, so they too require nothing beyond the campaign ToS; the ToS is what covers the server-side Postgres facts, which are the per-user record. There is deliberately no analytics toggle in the campaign app because there is no per-user data to toggle off.

**Passkey results.** Every passkey step of a reserve — the laptop phone check, the phone steps, the browser's passkey request, a policy refusal — ends in at most one `passkey_ceremony` ping (`src/lib/passkeyTelemetry.ts`, the tracker from `@obsidion/passkey-web`). Its props are closed values from passkey-web's `passkeyTelemetryVocabulary.ts`: `ceremony` (`create`, `sign_in`, or `untracked` for a request outside a tracked step), `outcome`, `reason`, `provider` (a slug such as `icloud_keychain`, never the AAGUID), `credential_created`, `backup_eligible`, `route`, the bucketed `prompts`, `attempt` and `elapsed`, on a failed row that ended on a thrown value `error_name` (that value's name, from a closed list; a front's own error after a successful request counts), on a phone row `platform_authenticator` (what the browser answered about a built-in authenticator, once the read settled), on a sign-in `made_on` (where the answering passkey's handle says it was made, a claim the creating page wrote), and `device_class`, `os`, `os_major`, `browser`, `browser_major` (majors are whole numbers). It carries no credential id, key, PRF output, error text (the error's name comes from a closed list) or user agent, and `attempt` counts within one page load only. zkmoney-api stores and forwards it only through a fixed passkey projection (not `FORWARDED_PROPS`): vocabulary keys and values only, no session id, user agent null, one UTC hour as its time in Postgres and PostHog, and the `anonymous` distinct id. PostHog receives these pings a whole UTC hour at a time, shuffled, once that hour has closed, up to about 80 minutes after the ping was sent when nothing is waiting (a run sends at most 24 hours, so a backlog drains over several runs); each ping's event id does not follow arrival order and stays the same if the hour is sent again. The ping stays on the identifier-free footing above and needs no consent.

**The wallet now shares this footing, for signup only.** A passkey step the wallet's signup flow opens reports under `platform = web-signup` on the same terms as a campaign ping — no id, no cookie, hour precision, the same hourly batches — so the provider picture survives the campaign ending. Its other passkey results stay behind the wallet's own analytics toggle and forward in real time with a per-browser id. A report someone submits by hand is a third thing again — the click is its own consent, as it is here. Nothing about the campaign's collection changes. See [dashboards.md §7](../../docs/analytics/dashboards.md#7-passkeys).

**Environments.** See [Metrics environments](../../docs/analytics/environments.md). Wallet and campaign share a project within each environment. All pre-release history stays in the existing staging project; production uses its own capture token and project.

**Transport.** zkmoney-api ingest requires `x-metrics-key`, which a public bundle cannot hold, so pings use the wallet CDN's `/svc/usage` proxy (key added server-side): a CORS-simple `text/plain` POST whose response is unreadable cross-origin — fire-and-forget by construction. Only the prod tier reports through the prod wallet origin; staging, previews, and local dev all land in staging (`VITE_ZKMONEY_API_URL` overrides both, e.g. for a local zkmoney-api). Only `POST /svc/usage/events` and `POST /svc/usage/error-reports` on the exact wallet hostname bypass page basic auth while its key exists; deleting that key opens the wallet and its staging previews. See the [delivery diagnostic and stored-event checks](../../docs/analytics/environments.md#campaign-delivery-diagnostic) before calling a rollout verified. Events land in the shared `events` table as platform `campaign-web` and forward to the shared PostHog project under zkmoney-api's `FORWARDED_EVENTS`/`FORWARDED_PROPS` allowlists — a new event or prop must be added there in the same change or the PostHog copy silently drops it.

**Traffic sources (the ULT-438 taxonomy, re-targeted at the shipped app).** Every landing view and every signup is attributable to its acquisition channel, in aggregate. The vocabulary is closed (`lib/traffic-source/constants.ts`): `email` (Aztec Foundation email campaign), `x-post` (organic X posts, all variants; also the referrer fallback for x.com / twitter.com / t.co arrivals), `x-ads` (paid X ads), `invite` (invite-share landings, also inferred from the `?invite=` arrival), `direct` (everything else — an out-of-vocabulary `utm_source` counts as direct, never as itself). **Minting rule:** campaign links must carry `?utm_source=<one of these values>`, exactly; marketing mints per-channel links against this list, and a channel that needs splitting further gets a new vocabulary value in a PR, not an ad-hoc string. On landing, `src/lib/trafficSource.ts` resolves the channel (fresh utm_source → invite arrival → X referrer → stored cookie → direct), strips `utm_source` from the URL, and — for tagged arrivals — sets the first-party `lcw_src` cookie (30 days, SameSite=Lax, the `lcw_invite` pattern). The sign-up hook persists it to `user.signup_source` (migration 0015) beside `referred_by_invite_code`; invite attribution itself is untouched. The channel rides as the `source` prop on `campaign_landing_view` (and on the forwarded `campaign_signup` fact); raw referrer URLs and full query strings are never stored or forwarded.

**Facts forwarder (server-side).** The durable Postgres milestones — signups (with `signup_source` + referral attribution), `access_granted_at` operator grants (with their lane), earned tags (`tag_earned_at`, with the camp), rewards, eligibility claims, invite visits/referrals, push receipts — forward to the shared PostHog project as `campaign_*` events via `src/api/factsForward.ts`: day-truncated timestamps, closed prop sets, one constant distinct_id, never a handle/address/email/invite code. Run locally with `pnpm facts:forward [-- --dry | --reset [--include-legacy] | --limit N]`; deployed, `pnpm facts:forward:aws <staging|prod>` invokes the dedicated `launch-campaign-facts-<env>` Lambda while dev uses the API task. Terraform provisions the hosted workers and hourly EventBridge Scheduler schedules. The normal backend publisher updates their ZIPs after creation. The staging schedule runs hourly. The production schedule starts when a protected release applies this configuration. The worker reads its selected capture destination and facts key from SSM on each invocation. Each stream commits its cursor in `posthog_facts_cursor` after PostHog accepts its batch, and every event carries a stable keyed UUID, so a resent batch deduplicates. The key is the SSM SecureString `/obsidion/<tier>/launch-campaign-facts/FACTS_UUID_KEY` (a local run reads `FACTS_UUID_KEY` from `.env`); the database stores only a check value and refuses any other key before sending. `--reset` resends only facts that carried a UUID; facts sent before the UUIDs are never resent unless `--include-legacy` says the project holds none of them. Postgres is the authoritative store. An absent capture token for the selected environment (the dev default) keeps the API task off; the dedicated worker requires its selected capture key. Panels and go/no-go thresholds: `docs/analytics/campaign-dashboards.md`.

**Error reports.** Error sheets for reserve, eligibility, queue engagement, and push include a one-shot "Report this issue" link (`src/lib/errorReport.ts`). It submits to zkmoney-api `POST /error-reports` with one of the fixed contexts `campaign:reserve`, `campaign:eligibility`, `campaign:queue`, or `campaign:push`. Consent is the click itself, and the line under the link says what the report includes. It carries an `env` read at the click: `device_class`, `os`, `os_major`, `browser`, `browser_major`, and the `provider` of the passkey the page's latest request targeted, or before any request the one this browser last recorded (`unknown` when not known). When the page's latest request targeted an `other` provider's passkey, `env` also carries that passkey's `aaguid`. A campaign-local random ID (`lcw.rid`) correlates submissions in Postgres; identifier-free metric pings cannot be joined to those reports. Reports, with their `env` and `lcw.rid`, stay in that environment’s analytics Postgres database, and staff read them through the cloud-console. zkmoney-api does not export reports to PostHog. The campaign cannot read the response, so confirm a report in Postgres, not by its dispatch. See [Metrics environments](../../docs/analytics/environments.md) for routing and configuration.

## Deploy

**Front end (AWS).** `iac/launch-campaign` (`frontend.tf`, `invite.tf`) serves the bundle from S3 + CloudFront, proxying `/api/*` and `/invite/*` to the environment's API. A push to `next` builds and publishes the canonical staging site after the staging Lambdas and migrations succeed; a push to `main` does the same for production once that environment is provisioned. Build inputs are variables of the GitHub environment `launch-campaign-<env>` (the public `VITE_*` values plus `AWS_DEPLOY_ROLE_ARN`). Operators can run `pnpm build:frontend staging` and then `pnpm publish:frontend staging`; `scripts/publish-frontend.ts` resolves the bucket and distribution from SSM facts, checks the bundle's origin, uploads entrypoints last, and invalidates the canonical distribution.

**Backend (AWS).**

```shell
pnpm build:api-lambda                              # dist-lambda/api-lambda.zip
./iac/scripts/tf.sh <env> launch-campaign apply    # DNS + certificates included (dns.tf)
```

Then fill the `launch-campaign-api-<env>` Secrets Manager secret (one JSON document; see the iac README for the key list, and `pnpm secrets:push <env>` to push it from a `.env.secrets.<env>` dotenv file and recycle the API, authorizer and worker with completion waits) and run `pnpm db:migrate` against the deployed Postgres.

Redeploying **code only** (API, push worker and origin authorizer, plus bundled migrations; no Terraform):

```shell
pnpm deploy:backend <dev|staging|prod>       # AWS_PROFILE defaults to zkmoney-<env>
```

This is the local equivalent of CI's staging backend job, which runs automatically on relevant pushes to `next`, and the only way a rebuilt zip reaches an existing function: the three Lambdas `ignore_changes` on `filename` and `source_code_hash`, so re-applying Terraform will not deploy code. Code deploys skip a missing authorizer, but fail on permission or update errors.

**PR previews (AWS, staging-backed).** The `preview-campaign` or `preview-full` label on a same-repo PR targeting any branch requests `https://pr-<number>.launch.staging.zk.money`. Draft and ready PRs follow the same rule; there are no automatic previews or changed-file filters. `preview-full` builds both apps; `preview-wallet` selects only the wallet. The `vercel-deploy` label applies only to desktop download previews. They are front-end only: the PR bundle uses the canonical staging site origin, wallet URL, passkey RP ID, and ENS domain and routes `/api/*` and `/invite/*` to the already-deployed staging backend. Backend, migration, and contract changes in the PR are therefore not represented.

Previews take two workflow runs because the split is a security boundary. `.github/workflows/ci-launch-campaign-preview.yml` checks out and builds the unreviewed PR head with public `Preview` environment variables and no AWS credentials, then uploads only `dist/`. The default branch's trusted `.github/workflows/deploy-launch-campaign-preview.yml` consumes that immutable artifact over `workflow_run`, checks that it still matches the PR head, checks out the default branch for the publisher code, and writes the files to the staging bucket's `previews/pr-<number>/` prefix. A shared wildcard CloudFront distribution maps the PR hostname to that prefix without per-PR infrastructure. Closing the PR, changing its base, or removing preview labels does not delete an existing preview. `.github/workflows/cleanup-previews.yml` runs daily at 23:55 UTC and removes entire preview prefixes whose newest S3 object is older than three days, regardless of PR state or labels. It waits behind publishing for that preview and rechecks its age before deleting. Rebuilding refreshes the three-day window; the bucket's 14-day lifecycle is the fallback. Pushes, base changes, and changes to the campaign/full labels rebuild the preview while it remains selected.

**Prod-backed previews.** `preview-prod` (never with the staging preview labels) builds in the `preview-prod` environment against the PROD campaign API (`VITE_CAMPAIGN_ENV=prod`, canonical site origin and ENS) and serves at `https://launch-pr-<n>.preview.zk.money` on the staging-hosted prod-preview distribution (`iac/zkmoney-app`; prefix `campaign/previews/launch-pr-<n>/`), always paired with the PR's wallet preview under the shared RP `preview.zk.money`. `/api/*` and `/invite/*` reach `api.launch.zk.money` stamped with the KVS `origin-secret` = `CAMPAIGN_PREVIEW_ORIGIN_SECRET`, which `src/api/authorizer.ts` accepts only for that host shape. Real campaign and real accounts; both prod-backed preview hosts are public while `preview-basic-auth` is absent from their shared KVS. Publish: `publish:frontend prod --preview launch-pr-<n> --prod-backed` under the prod-preview host's role. Set-up and containment: iac/docs/web-wallet-hosting.md ("Prod-backed preview host").

Only `preview-full` (staging) and `preview-prod` (prod-backed) pair the two front ends: campaign hands off to `https://wallet-pr-<n>.<zone>`, and the wallet accepts the hand-off from `https://pr-<n>.launch.staging.zk.money` / `https://launch-pr-<n>.preview.zk.money`. `preview-wallet` and `preview-campaign` stay standalone even when both labels are present: campaign keeps the canonical staging wallet destination, and wallet has no campaign origin to take a hand-off from. Changing `preview-full` rebuilds both selected apps with the new routing; a publish refuses an artifact built for a different pairing mode. Both previews must finish publishing before the paired handoff can be tested.

One-time setup:

- Apply `iac/launch-campaign` for staging so the wildcard certificate, DNS record, shared preview distribution, SSM facts, lifecycle rule, and preview publish/delete permissions exist.
- In the GitHub `Preview` environment, set `LAUNCH_CAMPAIGN_PREVIEW_SITE_ORIGIN`, `LAUNCH_CAMPAIGN_PREVIEW_WALLET_URL`, and `LAUNCH_CAMPAIGN_PREVIEW_ENS_DOMAIN` equal to staging's corresponding `VITE_*` variables. Copy the optional `LAUNCH_CAMPAIGN_PREVIEW_REGISTRATION_*`, `LAUNCH_CAMPAIGN_PREVIEW_WALLETCONNECT_PROJECT_ID`, and `LAUNCH_CAMPAIGN_PREVIEW_ZKMONEY_API_URL` values too when staging defines them. These are Actions variables, not secrets; every value is already public in the staging bundle.
- Add `https://*.launch.staging.zk.money` to the staging API secret's `TRUSTED_ORIGINS`, then run `pnpm secrets:push staging`. Keep `BETTER_AUTH_URL` and `VITE_SITE_ORIGIN` canonical at `https://launch.staging.zk.money`; the preview hostname is a transport host, not a second campaign identity.
- Ensure the existing `launch-campaign-staging` environment has `AWS_DEPLOY_ROLE_ARN` set to Terraform's `ci_deploy_role_arn` output.

The Vercel preview job is retired by this flow. Vercel-specific package code, DNS, and secrets remain only for `launch.dev.zk.money` until the separate dev-slot AWS cutover; `.github/workflows/ci-vercel-pages.yml` now serves only the desktop download project.

## Screens and flows

- **Landing** (`src/screens/Landing.tsx`): hero + blinking "EARLY ACCESS OPEN" badge + live rolling
  24h join counter. The CTA opens **Register** (below), a modal over the landing page, no redirect.
- **Register** (`src/screens/Register.tsx`, registration-fee.md Campaign): pick a name, reserve it
  through the claim server, hand off to the wallet. Submitting creates the campaign account (a
  passkey-backed identity signed in via Better Auth's `siwe` plugin, replacing Sign in with X — see
  `src/registration/campaignAccount.ts`) and calls `/api/registration/reserve` on the same click.
  Outcomes: **reserved** (shows the free-registration badge when the claim server granted a
  waiver, the live queue position, a "Continue in the wallet" deep link to
  `packages/web-wallet`'s `/claim/:handle`, and a secondary path into Queue Actions); **taken** /
  **blocked** (claim-server refusals — try another name); **retry** (a transient 409/429/503 —
  wait-and-retry, never "taken").
- **Verified** (`src/screens/Verified.tsx`): one-time post-verification prompt, reached via
  Register's secondary path. Confetti on entry, live queue position, dynamically generated share
  card. "Share on X" opens X compose AND hands off to Queue Actions with the Notifications modal
  open; "Skip" does the same minus the compose.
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
- `lookupRoles(address, flavor)`, `signToVerify(flavor)` (granted roles come from the sign
  response, never from the client), `enablePushNotifications()` (the email half of the
  notifications modal is real: `saveContactEmail` in `src/auth.ts`)
- Joining is no longer mocked: Register's reserve flow and the joined identity (handle, tag,
  avatar) come from the real backend session (`src/auth.ts`, `src/registration/campaignAccount.ts`).
  The `lcw.joined` localStorage flag remains as a render-instantly cache; the boot session check
  overrides it in both directions (a live session signs a fresh client in, a dead one sends a stale
  client back to landing) and is skipped only when the backend is unreachable or a dev `?screen=`
  jump is active.
- Completed-action persistence is client-side localStorage for now. The notifications-modal-seen
  flag MUST move to a server-side field on the user record at integration, otherwise the modal
  reappears on a new device or after a cache clear.

`src/share.ts` holds the X compose + per-platform share intents. The share card image is attached at
integration time via the invite link's OG card; the intents only carry text.

## Reaching every state (no backend required)

A dev panel (gear button, bottom left) plus URL params drive the mock outcomes. On joined screens,
clicking the header avatar toggles a dev window that overrides the queue position, the user handle,
and the admission status (`queued` / `granted` — `granted` shows the "You're in!"
screen; the override sticks until reload). The tools are active in dev builds; production builds
exclude them unless `VITE_ENABLE_DEV_TOOLS=true` is set at build time. The deploy workflow bakes the
flag into preview and staging builds; the production slot never gets it.

- `?screen=landing|verified|queue` — jump to a screen
- `?lookup=not-found|one-role|two-roles` — outcome of the next address lookup
- `?sign=success|already-claimed|failure` — outcome of the next signature attempt
- `?reset=1` — clear all client-side persistence

The panel can also flip each row's verified/completed state, set the referral count, re-arm the
notifications auto-open, sign out of the backend session (`POST /api/auth/sign-out`, then reloads
at `/` so the boot session check lands back on the landing page), and reset everything.

## Design source

Figma: "zk.money (waitlist user)" file, "Launch Campaign - Desktop" section. Static art under
`src/assets/` is exported straight from the Figma nodes (coins hero, verify illustrations, envelope,
gift, share-card backdrop, success badge). Fonts are self-hosted latin subsets (Sen, Outfit, Geist
Mono, Roboto). Design tokens come from `@obsidion/web-ds` (`packages/design-system`), imported in
`src/main.tsx`; campaign-specific values that differ (the `#9c04ff -> #0693ff` CTA gradient) are
defined in `src/app.css`.

## Public deployment gap

Joining and email capture go through the backend, but verification, queue positions, and referral counts are still mocks. Public dev and staging deployments show queue movement and completed actions that nothing tracks. ULT-453 owns the missing services.

## Basic auth

Basic auth is an optional edge curtain: Vercel reads `BASIC_AUTH_USER`/`BASIC_AUTH_PASS`, and CloudFront reads its KVS `basic-auth` key. Vercel credential changes require redeployment. Separately, API Gateway and the app require the edge origin stamp; direct API calls without it are rejected. Better Auth sessions still protect user operations. Local `pnpm dev` runs without the edge curtain and may omit the origin secret.

A browser is prompted once, not once per session. Browsers forget basic-auth credentials when they quit, so both edges answer a header login with a one-year `__Host-basic-auth` cookie (`HttpOnly`, a SHA-256 of the credentials) and accept that cookie in place of the header: `gateBasicAuth` in `lib/basicAuth.ts` on Vercel, the viewer-request/viewer-response function pair in `iac/launch-campaign/function` on CloudFront. The cookie is only compared while the curtain is up, so removing the curtain (unset `BASIC_AUTH_USER`, or `basic_auth_required = false` with the KVS key deleted) works exactly as before, and changing the credentials revokes every remembered browser. It is host-only: the site, each preview host and the invite domain each remember their own login. The query-param hatch below issues no cookie.

Three things stay reachable without credentials while the gate is on. The wallet's calls, `POST /api/admission/verify` and `POST /api/registration/claimed` (every method, so the CORS preflight passes): the wallet makes them cross-origin and cannot answer a 401, and both routes are cookie-free and signature-authenticated. The reminder emails' unsubscribe, `GET` and `POST /api/reminders/unsubscribe` only: a mail client's one-click POST and a footer link opened in a fresh browser hold no curtain credentials, and the token authorizes the opt-out. And the OG card images (`/og.png` and the dev-only `/api/og-images/*`): link-preview crawlers (Slack, iMessage, X) fetch those anonymously, and a 401 would prevent the image from loading. Invite landing pages pay the gate in every flavor — `/invite/:code`, the legacy `/api/invite-visit/:code`, and the dedicated invite domain's `/<code>` — so link previews intentionally remain unavailable until the curtain is removed at launch. Everything else, including the SPA the landing redirects to, also pays the gate.

The root landing page (`/` exactly) additionally accepts the credentials as query params:
`/?user=<BASIC_AUTH_USER>&pass=<BASIC_AUTH_PASS>` renders without the header, so the landing
page's own OG card can be checked in preview tools and shared to Slack/iMessage while the gate is
on. Only the document itself: assets and `/api` fetches still challenge, so a human opening the
link gets the prompt once (the credentials are right there in the URL). The params ride along in
logs and history, so this is a gated-staging convenience, not something to keep once the gate
drops for launch.

## Passkey deployment environment

`VITE_PASSKEY_ENVIRONMENT` selects the shared browser RP: `production` uses `auth.zk.money`, `dev` uses `dev.zk.money`, `staging` and `preview` use `staging.zk.money`, `prod-preview` uses `preview.zk.money` (the campaign keeps its production site origin for sign-in), and `local` uses `localhost`. Workflows set it directly and exclude the obsolete `VITE_PASSKEY_RP_ID` GitHub variable from their export. Local overrides must agree with the shared policy. Production needs the auth-domain related-origins document published first; dev, staging, and paired previews use the domain-suffix rule. Builds reject wallet/campaign origins from another environment and emit `passkey-target.json` for deployment checks.

Session markers, saved passkey hints, reservations and handoff URLs are RP-scoped. Stale or unmarked state returns to onboarding. See the [browser RP runbook](../../docs/account/web-passkey-rps.md) for build variables, deployment order and verification.
