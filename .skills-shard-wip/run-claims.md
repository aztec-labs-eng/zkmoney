# run skill: claim inventory (main @ a71e2ce283)

Abbreviations used in the evidence column. They are repository paths:

- SU = packages/tooling/sandbox-env/scripts/dev-env/sandbox-up.sh
- SD = …/dev-env/sandbox-down.sh
- LIB = …/dev-env/lib.sh
- SM = packages/web-wallet/serviceMounts.ts
- VC = packages/web-wallet/vite.config.ts
- DSO = packages/tooling/sandbox-env/scripts/deploySandboxOxide.ts (its `--help` is at :2180-2192)
- SE = packages/tooling/sandbox-env/package.json
- WW = packages/web-wallet/package.json
- BW = scripts/bootstrap-worktree.sh
- PWC = packages/web-wallet/playwright.config.ts

Class: R = restates, E = enforceable, J = judgment. "E ✓" means an existing check already covers it.

## .claude/skills/run/SKILL.md#description (566 B)

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | brings up the sandbox, contracts, backend and the web wallet dev server from a clean checkout | R | package.json `bootstrap`, `sandbox:up`; SU:30 | delete, code says it ("`pnpm sandbox:up --wallet`" names it) |
| 2 | for a same-machine browser or behind a public preview URL (Capy port) | R | SM:7-9 | keep 3 words ("locally or at a public URL") |
| 3 | and drive wallet flows on it | J | — | keep |
| 4 | use when asked to run/start/open/preview the wallet, see a change in the real app | J | — | keep (trigger) |
| 5 | use to run a feature or e2e spec against the sandbox | J | — | keep (trigger) |
| 6 | use to test a migration, Savings or a mainnet fork, or debug the sandbox | J | — | keep (trigger) |
| 7 | demo-fixture screenshots → pr-screenshots skill | J | .claude/skills/pr-screenshots | keep |

Proposed description (306 B): `Run the local sandbox and web wallet (pnpm sandbox:up --wallet), locally or at a public URL such as a Capy preview, and drive wallet flows, e2e specs, migrations, Savings or a mainnet fork on it. Use to see a change in the real app or to debug the sandbox. For demo-fixture screenshots, use pr-screenshots.`

## .claude/skills/run/SKILL.md (6770 B)

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | run every command from the repo root | J | SU:42-43 resolves its own root; pnpm root scripts need root | keep (one line) |
| 2 | `sandbox:up --wallet` starts only what is down; rerun it whenever something is down | R | SU:3-5,130,261,675 | delete, code says it |
| 3 | routing: Capy machine / other tunnel / local browser | J | — | keep |
| 4 | a Capy machine is recognized by `tools.expose.port` and `$CAPY_MACHINE_CONFIG` | J | environment, not repo | keep |
| 5 | the machine's Chrome has no platform authenticator (NotAllowedError), so the person opens the wallet in their own browser | J | environment fact | keep |
| 6 | open http://localhost:5173, not the 127.0.0.1 the log prints; the RP is localhost | R | SU:682 `--host 127.0.0.1`, SU:691 prints the localhost URL; packages/web-wallet/README.md:345 | delete (SU's last line already says it) |
| 7 | run bootstrap as a background task with a long timeout, and wait on it instead of polling with pgrep | J | duplicates AGENTS.md "Bootstrap a worktree" | delete, AGENTS.md says it |
| 8 | each long-lived service gets its own session, so the stack outlives the task | R | LIB:58-65; SU:34-35; test/dev-env/detach.test.mjs | delete |
| 9 | procedure: `{ time pnpm bootstrap build:web-deps && time pnpm sandbox:up --wallet; } > .context/logs/bootstrap.log` | E | BW:29-30 already defaults to build:web-deps; no target chains the two | one line: `pnpm bootstrap && pnpm sandbox:up --wallet` (an optional root `wallet:up` target) |
| 10 | it ends with `Stack and web wallet are up: http://localhost:5173` | R | SU:691 (also prints the log path) | delete |
| 11 | on failure, read bootstrap.log; sandbox:up names its own log under /tmp/webwallet-sandbox-logs/; the dev server logs to web-wallet.log | R | SU:56,674, every `see $LOG_DIR/…` | delete |
| 12 | `curl -sf http://localhost:5173/` tells whether the dev server answers | R | SU:673 | replace with `pnpm sandbox:status` (draft) |
| 13 | call tools.port.list, then publish 5173 | R | Capy expose.port doc: "Call tools.port.list first" | delete |
| 14 | expose.port example with `cwd: "/workspace/obsidion-wallet"` | R | stale: the checkout is /workspace/zkmoney; any repo root | fix to "the repo root" |
| 15 | Capy reruns `command` when a viewer opens a slept preview, but not when you wake the machine yourself | J | Capy platform behavior; only partly in the expose.port doc | keep, one line |
| 16 | the relaunch command must bring the whole stack back and leave a running stack alone; `sandbox:up --wallet` does both | R | SU:3-5 | keep only the command |
| 17 | a second relaunch during bring-up waits for the first, then changes nothing | R | LIB:21-42 hold_sandbox_up_lock; test/dev-env/sandbox-up-lock.test.mjs | delete |
| 18 | never use a command that tears down or wipes the stack | J | — | keep |
| 19 | preview_url format; lasts 24 h; publishing again keeps the URL | R | Capy expose.port doc | delete |
| 20 | procedure: touch/sed/echo SANDBOX_PUBLIC_ORIGIN into packages/web-wallet/.env.local | E | none; .gitignore:115 ignores the file | script: `pnpm sandbox:public-origin <url>` (draft) |
| 21 | the dev server restarts itself, and web-wallet.log shows `server restarted.` | R | VC:185-190 loadEnv (vite restarts on an env-file change) | delete |
| 22 | after that: accepts the host, routes `/svc/*`, the preview host is the RP | R | SM:7-12,77-99; VC:192-194; test/build/serviceMounts.test.ts | delete |
| 23 | before that, the preview loads (the forwarder sends Host: localhost:5173), but sandbox requests go to the viewer's localhost | R | SM:7-9 | delete |
| 24 | the relaunch command reads .env.local too | R | VC:188 | delete |
| 25 | `conflicts with local: expected localhost` → `pnpm build:passkey-web`, kill the pid group, `sandbox:up --wallet` | E | message at packages/passkey-web/src/rules/relyingParty.ts:39; SU builds config-client (:66-72) but not passkey-web | SU step 6: run `pnpm build:passkey-web` before `pnpm dev` (or the public-origin script rebuilds a stale dist; done in the draft) |
| 26 | check: the console has no errors, and Create Account reaches "Save your account" | J | — | keep, one line |
| 27 | an empty network log proves nothing; prove it with a browser whose loopback fails (`--proxy-bypass-list=<-loopback>`) | E | serviceMounts.test.ts tests the rebasing function only, not a booted page | test: `test/browser/publicOrigin.browser.mjs` (node --test, like passkeyRp.browser.mjs) runs Chromium through a proxy that refuses loopback and asserts that no loopback request is made |
| 28 | give the person the URL; they create the passkey; keep the URL private (source and unlocked anvil accounts) | J | — | keep |
| 29 | each request keeps the machine awake 5 more min, up to 4 h | J | Capy platform fact | keep, one line |
| 30 | after a sleep, the relaunch starts a fresh chain and the sandbox account is gone | R | SU:173 (anvil has no --state), SU:290-304 | keep, half a line (consequence) |
| 31 | keep-awake loop `while curl …; do sleep 60; done` in the background, timeout 21600 | E | none | script: `pnpm sandbox:status --watch` (draft) |
| 32 | reference index: which file serves which task | J | — | keep (trimmed) |
| 33 | `pnpm sandbox:down` also stops the dev server that --wallet started | R | SD:2-4,37; LIB:44-56; test/dev-env/sandbox-down.test.mjs | delete |
| 34 | delete the SANDBOX_PUBLIC_ORIGIN line to serve on localhost again | E | none | `pnpm sandbox:public-origin --clear` (draft) |

