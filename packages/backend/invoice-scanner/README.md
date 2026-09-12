# @obsidion/invoice-scanner

A business points this service at its accounts-payable mailbox. It scans for invoices, verifies each
one against the sender's DKIM signature, extracts the payable total, and serves a digest the wallet
renders: five invoices, this much, these payees. **Paying happens in the wallet; proving happens in
the prover service; this service finds and describes.**

Server-side is deliberate. The customer is a business and invoice contents are not what is being
kept private — the payment is, and that is on chain.

## Scope and verification: read this before you plan a launch

The service asks for exactly one scope, `https://www.googleapis.com/auth/gmail.readonly`, and Google
classifies it **restricted**. That word decides how this product can ship.

- **Public distribution** (any Google account may connect) requires Google's OAuth verification
  **plus an annual CASA (Cloud Application Security Assessment) Tier 2 security assessment**, paid
  and repeated every year, with an assessor reviewing how mail data is stored, encrypted and
  deleted. Until it passes, the app is capped at 100 test users and every consent screen carries an
  unverified-app warning.
- **Deployment inside a Workspace domain**, where the customer's own admin grants the scope to an
  internal app (domain-wide delegation, or an internal-audience OAuth client), needs **neither**.
  The admin's grant is the authorisation, so there is no verification queue and no CASA bill.

This is a product decision, not a compliance footnote: one path costs an annual audit and gates the
launch, the other lands per customer with an admin's approval. The mailbox this service was built
against is Workspace-hosted, and the internal path is the one to design for first.

The OAuth client is a **web server application** — authorisation code flow with a client secret and
a refresh token — not an installed or device app. The redirect URI is registered on the client and
must match `INVOICE_SCANNER_GOOGLE_REDIRECT_URI` byte for byte.

## The refresh token is the blast radius

One refresh token here reads a customer's entire accounts-payable mailbox, for as long as nobody
revokes it, and it does not expire on its own. One row is one whole business's mail. The handling
follows from that:

- **Encrypted at rest** (AES-256-GCM, `src/auth/tokenCrypto.ts`) under a key that lives in config
  and never in the database, with the tenant as AAD so a ciphertext lifted into another tenant's row
  fails to open. A database dump on its own is not a mailbox.
- **Never logged and never returned over HTTP.** `/auth/status` answers with mailbox, scopes and
  timestamps only.
- **Access tokens stay in memory.** They live an hour; persisting them would be a second copy of the
  long-lived credential for no gain.
- **A dead grant is dropped, not retried.** `invalid_grant` (consent withdrawn, password changed,
  six months idle) clears the stored credential, keeps the row so an operator can see which mailbox
  stopped and why, and answers `reason: reauth_required`.
- **Revocation goes to Google first.** A local-only forget would leave a live grant nobody can see.

## Connecting a mailbox

Every route but the callback is operator-only, gated by `INVOICE_SCANNER_ADMIN_TOKEN` as a bearer
token: these routes hand out and destroy access to a customer's mail, and no end user ever calls
them. The callback is Google's browser redirect, so it authenticates itself — a signed `state` plus
an HttpOnly PKCE cookie whose nonce must match it, which is what proves this browser started the
flow.

```mermaid
sequenceDiagram
  participant Op as Operator
  participant S as invoice-scanner
  participant G as Google

  Op->>S: GET auth google start (bearer admin token)
  S-->>Op: 302 to consent, state signed, PKCE cookie set
  Op->>G: consent as the mailbox owner
  G-->>S: GET auth google callback with code and state
  S->>S: verify state, match the cookie nonce
  S->>G: exchange code with client secret and PKCE verifier
  G-->>S: access token plus refresh token
  S->>S: seal the refresh token, store it per tenant
```

| Route                       | Who    | What                                               |
| --------------------------- | ------ | -------------------------------------------------- |
| `GET /auth/google/start`    | admin  | 302 to Google's consent screen for one tenant      |
| `GET /auth/google/callback` | Google | exchanges the code, stores the connection          |
| `GET /auth/status`          | admin  | connections, with no credential material           |
| `POST /auth/revoke`         | admin  | revokes at Google, then drops the local credential |
| `GET /health`               | open   | liveness, mailbox identity, freeze state           |

The consent URL always carries `access_type=offline` and `prompt=consent`: without the pair, a
returning user re-grants with no refresh token at all and the connection dies in an hour.

## Which lanes are live

Half of this service is wired to things that do not exist yet, and the failure that costs money is
one of them falling back quietly. So `GET /health` names every lane and what it is actually doing:

