# @obsidion/mail-extension

A Chrome Manifest V3 extension that finds invoice email in Gmail, checks the DKIM signature on it,
and drafts replies.

**It asks for no OAuth scopes and calls no Google API.** It borrows the session of a Gmail tab the
user already has open. That is a deliberate product decision, not a shortcut: an app using
`gmail.readonly` or `gmail.compose` is subject to Google's OAuth verification and CASA security
assessment the moment it is installed domain-wide in a Workspace, and an extension that never
touches a Google API is outside all of it.

Several modules make up the extension. This README covers the shared parts: the build, the Gmail
session layer, the verifier, the prover seam, and the two seams the other modules plug into.

## Layout

| Path                      | What it is                                                                       |
| ------------------------- | -------------------------------------------------------------------------------- |
| `public/manifest.json`    | MV3 manifest. Permissions, the background worker, and the two content scripts.   |
| `src/gmail/session.ts`    | The `view=om` endpoint. The only file that knows it exists.                      |
| `src/gmail/pageBridge.ts` | Content script in Gmail's own world. Publishes one string.                       |
| `src/gmail/content.ts`    | Content script in the extension's world. Does the same-origin fetch.             |
| `src/gmail/client.ts`     | The service worker's side: asks a Gmail tab, gets bytes back.                    |
| `src/verify/`             | DKIM verification as a scan processor, over `@obsidion/mail-core`.               |
| `src/prove/`              | The prover transport, behind one interface.                                      |
| `src/invoice/`            | Invoice extraction: e-invoice XML, embedded PDF, heuristics.                     |
| `src/background/`         | The service worker: message protocol, job state, the scan pump, the entry point. |
| `src/ui/`                 | The popup.                                                                       |

## Build

```shell
pnpm i
pnpm --filter @obsidion/mail-extension build
```

To rebuild circuit archives with the pinned compiler optimization, run `pnpm build:circuits:fast` from this package. It retains all compiler checks and leaves the installed `nargo` unchanged. See [the compiler build instructions](scripts/noir/README.md) and [measured results](../../docs/paylink/pdf-compile-profile.md).

`dist/` is then loadable: Chrome → `chrome://extensions` → Developer mode → Load unpacked → pick
`dist`. `pnpm dev` is the same build under `--watch`; reload the extension from
`chrome://extensions` to pick up a rebuild.

```
dist/manifest.json
dist/popup.html
dist/background/index.js
dist/content/pageBridge.js
dist/content/gmail.js
dist/assets/…
```

`publicDir` is off so the manifest is emitted rather than copied, which leaves the popup document
free to be a build input. The content scripts are built by a second config
(`vite.content.config.ts`, once per `--mode`) because MV3 content scripts are **classic** scripts:
no imports, no exports, one self-contained file each. Rollup's `iife` format takes exactly one
entry, hence two invocations.

## Paying through the wallet

For a bank invoice, the extension builds the complete email/PDF witness and payout proof, then creates `/invoice-pay#…`. New links reference a proof package held in the extension's session storage. The wallet reads it directly through [Chrome external messaging](https://developer.chrome.com/docs/extensions/develop/concepts/messaging#external-webpage), validates the link against that package, and derives the dedicated `PaylinkInvoice` escrow's terms locally. The selected RPC is checked against the wallet's L1 chain, rollup address and rollup version; its latest block supplies the invoice clock. The wallet's own profile supplies the token, and its L1 RPC supplies the current portal deduction.

