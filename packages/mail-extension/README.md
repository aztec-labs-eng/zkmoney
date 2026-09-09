# @obsidion/mail-extension

A Chrome Manifest V3 extension that finds invoice email in Gmail, checks the DKIM signature on it, and drafts replies.

**It asks for no OAuth scopes and calls no Google API.** It borrows the session of a Gmail tab the user already has open. That is a deliberate product decision, not a shortcut: an app using `gmail.readonly` or `gmail.compose` is subject to Google's OAuth verification and CASA security assessment the moment it is installed domain-wide in a Workspace, and an extension that never touches a Google API is outside all of it.

Several modules make up the extension. This README covers the shared parts: the build, the Gmail session layer, the verifier, the prover seam, and the two seams the other modules plug into.

## Layout

| Path | What it is |
| --- | --- |
| `public/manifest.json` | MV3 manifest. Permissions, the background worker, and the two content scripts. |
| `src/gmail/session.ts` | The `view=om` endpoint. The only file that knows it exists. |
| `src/gmail/pageBridge.ts` | Content script in Gmail's own world. Publishes one string. |
| `src/gmail/content.ts` | Content script in the extension's world. Does the same-origin fetch. |
| `src/gmail/client.ts` | The service worker's side: asks a Gmail tab, gets bytes back. |
| `src/verify/` | DKIM verification as a scan processor, over `@obsidion/mail-core`. |
| `src/prove/` | The prover transport, behind one interface. |
| `src/invoice/` | Invoice extraction: e-invoice XML, embedded PDF, heuristics. |
| `src/background/` | The service worker: message protocol, job state, the scan pump, the entry point. |
| `src/ui/` | The popup. |

## Build

```shell
pnpm i
pnpm --filter @obsidion/mail-extension build
```

`dist/` is then loadable: Chrome → `chrome://extensions` → Developer mode → Load unpacked → pick `dist`. `pnpm dev` is the same build under `--watch`; reload the extension from `chrome://extensions` to pick up a rebuild.

```
dist/manifest.json
dist/popup.html
dist/background/index.js
dist/content/pageBridge.js
dist/content/gmail.js
dist/assets/…
```

`publicDir` is off so the manifest is emitted rather than copied, which leaves the popup document free to be a build input. The content scripts are built by a second config (`vite.content.config.ts`, once per `--mode`) because MV3 content scripts are **classic** scripts: no imports, no exports, one self-contained file each. Rollup's `iife` format takes exactly one entry, hence two invocations.

## Getting the delivered bytes

This is the part that matters, and the part that must never be compromised.

**A DKIM signature covers the exact transmitted octets.** Everything a rendered Gmail page shows has been sanitised, link-rewritten and whitespace-normalised. Hash it and `bh=` will not match, so nothing scraped out of the DOM is provable — and worse, a mismatch produced that way is indistinguishable from a sender's mail having actually been tampered with. There is therefore no DOM fallback anywhere in this codebase. If a message's bytes cannot be had, the extension says so and refuses.

The bytes come from Gmail's own "Show original" endpoint:

```
https://mail.google.com/mail/u/<n>?ik=<key>&view=om&permmsgid=<msgid>
```

**`view=om` is undocumented.** Google can change or withdraw it without notice, and when that happens this extension stops working. That is a known, accepted risk, and it is confined to one file — `src/gmail/session.ts` holds the URL shape, the account-path rule, the inbox-key rule and the check on what came back. Nothing else in the package knows the endpoint exists.

Three pieces are needed and each is found separately:

- **`<n>`, the account.** Read from the tab's own path (`/mail/u/2/`). A path that is not a mailbox is reported as `unexpected-account-path`, never assumed to be account 0 — which would silently read the wrong mailbox on any machine with a second account signed in.
- **`ik`, the session key.** Page JavaScript, in `GLOBALS`. A content script in the isolated world cannot read page variables, so `pageBridge.ts` runs in Gmail's own world, reads it, and parks it on a `data-` attribute. It takes the position the key has always sat in and falls back to shape; when neither finds it the answer is `no-inbox-key`, which means the page state changed.
- **`permmsgid`.** Off the thread DOM (`data-message-id`), with the leading `#` stripped. Message ids are identifiers, not signed content, so reading them from the page costs nothing. The bytes those ids name still come from the raw endpoint and nowhere else.

The fetch itself happens in `content.ts`, inside the page, so it is same-origin and carries the user's Gmail cookies without the extension holding a credential of any kind. The response is checked to open with an RFC 5322 header field before it is accepted: a login page, a quota page and an error page all arrive with a 200.

The bytes cross back to the service worker as base64, because extension messaging is JSON.

### What can go wrong, by name

`SessionFailure` distinguishes them, because only some are the user's to fix:

| Failure | Means |
| --- | --- |
| `no-gmail-tab` | No tab open on mail.google.com. Open one. |
| `unexpected-account-path` | The tab is on Gmail but not on a mailbox path. |
| `no-inbox-key` | Gmail's page state no longer publishes the key where this looks. The page shape changed. |
| `not-a-raw-message` | The endpoint answered with something that is not a message. Signed out, rate limited, or `view=om` withdrawn. |
| `http-error` | The endpoint returned a non-2xx. |
| `content-script-unreachable` | The Gmail tab did not answer. Usually a tab loaded before the extension was installed; reload it. |