```json
{
  "status": "ok",
  "lanes": {
    "settlement": "fixed-rate stub, 1% over the invoiced total",
    "escrow": "unwired — no depositor, so paying to a wallet answers 503",
    "payouts": "off — INVOICE_SCANNER_BRIDGE_API_KEY unset, so every invoice takes the wallet route",
    "webhooks": "refusing — no bridge webhook key",
    "funding": "off — no payout provider to fund",
    "supplierBook": "none — a bank account that changed between invoices cannot be detected",
    "proving": "queued to https://prover.example.com"
  }
}
```

Three of those are worth reading twice.

**Settlement is a stub, and it withholds itself.** `fixedRateQuoter` prices the invoiced total plus
1%. It has never seen a pool, so it is not a price — it exists so a confirmation shows a genuine
debit-versus-receive spread instead of refusing outright. Set `INVOICE_SCANNER_L2_NODE_URL` and it
is withheld: quoting answers `503 no settlement route configured` until an exact-output router is
wired, because a made-up number offered against a live chain is worse than a refusal.

**Bank payouts are off until Bridge is configured**, and an invoice that prints a complete
remittance block still takes the wallet route when they are. That is a fallback nobody would notice
from the outside, so it is a boot-time warning as well as a `/health` line.

**There is no supplier book.** `knownIbans` is always empty, so a payee whose invoice names an
account they were not last paid on reads as unchanged, and `acknowledgeAccountChange` never fires.
That is the exact shape invoice fraud takes, and it is the largest open gap in the pay path.

**The only escrow depositor runs on a local sandbox.** `INVOICE_SCANNER_SANDBOX_DEPOSITOR=1`
(test mode only) wires `src/chain/sandboxDepositor.ts`: one Schnorr account behind the served
sandbox profile funds every escrow through the shipped `PaylinkService`, the same call the wallet
makes. The `escrow` lane then names the account, the node, the token and the enclave. Off the
sandbox nothing funds an escrow, and paying to a wallet answers 503.

**The bank route's funding leg needs a funding chain, and the depositor is the only one.** With
Bridge configured, `pay` creates a fixed-output transfer and Bridge answers the source amount and
the L1 address it must land on. `src/pay/funding.ts` then burns the tenant's L2 balance towards that
address over oxide's L2->L1 withdrawal, sized so the recipient lands exactly `deposit.amount` after
the portal's flat processor tip and FPC funding cut, and only when the depositor's token stands for
the transfer's source token (`INVOICE_SCANNER_DEPOSITOR_STANDS_FOR`, default `ethereum/usdc`). The
answer carries the burn (`funding`, intent `escrowed`); the L1 release is asynchronous, so
`GET /tenants/:tenantId/intents/:intentId` is what a page polls until the intent is `funded` and
`funding.l1.balance` holds what the address received. A source amount with more decimal places than
the token holds is refused with the transfer id, never rounded. Without a funding chain the deposit
address is answered and left unfunded, and the `funding` lane says so. A funding token that is NOT
the source token needs the L1 exact-output escrow
([`docs/proposals/exact-output-settlement.md`](../../../docs/proposals/exact-output-settlement.md));
`src/pay/settlementEscrow.ts` encodes its terms and is reached only with
`INVOICE_SCANNER_SETTLEMENT_ESCROW_FACTORY` set, which the sandbox (no Uniswap) never does.

## Config

Everything is env — there is no config profile to resolve. On a deployed tier the secrets arrive as
SSM SecureStrings (`OBSIDION_TIER` set, `/obsidion/<tier>/invoice-scanner/<KEY>`), exactly as
account-service loads its own; locally they come from `.env`. See `.env.example`.