The payer opens the link in the same Chrome profile, continues with their passkey if needed, reviews the payment, and authorizes one sponsored transaction that funds and claims the escrow. The wallet reports the transaction directly to the extension. The extension prepares the link from Bridge's verified signed delivery: the proof's public inputs supply the deposit instructions, and the transfer's signed creation time starts the client's funding window (15 minutes by default; set `VITE_TRANSFER_FRESHNESS_SECONDS` at build time to match the deployment's policy). Before offering payment, the existing transfer-status API must confirm that the transfer is still awaiting its first payment. Link preparation calls neither `/handoff` nor `/handoff-transfer`. Bridge transfer creation, signed webhook delivery, invoice filing/quoting and live status reads still use the service, which holds the Bridge credentials. Older version 1 links remain readable through their service-backed proof store. Bank settlement completes when Bridge receives the withdrawal; a submitted transaction is not confirmation that the supplier has been paid.

The wallet must use the same network and hold the settlement token. Its deployment profile must include `paylinkInvoice`, `invoiceNullifiers` and ClaimFPC configuration. Set `VITE_WALLET_ORIGIN` when building the extension; its development default is `http://localhost:5173`. This origin is also the only website permitted to read local handoffs, and passkey authentication happens there. Rebuild and reload the extension and update the wallet. A copied version 2 link needs this installed extension and browser session; it is not a cross-device link. When the funding window expires, “Try again” creates a fresh transfer and re-proves its payout while retaining the invoice proof.

An incomplete PDF proof shows the saved content-stream, page or objects failure before payout proving begins. A completed email-body proof alone does not mark the PDF invoice as proved. Re-proving cannot resolve an unsupported PDF structure or an unfinished proof join.

PDF handoffs use `pdf-bound-v3`: the bound leaves parse the MIME envelope so the PDF proves inside an ordinary email, continuous base64 leaves bind every decoded PDF byte, the browser folds the body to one root, and one authenticated stream and complete text root cover each page. The objects root publishes four fields and the new `claim_pdf` caller consumes that statement. The SDK and wallet refuse older PDF formats before payment construction. The legacy backend payment route directs bound PDFs to the browser-wallet handoff. See [the PDF proof status and supported profile](../../docs/paylink/pdf-invoice-proof.md) for validation results and remaining release checks.

### Mainnet contracts

From this package, preview or run the existing monorepo contract deployer:

```sh
pnpm deploy:mainnet:dry --nodeUrl <mainnet-aztec-node> --l1RpcUrl <ethereum-mainnet-rpc>
pnpm deploy:mainnet --nodeUrl <mainnet-aztec-node> --l1RpcUrl <ethereum-mainnet-rpc>
```

The dry run prints arguments and sends no transactions. The deploy command runs the full idempotent contract deployment; it requires the toolchain, built artifacts and funded operator credentials described in [the mainnet runbook](../../docs/deploy-runbook.md). It does not deploy the wallet website, invoice service or Bridge infrastructure. Both invoice contracts are initializerless and registered by the payer's PXE; the published profile states their class IDs for the service and tooling, and the wallet pays from its bundled artifact whether or not the profile names them. Set `MANIFEST_SLICE_PATH` and `DEPLOY_SOURCE_COMMIT` as a pair to emit the deployment envelope for the profile publishing pipeline, then publish that profile for the wallet and service to consume.

Before building a release, generate the escrow's class constants for the target withdrawal rail and the portal's effective funding deduction. The checked-in `ethereum/usdc` and zero deduction are not mainnet configuration discovery. From the repository root, after building the other contracts:

```sh
pnpm build-contracts -c invoice_nullifiers
ESCROW_FUNDING=ethereum/usdc ESCROW_FUNDING_CUT=<effective-cut-in-token-base-units> pnpm --filter @obsidion/sdk escrow:admission
pnpm build-contracts -c paylink_invoice
pnpm build:backend
```

Choose the actual Bridge funding currency and rail in `ESCROW_FUNDING`. The effective cut is the portal's `FPC_FUNDING_CUT`, or zero while its `$frozen()` flag is set, matching the wallet's calculation. The wallet bundle and deployment profile must come from these same artifacts. Circuit archive changes also require `pnpm escrow:keys` in this package before compiling the escrow. PDF payment still depends on the PDF proof lanes being admitted by that build. A plain `pnpm build-contracts` leaves this extension's proving circuits out, since each takes about 30 GB to compile; `EXTENSION_CIRCUITS=only pnpm build-contracts` builds them and nothing else, which is also how CI builds them, on a runner of their own.

## Getting the delivered bytes

This is the part that matters, and the part that must never be compromised.

**A DKIM signature covers the exact transmitted octets.** Everything a rendered Gmail page shows has
been sanitised, link-rewritten and whitespace-normalised. Hash it and `bh=` will not match, so
nothing scraped out of the DOM is provable — and worse, a mismatch produced that way is
indistinguishable from a sender's mail having actually been tampered with. There is therefore no DOM
fallback anywhere in this codebase. If a message's bytes cannot be had, the extension says so and
refuses.

The bytes come from Gmail's own "Show original" endpoint:

```
https://mail.google.com/mail/u/<n>?ik=<key>&view=om&permmsgid=<msgid>
```

**`view=om` is undocumented.** Google can change or withdraw it without notice, and when that
happens this extension stops working. That is a known, accepted risk, and it is confined to one file
— `src/gmail/session.ts` holds the URL shape, the account-path rule, the inbox-key rule and the
check on what came back. Nothing else in the package knows the endpoint exists.

Three pieces are needed and each is found separately:

- **`<n>`, the account.** Read from the tab's own path (`/mail/u/2/`). A path that is not a mailbox
  is reported as `unexpected-account-path`, never assumed to be account 0 — which would silently
  read the wrong mailbox on any machine with a second account signed in.
- **`ik`, the session key.** Page JavaScript, in `GLOBALS`. A content script in the isolated world
  cannot read page variables, so `pageBridge.ts` runs in Gmail's own world, reads it, and parks it
  on a `data-` attribute. It takes the position the key has always sat in and falls back to shape;
  when neither finds it the answer is `no-inbox-key`, which means the page state changed.
- **`permmsgid`.** Off the thread DOM (`data-message-id`), with the leading `#` stripped. Message
  ids are identifiers, not signed content, so reading them from the page costs nothing. The bytes
  those ids name still come from the raw endpoint and nowhere else.

The fetch itself happens in `content.ts`, inside the page, so it is same-origin and carries the
user's Gmail cookies without the extension holding a credential of any kind. The response is checked
to open with an RFC 5322 header field before it is accepted: a login page, a quota page and an error
page all arrive with a 200.

The bytes cross back to the service worker as base64, because extension messaging is JSON.

### What can go wrong, by name

`SessionFailure` distinguishes them, because only some are the user's to fix:

| Failure                      | Means                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `no-gmail-tab`               | No tab open on mail.google.com. Open one.                                                                     |
| `unexpected-account-path`    | The tab is on Gmail but not on a mailbox path.                                                                |
| `no-inbox-key`               | Gmail's page state no longer publishes the key where this looks. The page shape changed.                      |
| `not-a-raw-message`          | The endpoint answered with something that is not a message. Signed out, rate limited, or `view=om` withdrawn. |
| `http-error`                 | The endpoint returned a non-2xx.                                                                              |
| `content-script-unreachable` | The Gmail tab did not answer. Usually a tab loaded before the extension was installed; reload it.             |

### What it cannot do

There is no session-based mailbox search. `SCAN_START` scans the messages the open Gmail tab is
showing and nothing else — no query, no paging. A Gmail search is something the user runs in their
own tab.

## One verifier

DKIM verification lives in `@obsidion/mail-core`, shared with `@obsidion/invoice-scanner` and
`@obsidion/invoice-prover`. This package holds no verifier of its own, and adding one would be the
bug that package exists to prevent: the subtleties (header fields consumed bottom-up, the
signature's own `b=` emptied at the matching index, folding whitespace around a tag's `=`) are
exactly the kind that one implementation gets right and a second does not.

`mail-core` is pure TypeScript. Hashing and RSA arrive through an injected `MailCoreCrypto`, whose
default is WebCrypto, so the same verifier runs in this service worker and in Node. DNS is
DNS-over-HTTPS through `fetch`, which is why `https://dns.google/*` is in `host_permissions`.

## Proving

`src/prove/` is one interface, `ProverTransport`, and two implementations of it. `remote.ts` posts
the message to `@obsidion/invoice-prover`. `local.ts` proves it in the browser and sends nothing,
which is the whole point of the product: the mail never reaches a server.

```ts
import { writeProverConfig } from "./prove"

await writeProverConfig({ where: "local" })
await writeProverConfig({ where: "remote", baseUrl: "https://prover.example", authToken: "…" })
```

`prover()` throws when nothing is configured. It never falls back — a caller with no prover must say
so rather than prove nothing.

### Why local proving splits the body

The monolithic invoice circuit is 11,131,635 gates, measured on today's sources. Measured in Chromium against `@aztec/bb.js` v5.2.0, ~1.8M is a hard ceiling and it is one wasm linear memory, not the machine: 1,800,718 gates proves with 33 MiB of 4,096 to spare, 2,001,453 fails inside wasm, and threads do not move it. Process RSS is a larger number than that cap and 7-8 GiB is ordinary, because the V8 heap holds the circuit JSON and the witnesses beside it. So the body scan is split into per-chunk leaves, each its own standalone UltraHonk proof (`packages/contracts/circuits/invoiceTree`), and `src/prove/tree/` drives it.

That 11.1M is 18% BELOW the same circuit a day earlier, because promoting the DKIM verifier into a lib crate and narrowing the classifier's label table both cut it. It still cannot be run: `zkEmail/Prover.toml` lists a `[return]` block from before `InvoiceClaim` gained `iban_hash`, and its input values no longer satisfy the circuit, so the monolith compiles and neither executes nor proves. Nothing in the repo regenerates that fixture. Any native comparison against it is therefore a historical figure rather than one this tree can reproduce.

A text body of `n` chunks costs `n` leaf proofs. A bound PDF body additionally folds through `n - 1` browser nodes to one root, keeping the transaction's body-verification cost fixed. Peak wasm memory is governed by the largest single circuit; total process memory also includes cached artifacts and witnesses.

### The escrow verifies the evidence

Text invoices use the existing body leaf folds. PDF invoices use `claim_pdf` and one complete bound body root plus the authenticated objects, per-page stream and page roots. Every PDF page folds to one root before the handoff. The caller replays the committed candidate set, applies the existing fixed scorer and ambiguity margin, checks the DKIM body hash and joins the chosen fields to the signed payout. Learned labels remain advisory.

The pay page runs the same replay and scorer before any payment exists (`src/pay/proved.ts` over `src/prove/tree/score.ts`, a mirror of `invoice_escrow::score::pick` pinned to the circuit's own vectors). Once a proof closes, the page opens its candidate records against the published chain, picks the total and currency the escrow will, and reduces the published destination state to the account hash. Those are the figures the transfer is created for, the payout is proved against and the wallet is handed; what the reader extracted is shown beside them as read, and a disagreement blocks the press rather than being resolved either way.

The measured transaction limit is ECCVM capacity, not the older estimate based on the goblin op queue. The PDF caller has eleven fixed recursive slots including payout. The [PDF proof document](../../docs/paylink/pdf-invoice-proof.md#browser-and-transaction-budgets) separates these slots from browser leaf counts and records what has actually been proved.

### Where proving can run, measured

| context            | `crossOriginIsolated` | threads    | `chrome.storage` | verdict                       |
| ------------------ | --------------------- | ---------- | ---------------- | ----------------------------- |
| extension page     | true                  | every core | yes              | works, and dies with its tab  |
| offscreen document | true                  | every core | **no**           | works, and outlives every tab |
| content script     | false                 | 1          | yes              | no `SharedArrayBuffer`        |
| service worker     | —                     | —          | yes              | no `Worker` at all            |

So proving lives in `prove.html`, which the background worker opens as an offscreen document
(`src/prove/offscreen/`, `src/prove/queue/`) and which a developer can also open directly as an
extension page. Three manifest keys make it possible and all three are load-bearing:
`cross_origin_embedder_policy: require-corp` and `cross_origin_opener_policy: same-origin` buy
`SharedArrayBuffer` and therefore threads, and a `content_security_policy.extension_pages` carrying
`'wasm-unsafe-eval'` is what stops MV3's default CSP blocking `WebAssembly.compile` outright.

### What a browser run costs

Chromium 149, 16 threads, one proof at a time, against the circuits as compiled on 2026-09-09
(`bb gates`: leaf 1,465,522, leaf_final 1,579,557):

```
leaf        execute 10.2s   prove 17.9s   verify 7.7s
leaf_final  execute  9.8s   prove 16.1s   verify 9.7s
```

| body     | proofs | wall time | peak RSS, largest process |
| -------- | ------ | --------- | ------------------------- |
| 2 chunks | 2      | 121 s     | 4,698 MiB                 |
| 5 chunks | 5      | 325 s     | 4,668 MiB                 |

Peak memory is flat across a body 3.9x longer and 3x the proofs, which is the claim the whole design
buys. Time is linear in the chunk count, so budget minutes and not seconds.

Fewer threads does not buy headroom. The same two-chunk body at 4 threads takes 228 s instead of 121
s and peaks at 4,434 MiB instead of 4,698 — 1.9x the time for 5.6% of the memory. Peak is the
circuit's own wasm heap, not per-thread stacks, so a machine that cannot afford ~4.7 GiB cannot be
rescued by turning threads down. A phone browser is out of scope for the same reason: bb.js caps iOS
at 1024 MiB.

In the offscreen document, with no tab open anywhere and the same 16 threads, a two-chunk body is
158 s of tree and 167 s of wall, and a one-chunk body 122 s. The second job in a queue costs 57 s for
that same one-chunk body: the document keeps its CRS, its parsed artifacts and its three verification
keys across jobs, which is why one document works the whole queue rather than one per invoice.

The first run also downloads the 2^21 CRS, 64 MiB, which bb.js caches in IndexedDB per origin — a
cold run costs about 25 s more than a warm one. The compiled circuits are bundled as extension
assets (`dist/circuits/`) rather than fetched, because MV3 forbids remote code and the vk hashes the escrow admits are hashes of those exact files.

### Proving in the background

A tree is minutes: 158 s for a two-chunk body, and the eleven-leaf ceiling is closer to a quarter of
an hour. No reader waits on a page for that, so nothing about a run belongs to one. The pay page
starts a proof, and can then be closed; reopening it reattaches to the run or shows the proof that
finished while it was shut.

**The document, for its lifetime rather than its threads.** An offscreen document opened for
`WORKERS` has no lifetime limit — `extensions/browser/api/offscreen/lifetime_enforcer_factories.cc`
gives every reason but `AUDIO_PLAYBACK` an enforcer whose `IsActive()` returns true unconditionally —
and it is explicitly independent of the service worker that created it. What matters most is that it
is not a tab: `document.visibilityState` reads `visible`, so none of Chrome's hidden-tab machinery
reaches it. Measured with no tab open anywhere: an idle document still there after 13 minutes, and a
working one holding a one-second timer to the second while its busy loop got every millisecond it
asked for.

**A tab cannot do this.** It dies when the reader closes it, and long before that Chrome starts
working against it: timers in a page hidden for five minutes are throttled to one check a minute, and
a hidden, silent, CPU-heavy page is a freezing candidate on Energy Saver — which blocks its dedicated
workers, where bb.js does all of its work. Nor is the move a trade: the same two-chunk body in one
session is 193 s of tree in a foreground tab and 180 s in the offscreen document with no tab open at
all, which is to say the difference is the machine's noise and not the renderer's priority.

**The document holds no pen.** `chrome.storage` is undefined in an offscreen document; `chrome.runtime`
is the only extensions API it gets. So the document reports and the worker writes
(`src/background/proveQueue.ts`), which is also what keeps the worker alive: a message from the
document resets its 30-second idle timer, and a message to a worker that has already gone is what
starts it again.

**Pull, never push.** The document asks for the next job when it is ready for one, and every report it
sends is complete on arrival, so a worker killed between two of them costs nothing. A worker that
instead held a response channel open for a whole tree would lose the proof: Chrome kills a single
request that runs past five minutes, and a tree runs longer than that.

**The watchdog.** A `prove.resume` alarm, once a minute while anything is outstanding, reopens the
document and hands the job back if the document went away mid-proof — nothing else would, because an
offscreen document registers no lazy listeners and is never respawned by an event. A job is handed
back at most three times.

**Started by the read, not by a press.** Every message the extension reads is a candidate: the card
asks the worker to verify the invoice on screen, and that same read queues the proof of it. A mailbox
scan queues on the same rule. By the time a reader presses Pay, the proof can already exist — from
the read to the job is about 160 ms, and to the first progress the same again.

The rule is exactly the one that puts a Pay button on the card, so a message that cannot be paid is
never one being proved: a DKIM signature that verified over these bytes AND is organizationally
aligned with From, and a total the classifier will stand behind. An unaligned pass is the mail
platform's word rather than the supplier's, and a total the classifier could not separate from a
rival is one no proof will ever carry.

**Three outstanding jobs.** A proof is minutes of every core and a mailbox holds hundreds of
messages, so the cap is on what is OUTSTANDING — queued or running — rather than on what a read
found, and later invoices take their turn as these finish. Admissions are serialized, so the cap
holds against a scan that fetches four messages at once and checks it from all four. Nothing already
queued is evicted to make room: the work is minutes long and dropping an almost-finished proof for a
newer one spends them for nothing. A message already in the queue is never queued twice, and a
failed one is not retried by a later read. Pressing Prove on the pay page is not held to the cap —
that is a reader asking for one invoice, not a mailbox queueing itself.

**Progress, wherever the reader is.** Both the worker and the document write the queue in
`chrome.storage.local`, so `chrome.storage.onChanged` is the one channel the in-thread card, the
popup and the pay page share (`src/prove/queue/watch.ts`). Each shows the same line — the prover's
own stage, the chunk being worked on, and the elapsed time, e.g. `Proving 3 of 9, 42s` — and a
finished proof as finished, a failed one with its reason. None of them needs a page to have been open
when the run started.

**Where a job proves.** Browser proving is the default. `prover.config` in `chrome.storage.local` selects a remote prover only when the reader explicitly configures one; the queue does not discover a service or upload signed message bytes automatically. A configured `remote` prover receives the signed body, while `local` keeps proving in the offscreen browser document. The pay page's **Prove again in this browser** button switches to local proving before starting a fresh run, so an older service cannot repeat a PDF parser refusal that the bundled circuits now support.

**Which wallet a payment opens in.** `wallet.config` in `chrome.storage.local` names the wallet origin the pay page hands a payment to; absent, the build's `VITE_WALLET_ORIGIN`. The popup's wallet setting writes it. A wallet page can only answer the extension from an origin the manifest admits (`externally_connectable`, from `VITE_WALLET_ORIGINS` at build time, by default the build's wallet plus any local port), and the setting says so when an origin is outside that.

**Saved PDF results after an update.** Jobs record `PDF_PROOF_REVISION` from `src/prove/queue/store.ts`. Opening a PDF's pay page refreshes results from older revisions, including incomplete results that were stored as finished jobs. Starting the replacement clears its previous result. A current-revision refusal remains visible until explicitly retried, so an unsupported PDF cannot cause an automatic retry loop. Bump this revision when PDF planning or admitted circuits change. Reload the unpacked extension in `chrome://extensions` after rebuilding; reloading only the pay tab does not replace Chrome's background worker.

**What is stored, and what it costs.** The queue, its progress and the finished proofs live in
`chrome.storage.local`: `prove.index`, `prove.job.<id>`, `prove.body.<id>` and `prove.result.<id>`. A
proof is the product, not a summary — 410 fields and a claim per leaf, 84 KB for a two-chunk proof and
323 KB for one built at the eleven-leaf ceiling, against a 10 MB quota with no per-item cap. Both
figures are measured, the second across `sendMessage` as well as in storage. Six proofs
are kept, oldest dropped first, and a body is dropped the moment its proof exists.

**What still loses work.** A document that dies mid-proof costs its whole job, not the leaf it was on:
the watchdog hands the job back and the body is proved from its first chunk again, because nothing
stores a leaf until the tree is finished. On an eleven-leaf body that is a quarter of an hour. A
browser quit costs the same, and resumes from `onStartup`. If the finished proof cannot be handed to
the worker at all, after five tries backing off, it is lost and the watchdog runs the job again. And
an extension update clears the alarm, so a job left mid-proof by one waits for the next request the
worker handles — `index.ts` picks the queue back up once per worker life — or for a browser restart.

### A recursive verification decides nothing at proving time

`verify_proof_with_type` does not check a proof where it is written. It reduces the proof to a pairing check and defers it into the verifier's own accumulator, so the escrow would build a transaction over a leaf proof that does not verify, and the lie would surface only when somebody checked the transaction's own proof.

So `orchestrate.ts` verifies every proof where it makes it. Doing it once at the end would be cheaper and would still catch the lie, but it would report a whole invoice as broken instead of naming the chunk.

### Running it

```shell
pnpm test                                     # everything that does not prove
pnpm test:prove                               # the leaves against the compiled circuits, in Node
pnpm e2e                                      # the whole demo chain: test/e2e/README.md
PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright pnpm build && pnpm test:browser
```

`INVOICE_TREE_DIR` pins the circuits, for both the build and the Node tests — worth setting while another lane is recompiling them, because a leaf artifact that changes mid-run changes its vk hash and the escrow stops admitting it.

`test/browser/prove.spec.ts` serves the built `dist/` over a local origin, which is enough to measure
the prover: the isolation headers the server sends are read out of the built manifest, so a manifest
that stops asking for them makes the run fail the way the extension would. `background.spec.ts`,
`autoProve.spec.ts` and `payChain.spec.ts` install the extension for real, because `chrome.offscreen`
exists nowhere else — `--load-extension` does work headless, with Playwright's `chromium` channel
rather than its headless shell, which carries no extension support at all. The two things an
installed extension cannot reach in a test are stubbed inside its own service worker by
`harness.ts` — the Gmail tab it borrows a session from, and the DNS-over-HTTPS lookup that resolves
the signing key. Everything between them is production code.

Two traps, both of which cost hours before they were written down:

- **The runs serve `dist/` and none of them rebuilds it.** Run `pnpm build` first or measure a stale
  extension.
- **`pnpm build` is necessary and not sufficient.** Chrome keeps an extension's MV3 service worker
  across launches of a persistent profile: pages reload from disk, the worker does not, so a green
  run can be a measurement of the previous build's worker. `harness.ts` stamps each profile with the
  `background/index.js` it was registered against and drops any profile stamped against a different
  one, on every way into a browser — which is also what keeps the 64 MiB CRS across runs of one
  build.

### Current limitations

The fixed scorer and DKIM verifier are implemented; they are exercised by the escrow tests. The new bound PDF path has a strict MIME and PDF profile, and unsupported or ambiguous invoices fail closed. See [the PDF proof status](../../docs/paylink/pdf-invoice-proof.md#what-is-left) for the remaining proof and local settlement validation. Proving an invoice is distinct from a provider completing its payout.

## Surviving service worker termination

Chrome kills an MV3 service worker after ~30 seconds idle, and kills any single event handler that
runs longer than 5 minutes. Six things make the chain survive it:

1. **Nothing important lives in module scope.** The job — the ids listed but not yet fetched, the
   counters — is in `chrome.storage.local` (`src/background/state.ts`). A worker that starts from
   scratch reads it back and carries on.
2. **Work is sliced.** A unit is one listing call or a batch of four raw fetches, and every unit
   ends with a storage write.
3. **Those writes are also the keep-alive.** Chrome resets the idle timer on any extension API call.
   A bare `fetch` does not reset it, so a loop that only fetched would be killed mid-scan.
4. **A slice hands back before the 5 minute cap**, and a one-minute `chrome.alarms` watchdog picks
   up whatever is left. Alarms outlive the worker; they are clamped to a ~30 second floor, which is
   why the alarm is the recovery net and not the pump itself.
5. **Every unit is idempotent.** A worker killed between writing records and advancing the job
   refetches that batch on resume. Records are appended keyed by message id, so a redone batch
   cannot double-count.
6. **Listeners are registered synchronously at the top level of `index.ts`.** The worker is
   re-evaluated from scratch on every wake-up, and a listener added a tick later misses the very
   event that woke it.

## Seams

### Message processors

Raw bytes never leave the worker — extension messaging is JSON, so handing megabytes per message to
the popup would mean re-encoding all of it. Modules act on the bytes in place instead:
default-export a `MessageProcessor` from `src/verify/pipeline.ts` or `src/invoice/pipeline.ts` and
the scan picks it up.

```ts
import type { MessageProcessor } from "../background/pipeline"

const processor: MessageProcessor = {
  name: "dkim",
  async process({ id, threadId, bytes }) {
    return summarise(await verifyMessage(bytes))
  },
}
export default processor
```

Whatever `process` returns is stored and broadcast as one of the `outputs` on that message's scan
record, so it has to survive JSON: `src/verify/pipeline.ts` drops the signed body (megabytes) and
the raw tag map (a `Map`, which would cross as `{}`).

### Popup

`src/background/messages.ts` holds the whole protocol and both sides import it. `request()` calls
the worker and rejects with its error text; `onBackgroundEvent()` subscribes to progress.

```ts
import { onBackgroundEvent, request } from "../background/messages"

const session = await request({ type: "SESSION_STATUS" })
if (session.ready) await request({ type: "SCAN_START" })
const stop = onBackgroundEvent((event) => {
  if (event.type === "SCAN_PROGRESS") render(event.progress)
})
```

Requests are `SESSION_STATUS`, `SCAN_START`, `SCAN_STATUS`, `SCAN_CANCEL` and `SCAN_RESULTS`. Events
are `SCAN_PROGRESS`, `SCAN_RECORD`, `SCAN_DONE` and `SCAN_ERROR`.

### Service credential

Every call the pay page makes to the invoice service is signed (`src/pay/credential.ts`): an Ed25519 key made on first use, kept in `chrome.storage.local`, over the endpoint preimage the service's gate hashes. The service refuses every request until an operator registers the public half, so the popup's Service section shows it with the command to run from `packages/backend/invoice-scanner`: `pnpm credential:register <tenant> <publicKey>`. WebCrypto Ed25519 is what sets `minimum_chrome_version` to 137.

## Known gaps

- **`view=om` is unverified against live Gmail from this repo.** The URL shape, the `GLOBALS`
  position and the `data-message-id` attribute are all read from Gmail's private page structure and
  none of them is covered by a test that talks to Gmail. `src/gmail/session.test.ts` pins the pure
  rules; the rest is a live check.
- Firefox needs a shim. The flow is portable but the calls are not: Firefox exposes the
  promise-based extension APIs as `browser`, and MV3 there wants `background.scripts` rather than a
  service worker. `world: "MAIN"` content scripts are also Chrome 111+.
- Reply drafts are not implemented. Composing through the session would mean driving Gmail's own
  compose UI, which is a different problem from reading bytes.
- The popup is not joined to scan results: nothing turns a `ScanRecord` into an `InvoiceRow` yet.
- Scan records are capped at the most recent 500, to stay well inside the `storage.local` quota.