## .claude/skills/run/stack.md (13306 B)

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | sandbox-env deploys the Oxide L1 stack and the Obsidion contracts, funds accounts, and writes the manifest and .env.sandbox | R | SU:1-33; packages/tooling/sandbox-env/README.md | delete |
| 2 | stand-ins mock-oxide-tee/, resolver-service/ and oxide-relayer/ each start through run.sh; none is a workspace member | R | dirs hold run.sh; pnpm-workspace.yaml `packages/tooling/*` is one level deep | delete |
| 3 | `pnpm sandbox:up` drives it all | R | package.json `sandbox:up` | delete |
| 4 | needs Foundry anvil with P256 at 0x100, or onboarding reverts AA23 | R | SU:118-204 probes and refuses with this advice | delete |
| 5 | the Aztec CLI must match the repo pin (check command) | E | SU:48-52 reads the pin, but SU:274 only prepends `$AZTEC_BIN_DIR` and falls back to any `aztec` on PATH | SU preflight: `[ -x "$AZTEC_BIN_DIR/aztec" ] \|\| { echo "run: aztec-up install $AZTEC_VERSION"; exit 1; }` |
| 6 | Docker for postgres (account-service, zkmoney-api) and redis (resolver, fails closed) | E | SU:209-210,252 start compose in the background and fail late | SU preflight: `docker info >/dev/null \|\| { echo "start Docker"; exit 1; }` |
| 7 | jq for reading the manifest and profile | R | dead: the scripts read JSON with `node -e` (SU:297); only the skill's own snippets use jq | delete |
| 8 | a fresh chain takes ~2½ min on 8 vCPUs | J | observation | keep, one line |
| 9 | logs go to /tmp/webwallet-sandbox-logs/ | R | SU:56 | delete |
| 10 | a fresh chain is `sandbox:down --wipe && sandbox:up` | R | SD:10-15 | keep the command (one line) |
| 11 | `--no-ticker` skips the block ticker; self-driving specs need it | R | SU:23-27,87 | delete |
| 12 | sandbox:up is idempotent, detects a wiped chain under sandbox.json, and never restarts a healthy anvil or node | R | SU:3-5,130,261,290-305 | delete |
| 13 | `--wallet` starts the dev server unless 5173 answers, and logs to web-wallet.log | R | SU:672-690 | delete |
| 14 | starting the dev server by hand needs ACCOUNT_SERVICE_TARGET (else Bad Gateway); the command | R | SM:22-24; SU:664-670 prints the full command. Stale: the doc omits ENCLAVE_TARGET and RESOLVER_TARGET (SU:657-663) | delete; SU without --wallet prints the right command |
| 15 | port table (8545, 8080, 8083, 5060, 5070, 6379, 5071, 5090, 5097, relayer, 5173, 8081/8881) | R | SU, LIB:92, resolver-service/docker-compose.yml:8, destinationRollup.sh:18. Incomplete: 5001 (enclave TCP, start-servers-sandbox.sh:104) is missing | `pnpm sandbox:status` prints the table live (draft) |
| 16 | DETACH session; nohup alone does not hold | R | LIB:58-65; detach.test.mjs | delete |
| 17 | `curl -sf :5173` checks the wallet | R | SU:673 | delete |
| 18 | sandbox:up exits non-zero when anything is missing | R | SU:633-654 | delete |
| 19 | the "re-check at any time" health loop | E | the same check runs only at the end of bring-up (SU:633-646); no read-only target | script: `pnpm sandbox:status` (draft) |
| 20 | a dead resolver or relayer never shows in the UI | R | SU:648-649 | keep, half a line, in the symptoms list |
| 21 | manifest: one deployment `sandbox`, sUSDS then DAI, `fea-sky-sandbox`; OXIDE_SANDBOX_SKY=0 deploys DAI alone | R | DSO --help :2182-2190 | delete |
| 22 | jq/cast snippet that reads both forwarding-table rows | E ✓ | packages/sdk/test/sandbox/forwardingTable.relayer.test.ts via `test:paylink-relayer` (vitest.relayer.config.ts:12); a manual target that needs the sandbox; CI wiring not found in scripts/test-cmds.sh | delete; name the test |
| 23 | row values: beneficiary anvil #1, no fee on DAI, 0.01 sUSDS | R | DSO (OXIDE_SANDBOX_SKY_BENEFICIARY_FEE); asserted by the test above | delete |
| 24 | sandbox:up does not rebuild workspace TS; the stale-dist symptoms | E | partly stale: SU rebuilds config-client (:66-72), core (:348), relayer and resolver (:409-411) and the deployers (:435), but not web-deps | SU step 6: rebuild web-deps (or compare a dist stamp to HEAD) before it starts the dev server |
| 25 | rebuild with `pnpm build:web-deps && pnpm build:tooling` | R | an existing target covers it: `pnpm bootstrap build:web-deps build:tooling` (BW:8,222-226, also installs) | one line |
| 26 | restart the dev server (`pnpm dev --force` if the warnings survive) | E | no target restarts the dev server alone | SU flag `--restart-wallet`: run stop_recorded_wallet (LIB:47), then step 6 |
| 27 | if the oxide pin moved or a build was interrupted: rm .vendor-sha && build-oxide-tee.mjs | R | SU:350 runs build-oxide-tee.mjs every bring-up; BW:231 compares .vendor-sha with the pin | delete |
| 28 | refund circuits: `build:refund-circuits` fails without a pin; a plain build stubs; the wallet refuses a stub | R | packages/oxide-build/package.json `build:refund-circuits`; BW:11 `OXIDE_REFUND_CIRCUITS=required` | one line in migration.md |
| 29 | TS2307 `@oxide/refund-proof/...` → `pnpm install --frozen-lockfile` | R | BW:58 (`pnpm bootstrap` runs it) | delete |
| 30 | `sandbox:down` "keeps chain state; a warm re-up is fast" | R | stale/wrong: SD:51 kills anvil, which runs without --state (SU:173); SD:10-11 keeps per-sandbox files, and the next up redeploys | delete |
| 31 | `--wipe` drops the manifest, .env.sandbox, sqlite, resolver data, volumes and logs | R | SD:12-15,60-83 (also .holdings, .etherplan, sdk pxe-*) | delete |
| 32 | teardown fails while a port has a listener; SANDBOX_PORT_RELEASE_TIMEOUT defaults to 10 | R | SD tail; sandbox-down.test.mjs | delete |
| 33 | oxide:sandbox:deploy writes the manifest, .env.sandbox and the Registry record, and skips when every OXIDE_SANDBOX_* output is set | R | DSO --help :2182-2190 | delete |
| 34 | the roots paragraph: run_local_bridges --prebuilt, run_local_root, output files, the extras, subsidy pricing, fee token last, registerSandboxEnclave.ts | R | DSO:1397-1461 | delete |
| 35 | forwarding-table rows, intents, beneficiary fee, DepositSubsidy per row, the resolver watches both tokens | R | DSO | delete |
| 36 | old path: roll, adopt-shared, fork, E2E world (OXIDE_SANDBOX_OLD_PATH=1); the four knobs the roots refuse | R | DSO:1341-1346,1414,1652-1654,2223-2227 | delete |
| 37 | these move to the roots once run_local_bridges can adopt | R | DSO:1652; rollSandboxPortal.ts:18-19 | delete |
| 38 | Sky is off with OXIDE_SANDBOX_SKY=0, or with adopt-shared unless =1 (and why) | R | DSO --help :2187-2188 | delete |
| 39 | deploy:contracts: the deployer, env, ADMIN_SECRET_KEY, manifest-slice.json, generate:sandbox | R | SE `deploy:contracts`; SU:447-461,590 | delete |
| 40 | idempotency is against the chain, so a restarted sandbox redeploys | R | SU:455-456 | delete |
| 41 | "from scratch" manual steps (anvil, aztec start, removeBlockTimestampInterval, deploys, fund-sipa) | R | that is SU itself (:170-176, 274, 421-424, 442, 459-460) | delete |
| 42 | oxide:sandbox:deploy imports noir-contracts.js dest; build:tooling does not build it; ERR_MODULE_NOT_FOUND | R | SU:13-15,343-398 | delete |
| 43 | why the L1 block timestamp interval breaks proposals | J | no code comment holds the why; SU:421, README.md:31 and wait-for-sandbox.sh:5 link here | move into the SU:421 comment, then delete |
| 44 | SU, wait-for-sandbox.sh and destinationRollup.sh remove the interval | R | SU:421-424; .github/scripts/wait-for-sandbox.sh:23; destinationRollup.sh:28 | delete |
| 45 | the removal goes once the Aztec pin stops setting the interval | J | removal condition | move into the SU:421 comment |