| Variable                                   | Required | Meaning                                                        |
| ------------------------------------------ | -------- | -------------------------------------------------------------- |
| `INVOICE_SCANNER_MAILBOX`                  | yes      | the accounts-payable address this tenant connects              |
| `INVOICE_SCANNER_TENANT`                   | no       | tenant key for the token row (default `default`)               |
| `INVOICE_SCANNER_GOOGLE_CLIENT_ID`         | yes      | web-server OAuth client                                        |
| `INVOICE_SCANNER_GOOGLE_CLIENT_SECRET`     | yes      | web-server OAuth client secret                                 |
| `INVOICE_SCANNER_GOOGLE_REDIRECT_URI`      | yes      | must match the client's registered URI                         |
| `INVOICE_SCANNER_TOKEN_ENCRYPTION_KEY`     | yes      | 32 bytes, hex or base64, for refresh tokens at rest            |
| `INVOICE_SCANNER_OAUTH_STATE_SECRET`       | yes      | HMAC key over `state` and the PKCE cookie                      |
| `INVOICE_SCANNER_ADMIN_TOKEN`              | yes      | bearer token for the operator routes                           |
| `INVOICE_SCANNER_PROVER_URL`               | yes      | the prover background proof jobs are queued to                 |
| `INVOICE_SCANNER_PROVER_TOKEN`             | no       | its bearer token; unset only against a test-mode prover        |
| `INVOICE_SCANNER_WALLET_ORIGIN`            | yes      | the origin every claim link is pinned to                       |
| `INVOICE_SCANNER_L2_NODE_URL`              | no       | set it and settlement quoting is **withheld** (below)          |
| `INVOICE_SCANNER_SANDBOX_DEPOSITOR`        | no       | `1` wires the sandbox escrow depositor (test mode only)        |
| `INVOICE_SCANNER_CONFIG_PROFILE_URL`       | with it  | the served sandbox profile the depositor reads                 |
| `PAYLINK_DOMAIN`                           | with it  | the SDK's link domain; must equal the wallet origin            |
| `INVOICE_SCANNER_DEPOSITOR_*`              | no       | the depositor's key, data directory and what its token stands for (`.env.example`) |
| `INVOICE_SCANNER_SETTLEMENT_ESCROW_FACTORY` | no      | the L1 exact-output escrow factory; unset refuses a funding token that is not the source token |
| `INVOICE_SCANNER_L1_RPC_URL`               | with it  | the L1 RPC the factory is read on                              |
| `INVOICE_SCANNER_BRIDGE_*`                 | no       | bank payouts; unset means every invoice takes the wallet route |
| `INVOICE_SCANNER_BRIDGE_TRANSFER_FRESHNESS_SECONDS` | no | how old a transfer may be when a claim is built against it (900) |
| `SCAN_QUERY`, `SCAN_INTERVAL_MS`, `SCAN_*` | no       | the scan lane's own knobs (`src/scan/config.ts`)               |
| `IS_TEST_MODE`, `FREEZE`, `PORT`           | no       | local pass-through gate, kill switch, port 8065                |

The Gmail search and the cadence are read once, by `loadConfig`, from the scan lane's
`loadScanConfig` — one definition and one set of env names, so the shell and the runner cannot drift
apart.

`IS_TEST_MODE=true` opens the admin gate and accepts a published encryption key, so it is refused on
any deployed tier (`OBSIDION_TIER` set, or a deployed `NODE_ENV`) unless `ALLOW_TEST_MODE=true` says
otherwise.

## The request credential

Outside test mode every `/tenants/:tenantId/*` route is gated on a signature under the tenant's registered Ed25519 key. A request carries `x-obsidion-invoice-signature: <tenantId> <issuedAt> <nonce> <base64url signature>`, signed over `OBSIDION_INVOICE_CREDENTIAL_V1 <tenantId> <issuedAt> <nonce> <hex sha256(preimage)>`, where the preimage is the endpoint's own (`OBSIDION_INVOICE_AUTH_V1:PAY:pay:<tenant>:<messageId>:<value> <currency>:<approvedMaxInput>`, and so on per router). The hash keeps a credential on the endpoint it was minted for; `issuedAt` must be within 300 seconds of the service's clock and the nonce is spent once per tenant (`tenant_credential_nonces`), so a captured header cannot be replayed. `src/auth/TenantKeyVerifier.ts` is the verifier; the mail extension mints the header in `src/pay/credential.ts`, and both are pinned to `test/fixtures/credentialVectors.json`.

Until a key is registered the gate answers 503 `no credential registered for tenant`. The extension makes its key on first use and shows the public half in its popup, with the command to register it:

```sh
pnpm db:migrate                                   # adds credential_public_key and the nonce table
pnpm credential:register <tenant> <publicKey>     # PUT /tenants/<tenant>/credential, admin token from env
```

The script reads `INVOICE_SCANNER_ADMIN_TOKEN` from `.env.local` / `.env` and calls `INVOICE_SCANNER_URL` (default `http://localhost:$PORT`). Registering again replaces the key. `IS_TEST_MODE=true` skips the signature check entirely, so a local run needs none of this.

## Run (local)