### What it cannot do

There is no session-based mailbox search. `SCAN_START` scans the messages the open Gmail tab is showing and nothing else — no query, no paging. A Gmail search is something the user runs in their own tab.

## One verifier

DKIM verification lives in `@obsidion/mail-core`, shared with `@obsidion/invoice-scanner` and `@obsidion/invoice-prover`. This package holds no verifier of its own, and adding one would be the bug that package exists to prevent: the subtleties (header fields consumed bottom-up, the signature's own `b=` emptied at the matching index, folding whitespace around a tag's `=`) are exactly the kind that one implementation gets right and a second does not.

`mail-core` is pure TypeScript. Hashing and RSA arrive through an injected `MailCoreCrypto`, whose default is WebCrypto, so the same verifier runs in this service worker and in Node. DNS is DNS-over-HTTPS through `fetch`, which is why `https://dns.google/*` is in `host_permissions`.

## Proving

`src/prove/` is one interface, `ProverTransport`, and today one implementation of it: `@obsidion/invoice-prover` over HTTP. Local proving in the browser lands as a second implementation beside `remote.ts` and a case in `index.ts`; no caller changes, because no caller knows where proving happens.

The prover is configured at runtime, not baked in:

```ts
import { writeProverConfig } from "./prove"

await writeProverConfig({ where: "remote", baseUrl: "https://prover.example", authToken: "…" })
```

`prover()` throws when nothing is configured. It never falls back — a caller with no prover must say so rather than prove nothing.

## Surviving service worker termination

Chrome kills an MV3 service worker after ~30 seconds idle, and kills any single event handler that runs longer than 5 minutes. Six things make the chain survive it:

1. **Nothing important lives in module scope.** The job — the ids listed but not yet fetched, the counters — is in `chrome.storage.local` (`src/background/state.ts`). A worker that starts from scratch reads it back and carries on.
2. **Work is sliced.** A unit is one listing call or a batch of four raw fetches, and every unit ends with a storage write.
3. **Those writes are also the keep-alive.** Chrome resets the idle timer on any extension API call. A bare `fetch` does not reset it, so a loop that only fetched would be killed mid-scan.
4. **A slice hands back before the 5 minute cap**, and a one-minute `chrome.alarms` watchdog picks up whatever is left. Alarms outlive the worker; they are clamped to a ~30 second floor, which is why the alarm is the recovery net and not the pump itself.
5. **Every unit is idempotent.** A worker killed between writing records and advancing the job refetches that batch on resume. Records are appended keyed by message id, so a redone batch cannot double-count.
6. **Listeners are registered synchronously at the top level of `index.ts`.** The worker is re-evaluated from scratch on every wake-up, and a listener added a tick later misses the very event that woke it.

## Seams

### Message processors

Raw bytes never leave the worker — extension messaging is JSON, so handing megabytes per message to the popup would mean re-encoding all of it. Modules act on the bytes in place instead: default-export a `MessageProcessor` from `src/verify/pipeline.ts` or `src/invoice/pipeline.ts` and the scan picks it up.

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

Whatever `process` returns is stored and broadcast as one of the `outputs` on that message's scan record, so it has to survive JSON: `src/verify/pipeline.ts` drops the signed body (megabytes) and the raw tag map (a `Map`, which would cross as `{}`).

### Popup

`src/background/messages.ts` holds the whole protocol and both sides import it. `request()` calls the worker and rejects with its error text; `onBackgroundEvent()` subscribes to progress.

```ts
import { onBackgroundEvent, request } from "../background/messages"

const session = await request({ type: "SESSION_STATUS" })
if (session.ready) await request({ type: "SCAN_START" })
const stop = onBackgroundEvent((event) => {
  if (event.type === "SCAN_PROGRESS") render(event.progress)
})
```

Requests are `SESSION_STATUS`, `SCAN_START`, `SCAN_STATUS`, `SCAN_CANCEL` and `SCAN_RESULTS`. Events are `SCAN_PROGRESS`, `SCAN_RECORD`, `SCAN_DONE` and `SCAN_ERROR`.

## Known gaps

- **`view=om` is unverified against live Gmail from this repo.** The URL shape, the `GLOBALS` position and the `data-message-id` attribute are all read from Gmail's private page structure and none of them is covered by a test that talks to Gmail. `src/gmail/session.test.ts` pins the pure rules; the rest is a live check.
- Firefox needs a shim. The flow is portable but the calls are not: Firefox exposes the promise-based extension APIs as `browser`, and MV3 there wants `background.scripts` rather than a service worker. `world: "MAIN"` content scripts are also Chrome 111+.
- Reply drafts are not implemented. Composing through the session would mean driving Gmail's own compose UI, which is a different problem from reading bytes.
- The popup is not joined to scan results: nothing turns a `ScanRecord` into an `InvoiceRow` yet.
- Scan records are capped at the most recent 500, to stay well inside the `storage.local` quota.