## .claude/skills/run/public-url.md (3135 B)

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | a remote browser cannot reach localhost; tunnel 5173 and name it in SANDBOX_PUBLIC_ORIGIN; only 5173 must be reachable | R | SM:7-9 | delete |
| 2 | on Capy, use SKILL.md's section instead | J | — | fold into SKILL.md routing |
| 3 | steps 1-2: publish 5173 over https; write the origin into the git-ignored .env.local | E | .gitignore:115; no script | `pnpm sandbox:public-origin <url>` (draft) |
| 4 | the dev server restarts when the file changes; a shell export wins | R | VC:185-190 | delete |
| 5 | step 3: `sandbox:up --wallet` starts what is down; rerun after a restart; a concurrent run waits | R | SU:3-5; LIB:21-42 | delete |
| 6 | step 4: open the public URL | J | — | fold |
| 7 | treat the URL as a secret | J | — | keep |
| 8 | accepts the public host (else vite's 403); the Host-rewrite nuance | R | SM:77; serviceMounts.test.ts "accepts requests for the public host" | delete |
| 9 | the pre-app script rebases loopback requests to /svc/node, /svc/l1, /svc/config, /svc/resolver, /svc/account, /svc/enclave | R | SM:19-31,68-99; serviceMounts.test.ts | delete |
| 10 | the public host is the RP; a local build may name any non-zk.money host | R | VC:193-194; passkey-web/src/rules/relyingParty.ts; internal-docs/account/web-passkey-rps.md | delete |
| 11 | the profile, manifest and chain keep localhost URLs (the resolver gateway identity) | R | SM:10-12 | delete |
| 12 | analytics has no mount: set VITE_ZKMONEY_API_URL=/svc/usage and ANALYTICS_TARGET=http://localhost:5090 | E | VC:61-64 defaults ANALYTICS_TARGET to 5070 (the resolver); SU WALLET_ENV (:657-663) omits it | SU: add `ANALYTICS_TARGET=http://localhost:5090` to WALLET_ENV |
| 13 | `sandbox:up --wallet` binds 127.0.0.1 | R | SU:680-682 | delete |
| 14 | a plain `pnpm dev` may bind ::1 alone; behind a tunnel, start it with `--host 127.0.0.1`, or `--host` from a container | J | advice for hand-started servers | keep, one line |
| 15 | only the dev server reads SANDBOX_PUBLIC_ORIGIN; build, preview and e2e stay on localhost | R | VC:190-192 | delete |
| 16 | remove the line to go back; the passkeys belong to the public host | E | removal has no script; the consequence is VC:193-194 | `pnpm sandbox:public-origin --clear` (draft) |

## .claude/skills/run/troubleshooting.md (4486 B)

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 0 | many failures are silent; match the symptom before changing code | J | — | keep |
| 1 | "Bad Gateway" claiming a tag ← dev server started without ACCOUNT_SERVICE_TARGET (proxy → 8060) | E | SM:22-24 defaults to 8060, while the sandbox binds 5060 | VC: warn or refuse when VITE_CONFIG_EXPECTED_PROFILE_ID=sandbox and ACCOUNT_SERVICE_TARGET is unset |
| 2 | fund:sipa sends empty txs and nothing credits ← funded the wrong address | J | — | keep |
| 3 | `Insufficient fee payer balance` ← the resolver's fee juice ran out → fund-resolver | R | SU:478-499 tops it up on every bring-up; SE `oxide:sandbox:fund-resolver` | keep as "rerun sandbox:up" |
| 4 | registration stuck; relayer logs `deposit_sweep_deferred`/`gas_estimate_failed`; TermsExpired; 24 h window | R | stale: neither event name exists in packages/ (grep); the window is LIB:71-82 | delete |
| 5 | the wallet refuses to prove a refund ← circuits not extracted | R | oxide-build `build:refund-circuits` | one line in migration.md |
| 6 | blank page / SyntaxError / sourcemap warning ← stale dist | E | SU does not rebuild web-deps | the stack.md#24 mechanism |
| 7 | nothing on 5070, `all mode requires OXIDE_RESOLVER_REDIS_URL` ← no redis → start Docker | R | resolver-service/src/config.ts:139-143; resolver-service/docker-compose.yml | delete once the Docker preflight lands (stack.md#6) |
| 8 | `unknown option '--env-registry'` ← run.sh drifted from the relayer CLI | R | stale: the flag is in neither oxide-relayer/run.sh nor packages/backend/oxide-relayer/src | delete |
| 9 | fund:sipa `at/below deposit fee` → raise --amount or pass --allowBelowFee | R | fundSipaSandbox.ts:197 names the flag in its error | delete |
| 10 | `no wallet is registered as "<tag>.sandbox.oxide"` → check the handle or pass --sipa | R | the fundSipaSandbox.ts message | delete |
| 11 | withdrawal deferred (`l1_operation_deferred`) ← stack predates the price-feed etch | R | dead: every current deploy etches it (DSO:775-800); SU:307-329 refuses older manifests | delete |
| 12 | deposits hang ← no L2 blocks → sandbox:drive-blocks | R | SU:567-584 restarts a missing ticker; SE `sandbox:drive-blocks` | keep as "rerun sandbox:up" |
| 13 | onboarding reverts AA23 ← anvil without P256 | R | SU:197-203 refuses with the same advice | delete |
| 14 | services point at dead contracts after a chain restart | R | SU:290-305 removes a dead manifest itself | delete |
| 15 | v5 source: `Failed to fetch dynamically imported module` ← no v5 bundle; restart with REQUIRE_SOURCE_GENERATIONS=true | R | packages/web-wallet/sourceGenerations.ts:17-25 | one line in migration.md |
| 16 | `Blocked request. This host … is not allowed` ← SANDBOX_PUBLIC_ORIGIN unset or another host | R | SM:77 | keep as a symptom line |
| 17 | `SecurityError` about the RP ID ← page open at a host other than SANDBOX_PUBLIC_ORIGIN | J | — | keep |
| 18 | `VITE_PASSKEY_RP_ID … conflicts with local` ← stale passkey-web dist | E | relyingParty.ts:39 | SKILL.md#25 mechanism |
| 19 | ERR_MODULE_NOT_FOUND Broadcaster.js ← bindings absent → sandbox:up | R | SU:343-398 | delete |

## .claude/skills/run/wallet-flows.md (7404 B)

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | demo mode (`?demo=`) only proves the UI renders; use the real sandbox | J | — | keep |
| 2 | run from the root; open localhost:5173 | R | SU:691 | delete |
| 3 | onboarding click path: /claim/<handle> → Unlock access → Deposit → passkey → Continue → copy → All set! → Help improve → No thanks | R | copy in wallet-features onboarding (*.copy.ts); automated by packages/web-wallet/e2e/support/onboarding.ts | trim to one line + point at the helper |
| 4 | on a laptop the browser offers a phone or a security key | J | — | delete (obvious) or keep |
| 5 | the registration deposit is 15 DAI (5 for an earned tag): `fund:sipa --sipa <addr> --amount 15` | R | sandboxRegistration.ts:17-19 (REGISTRATION_SCHEDULE_DEFAULTS); the 15 and 5 were not checked | keep the command |
| 6 | fund:sipa prints sendEmptyTx while it drives blocks | R | fundSipaSandbox.ts:233-265 | delete |
| 7 | the registration remainder is a deposit, which a frozen migration refunds | J | domain | keep in migration.md |
| 8 | `fund:sipa --tag <h> --amount 100` resolves the SIPA, mints, and drives blocks to the sweep (1-2 min), less the 0.25 DAI fee | R | fundSipaSandbox.ts; DSO:1880 | keep the command |
| 9 | the alternative is Receive → Deposit from wallet on anvil #0; the mint is minter-gated | R | contradicts holdings.md:112 ("the plain sandbox's DAI allows" a browser mint). Unverified: vendor/oxide is not checked out here | delete or fix after checking MintableToken |
| 10 | fund:sipa = oxide:sandbox:fund-sipa; the --sipa and --asset sUSDS mechanics; reads the manifest | R | package.json `fund:sipa`; fundSipaSandbox.ts:278-358 | delete |
| 11 | fund-resolver tops up the resolver's L2 account | R | SE; SU:478-480 | delete |
| 12 | swap-on-withdraw click path | R | e2e/bridge/withdraw-swap.spec.ts | delete |
| 13 | use a recipient you don't sign with (anvil #1); anvil #0 publishes blocks and gets tipped | J | — | keep |
| 14 | the relayer swaps within a couple of 30 s polls | R | oxide-relayer/src/cli/options.ts:15 (30_000 backoff) | delete |
| 15 | rate table: ×0.99 3pool, ETH ×1/3000, DAI 1:1 | R | DSO:810-823 | delete |
| 16 | verify the payout: jq the factory, cast logs EscrowExecuted, cast run | E ✓ | e2e/bridge/withdraw-swap.spec.ts (the doc names it) | delete; name the spec |
| 17 | the escrow is permissionless; **Run swap manually** after 5 minutes | R | copy present in 4 files; 5 min not checked | delete |
| 18 | read the record with `__zkmWalletStorage.read` in an e2e build, then `executeSandboxSwapEscrow.ts <5 args>` | R | executeSandboxSwapEscrow.ts:41 | keep as the one manual fallback line |
| 19 | needs swapEscrowLayout v2; prints SWAP_OUTPUT_DELTA, RELAYER_TIP_PAID, ESCROW_DAI | R | executeSandboxSwapEscrow.ts:107-127 | delete |
| 20 | email paylinks: the wallet makes none; `CLAIMFPC_GAS_REPORT=1 pnpm --filter @obsidion/sdk test:sandbox test/fpc/claimFpcPaylinkExit.sandbox.test.ts` covers them | R | the test file exists; sdk `test:sandbox` | delete |
| 21 | e2e commands: test:e2e, :onboarding (:payments, :bridge, :migration, :savings), one spec | R | WW scripts | delete |
| 22 | specs live in one folder per rail; helpers in e2e/support | R | ls e2e | delete |
| 23 | the folder table (onboarding, payments, bridge, migration) | R | stale/incomplete: e2e/ also has bench, desktop, paylink-swap, preflight and savings | delete |
| 24 | every spec runs live: PRF virtual authenticator over CDP; only CI proving is stubbed | R | e2e/support/browser.ts, wallet.ts (not read line by line) | delete |
| 25 | chain.ts mines and warps over debug RPC | R | e2e/support/chain.ts:96-127 | delete |
| 26 | watch commands (ui, headed, E2E_SLOW_MO, debug, report) | R | WW; PWC:12-14 | delete |
| 27 | HTML report in playwright-report/; trace, video and screenshot in test-results/; retries off | R | PWC:40-68 | delete |
| 28 | a red is a bug: the first failure must carry the evidence | J | policy behind PWC:40 | keep |
| 29 | PW_REUSE_SERVER=1 while iterating on a spec; drop it once you touch app source or an artifact | J | PWC:84 says what; the when is judgment | keep |
| 30 | global setup warps the chain clock to now | R | e2e/support/global-setup.ts:56 | delete |
| 31 | run e2e from packages/web-wallet against the profile on 8083 | R | WW; PWC | delete |

## .claude/skills/run/migration.md (17110 B)

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | overview: refund from frozen A, settle on B | R | rollSandboxPortal.ts:1-5; freezeSandboxPortal.ts:1-6 | delete |
| 2 | terminal layout [A]-[D] (rollup 2 and its block driver held in the foreground) | E | destinationRollup.sh and drive-blocks run in the foreground; SD:41,45 already stop both | script: `sandbox:rollup2` starts both with DETACH (LIB:58); not drafted |
| 3 | roll-portal deploys a second stack (same ERC20 and registry), DAI only, label sandbox-<n> | R | rollSandboxPortal.ts:1-20 | delete |
| 4 | Sky stays on A's deployment | R | rollSandboxPortal.ts (not checked line by line) | delete |
| 5 | writes sandbox.historic.json and moves OXIDE_PORTAL to B | R | rollSandboxPortal.ts:9-11 | delete |
| 6 | fund notes on A before rolling: fund-sipa and fund-asserted read the pinned tuple | R | rollSandboxPortal.ts:14. Stale: no `fund-asserted` target exists | keep "fund A before the roll" |
| 7 | do not re-run oxide:sandbox:deploy or restart mock-oxide-tee after a roll | E | rollSandboxPortal.ts:11 explains; DSO has no guard (no "historic" in DSO) | DSO: refuse when sandbox.historic.json exists |
| 8 | B goes on AZTEC_NODE_URL's rollup; on rollup 2 it adds NamePortal, keeps A's profile version, `--source-node` defaults to :8080 | R | rollSandboxPortal.ts:2-5,21 | delete |
| 9 | the one-rollup operator steps: wipe+up, refund circuits, fund 10, METADATA_MIGRATION roll, freeze, migration-feature | E | no automated one-rollup run (e2e/migration has only detection.spec.ts and frozenTwoRollup.qa.ts) | keep as a 6-command block; optional script `sandbox:migration-setup` |
| 10 | browser: Create payment link 20 …, wait for ≥ $80 | J | manual setup of notes | keep |
| 11 | freeze: `--after-tx` waits for a send | R | freezeSandboxPortal.ts:13-14 | delete |
| 12 | the stand-in canonical rollup; other bridges freeze too; --unprocessed-after semantics; refuses once absorbed | R | freezeSandboxPortal.ts:1-14,177 | delete |
| 13 | on one rollup, step 5's deploys process any earlier deposit, so leave an unprocessed one on the two-rollup path | J | insight | keep |
| 14 | the migration feature is required; the subsidy pays only after the freeze; the wallet re-reads the manifest every 30 s | R | addMigrationFeatureSandbox.ts:9-11; front-core/src/oxide/chainFacts.ts:35 | keep "required" only |
| 15 | browser: Upgrade now → one prompt per record update and refund batch; reload shows no prompt | J | acceptance expectations | keep (trimmed) |
| 16 | timing: tag ~2 min, refunds ~2 min later; B receives in full | J | observation | keep, one line |
| 17 | verify the payout: cast logs of A and B, DAI.balanceOf(A), and the two relations | E | none | script: `pnpm oxide:sandbox:verify-migration` (draft verifyMigrationPayout.ts) |
| 18 | WithdrawalOrRefund topics (flow 1/2/3, recipient), the Deposit key → node_getL1ToL2MessageCheckpoint | R | the event ABI at l1-observer/src/l1_events.ts:31-34 (the third topic is `executor`) | goes into the script |
| 19 | cutover overview (A frozen on rollup 1, B on rollup 2) | R | rollSandboxPortal.ts:2-5 | delete |
| 20 | the cutover operator procedure, steps 2-8 | E ✓ | `pnpm --filter @obsidion/web-wallet test:e2e:qa:two-rollup` runs it ("operator steps included"; e2e/migration/frozenTwoRollup.qa.ts) | keep the step commands only for manual acceptance |
| 21 | step 2: `--skipBlockAdvance` adds no rollup 1 blocks; note the second Sweep tx | R | fundSipaSandbox.ts:233 | keep the command |
| 22 | step 3: destinationRollup.sh starts rollup 2 on the same anvil | R | destinationRollup.sh:1-28 | keep the command |
| 23 | step 4: roll onto rollup 2 (~90 s), two relayers, services restart; refuses while a bridge claim is pending | R | rollSandboxPortal.ts:2-12,301 | keep the command |
| 24 | step 5: migration-feature deploys the executor and subsidy (1000 DAI); --redeploy; sUSDS needs --destination-portal; --help | R | addMigrationFeatureSandbox.ts:9-11,65-118 | keep the command |
| 25 | step 5 domain: no relayer tip; an outdated tag still upgrades; the record update moves the tag; the subsidy pays in B's DAI | J | wallet behavior | trim |
| 26 | step 6: freeze --unprocessed-after prints "froze unprocessed" | R | freezeSandboxPortal.ts:8 | keep the command |
| 27 | step 7: drive rollup 2 with AZTEC_NODE_URL | R | SE `sandbox:drive-blocks` | keep the command |
| 28 | step 8: curl the profile, check nodeUrl per version | R | — | `pnpm sandbox:status` prints the profile versions (draft) |
| 29 | steps 9-11: the browser copy (banner, Upgrade to send, Approve k of N, Keep zk.money open, Upgrade complete, the activity row) | R | wallet-features/src/cutover/cutoverCopy.ts, migration/upgradeCopy.ts; asserted by frozenTwoRollup.qa.ts | trim to the acceptance checks |
| 30 | timing: steps 3-6 < 3 min, settle ~220 s, funds ~2 min later | J | observation | keep, one line |
| 31 | manual acceptance in real Chrome (cancel second prompt, close during last proof, bell row, one Upgrade row, gated actions) | J | the virtual authenticator needs no user activation | keep |
| 32 | verify with the same section; one anvil holds A and B | R | — | `verify-migration` works unchanged |
| 33 | stop: Ctrl-C [D] and [C], then sandbox:down stops both networks | R | SD:39-45 kills 8081/8881 and driveSandboxBlocks, so the Ctrl-C is unnecessary | delete |
| 34 | automated: wipe, `up --no-ticker`, `test:e2e:qa:two-rollup` (~11 min) | R | WW `test:e2e:qa:two-rollup` | keep the command |
| 35 | QA_REFUSE_SECOND / QA_RELOAD_PREPARING / QA_CLOSE_PREPARING | R | frozenTwoRollup.qa.ts | delete (the spec says it) |
| 36 | SDK-level `test:e2e:metadata-settlement` env; CI uses METADATA_TWO_ROLLUP=1 run_test.sh | R | front-core package.json; METADATA_TWO_ROLLUP in 3 files | delete |
| 37 | METADATA_V5_SOURCE=1: v5 source runner, 5.2.0 rollup, bundle first | R | 2 files reference it | delete |
| 38 | order: sign up and fund the source, settle, and freeze every source portal before deploying the destination | J | — | keep |
| 39 | why: the destination deploy updates the shared resolver, controller and operator record | J | — | keep, half a line |
| 40 | AZTEC_NODE_URL targets an existing destination node; start it first | R | SU:256-265 refuses with that advice | delete |
| 41 | PORT_OFFSET=100 → 5160/5170/5171; config stays 8083 | R | SU:400-402,659; DSO PORT_OFFSET | delete |
| 42 | OXIDE_SANDBOX_ADOPT_SHARED_FROM; OXIDE_SANDBOX_NEW_NAME_CORE and when an old manifest needs it | R | DSO | keep the two names, one line |
| 43 | SANDBOX_DAI_ONLY=1 skips Sky on a fresh stack only | R | SU:432,440-441 | delete |
| 44 | v5 bundle: fetch:bundle (exit 2 = none), else aztec-up install 5.2.0 + build:bundle | R | an existing target covers it: `REQUIRE_SOURCE_GENERATIONS=true pnpm bootstrap` (BW:12,235-239); fetch.mjs:39 exits 2 | one line |
| 45 | start the destination wallet with REQUIRE_SOURCE_GENERATIONS=true; it reads the bundle at startup | R | sourceGenerations.ts:17-25 | keep the flag |
| 46 | start the v5 source with WS_NUM_HISTORIC_CHECKPOINTS=0 | J | an Aztec node env var; absent from this repo | keep |
| 47 | drive destination blocks first; one anvil; an enclave per generation; same browser origin; source manifest at its own endpoint | J | — | keep |

## .claude/skills/run/holdings.md (20695 B)

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | run `holdings` and `sandbox:vault` from packages/tooling/sandbox-env | R | SE scripts | keep, one line |
| 2 | the Sky savings layout (mocks, executors, fea-sky-<label>, profile asset, relayer) | R | DSO | delete |
| 3 | vaults: the old path adds holdings.json's vaults via MultiStepExecutor; the roots add none and refuse OXIDE_SANDBOX_VAULTS=1 | R | DSO:2238-2245,1403 | delete |
| 4 | at the current pin vendor/oxide has no etherplan/features, so an old-path deploy with vaults stops | R | lib/etherplan.ts:82; the directory is absent. Implication: vault sections 5-12 and 22 cannot run today, and the fork runbook (old path, VAULTS defaults to 1 at DSO:2238) probably needs OXIDE_SANDBOX_VAULTS=0. Not run | keep one line; check the fork runbook |
| 5 | Etherplan build cache, .etherplan state, fea-multistep-<label>, CREATE2 stand-ins | R | lib/etherplan.ts:3; DSO | delete |
| 6 | vault bridges, fea-vault-<tag>-<label>, MockVault, address vaults, the VAULTS=0 cases | R | DSO:2238; holdings.json; contracts/src/MockVault.sol | delete |
| 7 | sandbox:vault runs as the owner (L1_PRIVATE_KEY, anvil 0); --vault defaults to the first mock | R | sandboxVaultKnobs.ts:4-10,35-38 | delete |
| 8 | the vault command table | R | sandboxVaultKnobs.ts:38 usage. Stale: it omits `cap <n\|max>` | delete (the usage prints it) |
| 9 | `pnpm test:native` runs the mock's forge tests | R | SE `test:native` | delete |
| 10 | steakusdc: MetaMorpho, Psm, fork-only, example numbers | R | holdings.json | delete |
| 11 | moving a vault through `holdings in/out`; ~25 s | R | holdings CLI | delete |
| 12 | a reverting route defers with 30 s→15 min backoff; drops after 14 days; recover | R | relayer options.ts:15, l1_operations/submitter.ts:44; 14 days not checked | delete |
| 13 | the CLI runs the wallet's moves engine (front-core/headless) | R | holdings/session.ts imports (not read in full) | delete |
| 14 | the CLI command table | R | holdings/cli.ts:26-36 USAGE. Stale: it omits `swap --from --into` | delete (USAGE prints it) |
| 15 | --account defaults to `default`; amounts in whole tokens | R | cli.ts:26 | delete |
| 16 | in/out wait and exit 1 unless done; --no-wait; recover refused with move.noRecovery; 20 s tracker | R | cli.ts; move.noRecovery in 13 files | delete |
| 17 | needs the sandbox (8083, node, anvil, enclave, relayer, ticker); CONFIG_PROFILE_URL | R | `no sandbox config at <url>` message; SU:567-584 | delete |
| 18 | .holdings/ belongs to the chain; --wipe and a dead-chain up remove it | R | SD rm .holdings; SU:302-303 | delete |
| 19 | one command at a time per account (the later save wins) | E | no lock in holdings/fileBackend.ts | CLI: take an flock on `.holdings/<account>.lock` (like LIB:25 hold_sandbox_up_lock) |
| 20 | example transcript (38 s) | R | CLI output | delete |
| 21 | pnpm test / test:sandbox / CI via scripts/run_test.sh after make e2e-world; the files; the failure message | R | SE; Makefile:109; scripts/run_test.sh | delete |
| 22 | do not run other Savings/vault moves while the sandbox suites run | J | — | keep |
| 23 | test:sandbox:vault coverage; CI does not run it | R | SE `test:sandbox:vault` | delete |
| 24 | fork: SANDBOX_L1_FORK_URL/BLOCK, start from --wipe, refusals, re-run completes | R | SU:9-10,123-177; sandbox-fork.test.mjs | keep the command |
| 25 | the fork's fee token and Sky are mainnet's (addresses); feature variables | R | lib/sandboxFork.ts | delete |
| 26 | minting: dev accounts made wards; `holdings account fund` makes its key a ward | R | lib/sandboxFork.ts (not read in full) | delete |
| 27 | dev-account delegations cleared; nonces stay | R | SU:180-185 | delete |
| 28 | StateView removed (L2 fee drift) | R | SU:186-189 | delete |
| 29 | one block mined at wall clock | R | SU:190-194 | delete |
| 30 | needs an archive-capable RPC (the chain id 1 check is SU:147-153) | J | — | keep |
| 31 | pin a block after Sky launched; the deploy refuses a fork without USDS/sUSDS | R | lib/sandboxFork.ts; SU:154 | keep "pin a block", half a line |
| 32 | keep a keyed RPC URL secret: anvil logs it, puts it on its command line and in anvil_nodeInfo on 0.0.0.0:8545 | J | LIB:172-175 hides it only in SU's own logs | keep |
| 33 | costs: 133 s, memory, RPC cache, free tier | J | observation | trim to one line |
| 34 | DAI permit fails on a fork (chain-1 domain separator vs 31337) | J | — | keep |
| 35 | a browser-wallet mint reverts on a fork (a plain sandbox allows it) | J | contradicts wallet-flows.md:23 "minter-gated" | keep after the contradiction is resolved |
| 36 | the etched ETH/USD stub answers ETH at $1; other proxy calls revert | R | DSO:775-800 (slot 1 = 1_00000000) | delete |
| 37 | StateView lens reverts | R | SU:188 | delete |
| 38 | share prices drift; skySavings.relayer.test.ts fails on a fork | J | — | keep, one line |
| 39 | sipaRowSweeps.e2e.ts, nodeAccount and moves sandbox tests read mock-only interfaces, so `test:sandbox` is plain-only | E | none | those suites: skip or refuse when `anvil_nodeInfo` reports a forkBlockNumber (as SU:125-128 reads it) |
| 40 | other mainnet vaults are not bridged | R | holdings.json | delete |
| 41 | runbook steps 1-9 with transcripts and timings | E | each command exists; nothing runs the sequence | script: a fork smoke (`holdings account create/fund`, `in`, `out`, `moves`); not drafted |
| 42 | keep the block ticker on a fork | R | SU:23-27 | delete |
| 43 | `out` takes shares | R | cli.ts:30 | delete |
| 44 | the fork's accounts belong to its chain; --wipe removes them | R | SD | delete |
| 45 | needs Docker, Foundry and the .nvmrc Node | R | .nvmrc; SU | delete |

## Inbound links a deletion must update (pr-policy flags broken relative links)

- README.md:31 → stack.md#l1-block-timestamp-interval
- .github/scripts/wait-for-sandbox.sh:5 and SU:421 → stack.md
- SU:10 → holdings.md "Mainnet fork"
- SU:32, internal-docs/account/web-passkey-rps.md:12 and packages/web-wallet/README.md:345 → public-url.md
- packages/web-wallet/README.md:13 → wallet-flows.md#the-web-wallet-e2e-suite
- packages/tooling/sandbox-env/README.md:5, internal-docs/README.md:7 and CLAUDE.md:91 → SKILL.md (the drafts keep it)
- .prettierignore:4 → .claude/skills/run/*.md

The drafts keep holdings.md with a "Mainnet fork" heading, and wallet-flows.md with "The web-wallet e2e suite" heading. The links to stack.md and public-url.md must move: to the SU:421 comment (after the why moves there) and to SM:3-13.

## Also stale outside these files (found while checking)

SU:669 prints `test:e2e:paylink`, which is not a web-wallet script (WW has test:e2e:payments).