```sh
docker compose up -d          # postgres:16-alpine on 5433
pnpm db:migrate               # auth tables, then the invoice tables
IS_TEST_MODE=true \
INVOICE_SCANNER_MAILBOX=payables@example.com \
INVOICE_SCANNER_GOOGLE_CLIENT_ID=... \
INVOICE_SCANNER_GOOGLE_CLIENT_SECRET=... \
INVOICE_SCANNER_GOOGLE_REDIRECT_URI=http://localhost:8065/auth/google/callback \
INVOICE_SCANNER_PROVER_URL=http://localhost:8070 \
  pnpm start
```

Then open `http://localhost:8065/auth/google/start` in a browser and consent as the mailbox owner.

```sh
curl -s localhost:8065/health
curl -s localhost:8065/auth/status -H "authorization: Bearer $INVOICE_SCANNER_ADMIN_TOKEN"
```

## Run (sandbox): a real escrow behind the pay page

Against the local stack from `scripts/dev-env/sandbox-up.sh` (node on 8080, anvil on 8545, the
config profile on 8083, the mock enclave on 5071, the oxide relayer in `withdrawals` mode and the
block ticker). Every payment takes the wallet route here, and the demo invoice's DKIM key is
answered from the mail extension's corpus instead of DNS.

```sh
pnpm sandbox:fund --amount 1000   # L1 mint + portal deposit for the depositor; parks the STORE PARAMS
pnpm start:sandbox                # stores them into its PXE at boot, then serves on $PORT
curl -s localhost:8090/health     # lanes.escrow names the depositor, node, token and enclave
pnpm sandbox:inspect <paylink-url> # what the chain holds for one link: funded, claimed, the note
```

`start:sandbox` turns Bridge off. `INVOICE_SCANNER_SANDBOX_PAYOUTS=1` keeps the `INVOICE_SCANNER_BRIDGE_*`
values from the environment, and every invoice then takes the bank route: the depositor burns towards
the deposit address Bridge names, and the relayer releases it on L1 (measured at about ten seconds
after the burn with the ticker running). The portal caps one deposit or withdrawal at 2583 tokens,
so `--amount` and the invoice have to fit under it.

The mail extension's `test/browser/escrowPay.spec.ts` drives the pay page through this service and
asserts the escrow on chain through `sandbox:inspect`.

## The end-to-end run

One command carries one invoice the whole way, against the real service on real ports:

```sh
pnpm tsx scripts/e2e.ts
```

It brings up a throwaway Postgres on 5438 (tmpfs, its own container, so it cannot disturb a dev
database), starts `createApp`, and walks seven steps:

| Step | What runs                                                                                                                                                  |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | a DKIM-signed invoice, signed by the vector corpus's own signer, with a payable total and a labelled IBAN, and a gateway footer appended **after** signing |
| 2    | `POST /tenants/:id/scan` — the real scan loop and the real mail-core: repair, verify, extract, classify                                                    |
| 3    | `POST .../prove` then polling `GET /tenants/:id/proofs/:jobId` — the real proof runner, the real prover service over HTTP                                  |
| 4    | `POST .../pay` twice, quote then pay — the commitment, and the bank route because the invoice named an account                                             |
| 5    | a Bridge transfer prepared by the service's own `HttpBridgeApi`, deposit address re-read from Bridge by id                                                 |
| 6    | a signed webhook delivered to `POST /webhooks/bridge`, and the attestation recorded                                                                        |
| 7    | the invoice proof's `iban_hash` against the payout attestation's — the whole point                                                                         |
| 8    | sandbox only: the burn towards the deposit address, then `balanceOf` read with viem on L1 equals `deposit.amount` exactly                                  |

Step 6 delivers two events. The first is correctly signed but carries another payout's reference, so
only the binding can refuse it; the run asserts it is refused before it asserts the real one is
accepted. A green step 6 that never tried the first would prove nothing.

The same phases run under vitest as `test/e2e.test.ts`, which additionally asserts that the set of
faked interfaces is exactly the three below — a later lane cannot quietly stub a fourth and stay
green.

### What is faked, and where

Three, each at the interface where the missing thing lives, each named in the run's output:

- **`MailboxReader`** — there is no Gmail refresh token in a test. Faked at `src/scan/ports.ts`'s
  own port, which is what the scan loop and a proof's re-fetch both read the mailbox through. Every
  byte below it is real.
- **`BridgeApi`** — there is no Bridge account. Faked as an HTTP server at
  `INVOICE_SCANNER_BRIDGE_BASE_URL`, so the service's own `HttpBridgeApi` runs unchanged: the API
  key header, the idempotency keys, the create-then-re-read. It also holds the webhook signing key,
  because signing the transfer statement is Bridge's half of the payout attestation.
- **`Prover`** — there is no compiled circuit and no `bb` here. `invoice-prover` itself runs, with
  two of its own declared `AppOverrides` supplied: `resolveKey` (the corpus key is in no DNS) and
  `prover`. Its `buildWitness` still re-verifies the DKIM signature and re-derives every anchor, and
  the run checks that the anchors the scanner sent match the ones the prover derived. The stand-in
  returns an **empty** proof array, which is the loudest available way of saying no proof exists.

### What a green run does not show

- **`iban_hash` is not constrained by the circuit.** zkEmail's `main.nr` asserts only that the
  supplied witness is non-zero. `invoice-prover`'s `buildWitness` derives it from the bytes the
  signature covers, so it is as trustworthy as that service and no more. Step 7 shows the two halves
  agree — the stand-in reads the account out of the witness's own signed body, and the attestation
  reads it out of what Bridge signed back — but no circuit forced them to.
- **Step 8 needs the sandbox.** `INVOICE_SCANNER_SANDBOX_DEPOSITOR=1` and
  `INVOICE_SCANNER_CONFIG_PROFILE_URL` pointing at the served profile, with the depositor funded
  (`pnpm sandbox:fund`), add the funding leg to the run; the fake Bridge's invented deposit address
  is what receives the money, so the assertion is about the leg, not about Bridge. Without them the
  run stops at step 7 and the vitest wrapper asserts exactly seven steps.
- **No escrow is funded.** The bank route needs no escrow, and the wallet route answers 503 for want
  of a depositor. Nothing on chain happens in this run.
- **The prover's other public inputs are `0x0`** — `payeeDomainHash`, `reference`, `nullifier`,
  `signerKeyHash` — because only the circuit derives them.
- **`POST /tenants/:id/scan` reports `new: 0`** for an invoice it has never seen: the scan loop
  already writes each row and `invoiceRouter` upserts them again to count them, so the second write
  always conflicts. The run reports it rather than asserting around it.
- **`extractInvoice` reads the delivered bytes**, not `VerifyResult.body`, so the gateway's appended
  footer reaches the classifier and the IBAN reader as unsigned content.

## mail-core

DKIM verification with DMARC alignment, the inbound-gateway body repair, MIME parsing and invoice
extraction all live in the shared **mail-core** library, and none of it is implemented here.
`src/mailCore.ts` holds the result vocabulary every lane stores and renders;
`src/scan/mailCoreOps.ts` holds the operations the scan loop calls. A function in this package that
verified a signature or picked a total would be the bug those two files exist to prevent.

Two facts from the target mailbox shape that seam. Every message arrives
`dkim=neutral (body hash did not verify)` because the inbound gateway appends a fixed 310-byte
footer to the HTML part, so repair runs before verification, always, and is reported beside the
verdict rather than hidden inside a pass. And the payable total is chosen by a classifier over every
currency figure in the body — the one genuine payable in the target mailbox had neither an amount
nor a reference in its Subject — so a stored amount carries the margin and candidate count it won
by. Structured markup (schema.org JSON-LD) has zero real-world coverage and nothing here looks for
it.

## Layout

```
app.ts                        createApp(config) factory + guarded main(), and the router mount seam
src/config.ts                 loadConfig(env): InvoiceScannerConfig
src/mailCore.ts               the mail-core result vocabulary (verdicts, amounts, scanned invoices)
src/auth/googleOAuth.ts       Google's four endpoints for a web-server client
src/auth/oauthState.ts        signed state + the PKCE cookie that binds the callback to the browser
src/auth/tokenCrypto.ts       AES-256-GCM seal/open for refresh tokens
src/auth/GmailTokenService.ts connect, access tokens with single-flight refresh, revoke
src/auth/PgTokenStore.ts      gmail_connections
src/auth/router.ts            /auth routes, admin-gated but for the callback
src/auth/index.ts             getAccessToken(tenantId) for the standalone scan runner
src/db/                       pool + the migration CLI (auth tables, then the store lane's)
src/gmail/ src/scan/ src/store/ src/routes/   the scan, digest and storage lanes
src/pay/ src/prove/           the payment vocabulary, and the background proof queue
scripts/e2e.ts                the end-to-end run; scripts/e2e/ holds its pieces
```
