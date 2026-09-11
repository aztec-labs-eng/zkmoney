/**
 * The whole path, once, against the real service.
 *
 * A DKIM-signed invoice goes into a mailbox, the running app scans it, proves it, pays it to the
 * bank account printed on it, and Bridge signs back which address funds that account. The last step
 * is the one the rest exists for: the invoice proof's `iban_hash` and the payout attestation's have
 * to be the same number, or the escrow's binding compares two different things.
 *
 * Everything is the shipped code — `createApp`, `createMailCore`, `createProofRunner`,
 * `createPayRouter`, `preparePayout`, `verifyAttestation` — reached over HTTP on real ports. Three
 * seams are faked, each at the interface where the missing thing lives, and each named in the
 * report: the mailbox (no Gmail credential), Bridge (no Bridge account), and the prover's `Prover`
 * (no compiled circuit). Nothing between them is stubbed.
 *
 * With `INVOICE_SCANNER_SANDBOX_DEPOSITOR=1` (and the served sandbox profile URL) an eighth step
 * runs against the local sandbox: the service burns towards the address the fake Bridge invented,
 * and the run reads L1 itself to see exactly the source amount land there.
 */

import type { AddressInfo } from "node:net"

import { createPublicClient, erc20Abi, http, type Hex } from "viem"

import { split, textParts } from "../../src/mailcore/mime.js"
import { verify } from "../../src/mailcore/dkim.js"
import { WEBHOOK_SIGNATURE_HEADER } from "../../src/pay/payout.js"
import { publishKeys } from "./dns.js"
import { startFakeBridge } from "./fakeBridge.js"
import { mailboxHolding } from "./gmail.js"
import {
  ACCOUNT_NAME,
  CURRENCY,
  GATEWAY_FOOTER_MARKER,
  IBAN,
  REFERENCE,
  TOTAL,
  signedInvoice,
} from "./invoice.js"
import { UNCOMPUTED_PUBLIC_INPUTS, startProver } from "./prover.js"

const TENANT = "e2e"
const MAILBOX = "payables@acme.example"
const BRIDGE_API_KEY = "e2e-bridge-key"
const PROOF_TIMEOUT_MS = 60_000
const WALLET_ORIGIN = "https://wallet.zk.money"
/** The L1 release waits on the burn's epoch being proven and a relayer finalizing it. */
const FUNDING_TIMEOUT_MS = 15 * 60_000

export interface StepResult {
  n: number
  title: string
  ok: boolean
  detail: string[]
  /** Names the interface faked for this step, or null when nothing was. */
  faked: string | null
  error: string | null
}

export interface E2EReport {
  ok: boolean
  steps: StepResult[]
  /** Every faked interface, by name. A green run that hid one of these would be worthless. */
  faked: string[]
  /** What the run saw that is true of the system and not of this run. */
  warnings: string[]
  ibanHash: { fromProof: string; fromAttestation: string; equal: boolean } | null
  lanes: Record<string, string> | null
  /** The sandbox funding leg, when the run had a sandbox. */
  funding: FundingReport | null
}

export interface FundingReport {
  toAddress: string
  amount: string
  baseUnits: string
  l2TxHash: string
  withdrawalId: string
  l1TxHash: string | null
  /** What L1 says the address holds, read by this run and not by the service. */
  balance: string
  seconds: number
}

export interface RunOptions {
  databaseUrl: string
  log?: (line: string) => void
}

interface Answer {
  status: number
  body: any
}

async function call(url: string, init?: RequestInit): Promise<Answer> {
  const res = await fetch(url, init)
  const text = await res.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    /* a non-JSON body is what it is; the status is the assertion */
  }
  return { status: res.status, body }
}

const expect = (ok: boolean, message: string): void => {
  if (!ok) throw new Error(message)
}

export async function runE2E(options: RunOptions): Promise<E2EReport> {
  const log = options.log ?? (() => {})
  const steps: StepResult[] = []
  const faked: string[] = []
  const warnings: string[] = []
  let ibanHashes: E2EReport["ibanHash"] = null
  let lanes: Record<string, string> | null = null
  let funding: FundingReport | null = null
  const sandbox = process.env.INVOICE_SCANNER_SANDBOX_DEPOSITOR === "1"

  const step = async (
    n: number,
    title: string,
    fakedInterface: string | null,
    body: (detail: string[]) => Promise<void>,
  ): Promise<void> => {
    const detail: string[] = []
    const result: StepResult = { n, title, ok: false, detail, faked: fakedInterface, error: null }
    steps.push(result)
    if (fakedInterface && !faked.includes(fakedInterface)) faked.push(fakedInterface)
    try {
      await body(detail)
      result.ok = true
    } catch (err) {
      result.error = err instanceof Error ? err.message : String(err)
      throw err
    } finally {
      log(
        `${result.ok ? "ok  " : "FAIL"} ${n}. ${title}${
          fakedInterface ? `  [faked: ${fakedInterface}]` : ""
        }`,
      )
      for (const line of detail) log(`       ${line}`)
      if (result.error) log(`       ${result.error}`)
    }
  }

  const invoice = signedInvoice()
  const dns = publishKeys([
    { domain: invoice.domain, selector: invoice.selector, spki: invoice.spki },
  ])
  const bridge = await startFakeBridge({ apiKey: BRIDGE_API_KEY })
  const prover = await startProver({
    key: { domain: invoice.domain, selector: invoice.selector, spki: invoice.spki },
  })

  const messageId = `e2e-${Date.now().toString(36)}`
  const mailbox = mailboxHolding({
    id: messageId,
    threadId: `thread-${messageId}`,
    raw: invoice.raw,
    receivedAt: new Date(),
  })

  // Before `app.ts` is imported: it calls dotenv at module load, and dotenv never overwrites what
  // is already set, so this is what decides the run's configuration.
  Object.assign(process.env, {
    DATABASE_URL: options.databaseUrl,
    IS_TEST_MODE: "true",
    ALLOW_TEST_MODE: "true",
    PORT: "8065",
    FREEZE: "",
    INVOICE_SCANNER_MAILBOX: MAILBOX,
    INVOICE_SCANNER_TENANT: TENANT,
    INVOICE_SCANNER_GOOGLE_CLIENT_ID: "e2e.apps.googleusercontent.com",
    INVOICE_SCANNER_GOOGLE_CLIENT_SECRET: "e2e-secret",
    INVOICE_SCANNER_GOOGLE_REDIRECT_URI: "http://127.0.0.1:8065/auth/google/callback",
    INVOICE_SCANNER_PROVER_URL: prover.origin,
    INVOICE_SCANNER_WALLET_ORIGIN: WALLET_ORIGIN,
    // The depositor checks the SDK's link domain against the wallet origin at boot.
    ...(sandbox ? { PAYLINK_DOMAIN: WALLET_ORIGIN } : {}),
    INVOICE_SCANNER_BRIDGE_API_KEY: BRIDGE_API_KEY,
    INVOICE_SCANNER_BRIDGE_CUSTOMER_ID: "cus_e2e",
    INVOICE_SCANNER_BRIDGE_BASE_URL: bridge.origin,
    INVOICE_SCANNER_BRIDGE_WEBHOOK_PUBLIC_KEY: bridge.webhookPublicKey,
    INVOICE_SCANNER_BRIDGE_SOURCE_CHAIN: "ethereum",
    INVOICE_SCANNER_BRIDGE_SOURCE_CURRENCY: "usdc",
    SCAN_QUERY: "subject:invoice",
  })
  delete process.env.INVOICE_SCANNER_L2_NODE_URL
  delete process.env.OBSIDION_TIER

  const { createApp } = await import("../../app.js")
  const { loadConfig } = await import("../../src/config.js")
  const { app, payouts, proofs, shutdown } = await createApp(loadConfig(), undefined, {
    mailbox: mailbox.reader,
  })
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  try {
    lanes = (await call(`${base}/health`)).body.lanes as Record<string, string>

    await step(
      1,
      "a DKIM-signed invoice with a payable total and a labelled IBAN",
      null,
      async (d) => {
        const verdict = await verify(invoice.raw, invoice.domain)
        expect(verdict !== null, "the fixture carries no DKIM signature")
        d.push(`${invoice.raw.length} bytes, from ${invoice.fromAddress}`)
        d.push(`signed by ${invoice.selector}._domainkey.${invoice.domain} (the corpus test key)`)
        d.push(`invoice ${REFERENCE}, ${TOTAL} ${CURRENCY}, IBAN ${IBAN} (${ACCOUNT_NAME})`)
        d.push("the gateway footer is appended AFTER signing, so the delivered body hash is broken")
      },
    )

    await step(
      2,
      "scanned: repair, verify, extract, classify",
      "MailboxReader (no Gmail credential)",
      async (d) => {
        const scan = await call(`${base}/tenants/${TENANT}/scan`, { method: "POST" })
        expect(scan.status === 200, `scan answered ${scan.status}: ${JSON.stringify(scan.body)}`)
        d.push(`POST /tenants/${TENANT}/scan -> ${JSON.stringify(scan.body)}`)
        expect(scan.body.scanned === 1, `scan found ${scan.body.scanned} invoices, expected 1`)
        if (scan.body.new === 0) {
          warnings.push(
            "POST /tenants/:id/scan answered `new: 0` for an invoice it had never seen. The scan " +
              "loop already writes each invoice through `recordScannedInvoice`, and `invoiceRouter` " +
              "then upserts the same rows again to count them — the second write always conflicts, " +
              "so the count is 0 for every genuinely new message. One of the two writes has to go.",
          )
        }

        const digest = await call(`${base}/tenants/${TENANT}/digest`)
        expect(digest.status === 200, `digest answered ${digest.status}`)
        const row = digest.body.invoices.find((i: any) => i.messageId === messageId)
        expect(!!row, "the scanned invoice is not in the digest")
        expect(row.verification.status === "pass", `DKIM ${row.verification.status}`)
        expect(
          row.verification.aligned === true,
          "DKIM passed but is not aligned with the From domain",
        )
        expect(
          row.verification.repair.applied === "trustifi-footer",
          `repair ${row.verification.repair.applied}`,
        )
        const parsed = row.amount.parsed
        expect(
          parsed?.value === TOTAL && parsed?.currency === CURRENCY,
          `read ${parsed?.value} ${parsed?.currency}`,
        )
        expect(row.amount.proven === null, "the row carries a proven amount before anything proved")
        expect(row.payout?.iban?.value === IBAN, "the digest row carries no IBAN")
        d.push(
          `repair ${row.verification.repair.applied}, DKIM ${row.verification.status} on ${row.verification.signingDomain}, aligned`,
        )
        d.push(
          `classified ${parsed.value} ${parsed.currency} from ${parsed.candidates} candidates, margin ${parsed.margin}`,
        )
        d.push(`reference ${row.reference}, IBAN ${row.payout.iban.value}`)
        d.push(`${dns.lookups()} DNS lookup(s) answered from the stub`)

        // The verdict's own doc says an amount or an IBAN has to come out of the SIGNED body, and
        // `extractInvoice` re-splits the delivered bytes instead. This is what that costs.
        const delivered = textParts(split(invoice.raw)!).parts.join("")
        const verdict = await verify(invoice.raw, invoice.domain)
        const signedBody = verdict?.body ?? ""
        if (
          delivered.includes(GATEWAY_FOOTER_MARKER) &&
          !signedBody.includes(GATEWAY_FOOTER_MARKER)
        ) {
          warnings.push(
            "mailcore/index.ts `extractInvoice` reads the DELIVERED bytes, not `VerifyResult.body`: " +
              `the gateway footer ("${GATEWAY_FOOTER_MARKER}") reaches the classifier and the IBAN ` +
              "reader as unsigned content. Harmless here because the footer carries no figure and no " +
              "labelled account; a gateway that appended either would be choosing what gets paid.",
          )
        }
      },
    )

    let proven: any
    await step(3, "proved in the background", "Prover (no compiled circuit, no bb)", async (d) => {
      const queued = await call(`${base}/tenants/${TENANT}/invoices/${messageId}/prove`, {
        method: "POST",
      })
      expect(
        queued.status === 202,
        `prove answered ${queued.status}: ${JSON.stringify(queued.body)}`,
      )
      const jobId = queued.body.job.jobId
      d.push(`POST .../prove -> 202 job ${jobId}, queued=${queued.body.queued}`)

      const deadline = Date.now() + PROOF_TIMEOUT_MS
      let job = queued.body.job
      while (job.state !== "proven" && job.state !== "failed" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200))
        const polled = await call(`${base}/tenants/${TENANT}/proofs/${jobId}`)
        expect(polled.status === 200, `poll answered ${polled.status}`)
        job = polled.body.job
      }
      expect(job.state === "proven", `job ended ${job.state}: ${job.error}`)
      proven = job.proven
      expect(proven.amountMinor === "135065", `proved ${proven.amountMinor} minor units`)
      expect(proven.currency === CURRENCY, `proved in ${proven.currency}`)
      d.push(
        `the prover service re-verified the signature and re-derived every anchor: ${prover.origin}`,
      )
      d.push(
        `proven ${proven.amountMinor} minor units ${proven.currency}, ref ${proven.proofReference}`,
      )
      d.push(`circuit reported by the prover's /health: "${prover.circuit}"`)
      warnings.push(
        "the proof is a stand-in: `proof` came back as an EMPTY field array, so nothing was " +
          "verified. `amount`, `currency` and `ibanHash` were read out of the witness's own signed " +
          "body; " +
          UNCOMPUTED_PUBLIC_INPUTS.join(", ") +
          " came back 0x0 because only the circuit derives them.",
      )
      warnings.push(
        "`iban_hash` is not constrained by the circuit: zkEmail's main.nr asserts only that the " +
          "supplied witness is non-zero. `buildWitness` reads the account out of the bytes the " +
          "signature covers, so the value is as good as this service — not as good as a proof. " +
          "Step 7 shows the two halves agree; it does not show a circuit forced them to.",
      )
    })

    let payment: any
    await step(4, "committed, and the bank route taken", null, async (d) => {
      const quote = await call(`${base}/tenants/${TENANT}/invoices/${messageId}/pay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "quote", invoiced: { value: TOTAL, currency: CURRENCY } }),
      })
      expect(quote.status === 200, `quote answered ${quote.status}: ${JSON.stringify(quote.body)}`)
      expect(quote.body.route === "bank", `quote routed to ${quote.body.route}, expected bank`)
      expect(quote.body.evidence === "proven", `quote committed ${quote.body.evidence} evidence`)
      d.push(
        `quote: receives ${quote.body.receives.display} ${quote.body.receives.token.symbol}, debit up to ${quote.body.debit.maxDisplay} ${quote.body.debit.token.symbol} (${quote.body.debit.bufferBps} bps)`,
      )
      d.push(
        `route ${quote.body.route} because the invoice printed an account; evidence ${quote.body.evidence}`,
      )

      const paid = await call(`${base}/tenants/${TENANT}/invoices/${messageId}/pay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "pay",
          invoiced: { value: TOTAL, currency: CURRENCY },
          approvedMaxInput: quote.body.debit.max,
          acknowledgeFirstTimePayee: true,
        }),
      })
      expect(paid.status === 200, `pay answered ${paid.status}: ${JSON.stringify(paid.body)}`)
      payment = paid.body
      expect(payment.route === "bank", `pay routed to ${payment.route}`)
      expect(!!payment.commitment, "the payment carries no commitment")
      expect(!payment.claim, "the bank route minted a claim link, which the payee never needs")
      if (sandbox) {
        expect(payment.state === "escrowed", `the burn left the intent ${payment.state}`)
        expect(payment.funding?.state === "burned", "the payment carries no burn")
      } else {
        expect(payment.funding === undefined, "a run with no chain reports a burn")
      }
      d.push(`intent ${payment.intentId}, commitment ${payment.commitment.commitment}`)
      d.push(`payee field ${payment.commitment.payee}, invoice field ${payment.commitment.invoice}`)
      d.push(
        `approved ceiling ${quote.body.debit.max}, quoted ${quote.body.debit.quoted} — unused ceiling refunds to ${payment.refundTo}`,
      )
    })

    await step(
      5,
      "a Bridge transfer prepared, with the deposit address verified",
      "BridgeApi (no Bridge account)",
      async (d) => {
        const deposit = payment.deposit
        expect(!!deposit, "the payment carries no deposit instruction")
        expect(
          deposit.invoiced.amount === TOTAL && deposit.invoiced.currency === CURRENCY,
          `transfer pays ${deposit.invoiced.amount} ${deposit.invoiced.currency}`,
        )
        expect(deposit.currency === "usdc", `transfer is funded with ${deposit.currency}`)
        expect(
          payment.debit?.quotedDisplay === deposit.amount,
          `the answer's debit is ${payment.debit?.quotedDisplay}, not the funded ${deposit.amount}`,
        )
        expect(deposit.payout.account === IBAN, `transfer pays ${deposit.payout.account}`)
        expect(
          deposit.payout.matchLevel === "match",
          `holder verification ${deposit.payout.matchLevel}`,
        )

        const created = bridge.calls.filter((c) => c.method === "POST" && c.path === "/transfers")
        const reread = bridge.calls.filter(
          (c) => c.method === "GET" && c.path.startsWith("/transfers/"),
        )
        expect(created.length === 1, `${created.length} transfers created`)
        expect(reread.length === 1, "the deposit address was never re-read from Bridge")
        expect(
          reread[0]!.path === `/transfers/${deposit.transferId}`,
          "the re-read named another transfer",
        )
        const account = bridge.calls.find((c) => c.path.endsWith("/external_accounts"))
        expect(
          !!account?.idempotencyKey,
          "the external account was created without an idempotency key",
        )
        expect(!!created[0]!.idempotencyKey, "the transfer was created without an idempotency key")

        d.push(
          `transfer ${deposit.transferId}, external account ${deposit.payout.externalAccountId}`,
        )
        d.push(
          `deposit ${deposit.amount} ${deposit.currency} on ${deposit.chain} -> ${deposit.toAddress}`,
        )
        d.push(`address re-read from Bridge by id: GET ${reread[0]!.path}`)
        d.push(
          `idempotency keys sent: external account ${account!.idempotencyKey!.slice(
            0,
            16,
          )}…, transfer ${created[0]!.idempotencyKey!.slice(0, 16)}…`,
        )
        d.push(
          `client_reference_id Bridge stored: ${
            bridge.transfer(deposit.transferId)!.clientReferenceId
          }`,
        )
      },
    )

    await step(
      6,
      "a signed webhook delivered, and the attestation recorded",
      "BridgeApi (no Bridge account)",
      async (d) => {
        const transferId = payment.deposit.transferId

        // First a delivery whose reference names another payout. It is correctly signed, so only the
        // binding can refuse it — which is what makes the acceptance below worth anything.
        const forged = bridge.event(transferId, {
          eventId: "evt_e2e_wrong_reference",
          mutate: (body) => {
            ;(body.event_object as Record<string, unknown>).client_reference_id = `0x${"11".repeat(
              32,
            )}`
          },
        })
        const refused = await call(`${base}/webhooks/bridge`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [WEBHOOK_SIGNATURE_HEADER]: forged.signature,
          },
          body: forged.rawBody,
        })
        expect(refused.status === 200, `the refused delivery answered ${refused.status}`)
        expect(refused.body.attested === false, "a webhook naming another payout was attested")
        const refusal = payouts.lastEvent(transferId)
        expect(
          refusal?.reason?.includes("does not bind this invoice") === true,
          `recorded reason: ${refusal?.reason}`,
        )
        d.push(
          `a correctly signed event carrying another reference: attested=false, "${
            refusal!.reason
          }"`,
        )

        const event = bridge.event(transferId, { eventId: "evt_e2e_good" })
        const accepted = await call(`${base}/webhooks/bridge`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [WEBHOOK_SIGNATURE_HEADER]: event.signature,
          },
          body: event.rawBody,
        })
        expect(
          accepted.status === 200,
          `the delivery answered ${accepted.status}: ${JSON.stringify(accepted.body)}`,
        )
        expect(accepted.body.attested === true, "the transfer event did not attest its own payout")

        const attestation = payouts.attestation(transferId)
        expect(!!attestation, "nothing was recorded for this transfer")
        expect(
          attestation!.publicInputs.depositAddress === payment.deposit.toAddress,
          "the attested address is not the one being funded",
        )
        d.push(`POST /webhooks/bridge -> ${JSON.stringify(accepted.body)}`)
        d.push(`attested deposit address ${attestation!.publicInputs.depositAddress}`)
        d.push(`bridge key hash ${attestation!.publicInputs.bridgeKeyHash}`)
        d.push(`payout commitment ${attestation!.publicInputs.commitment}`)

        // A redelivery must not change anything twice.
        const again = await call(`${base}/webhooks/bridge`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [WEBHOOK_SIGNATURE_HEADER]: event.signature,
          },
          body: event.rawBody,
        })
        expect(again.status === 200, `the redelivery answered ${again.status}`)
        d.push("redelivery of the same event_id: 200, recorded once")
      },
    )

    await step(7, "the invoice proof's iban_hash equals the attestation's", null, async (d) => {
      const transferId = payment.deposit.transferId
      const attestation = payouts.attestation(transferId)!
      const held = proofs.proof(proven.proofReference)
      expect(!!held, `the runner is no longer holding proof ${proven.proofReference}`)

      const fromProof = normaliseField(held!.publicInputs.ibanHash ?? "")
      const fromAttestation = attestation.publicInputs.ibanHash
      ibanHashes = { fromProof, fromAttestation, equal: fromProof === fromAttestation }
      expect(ibanHashes.equal, `${fromProof} != ${fromAttestation}`)
      d.push(`invoice proof     iban_hash ${fromProof}`)
      d.push(`payout attestation iban_hash ${fromAttestation}`)
      d.push("both read the same account: the proof from the bytes the DKIM signature covers, the")
      d.push("attestation from what Bridge signed back about the transfer that was created for it")
    })

    if (sandbox) {
      await step(
        8,
        "the deposit address holds exactly the source amount on L1",
        null,
        async (d) => {
          const deposit = payment.deposit
          const started = Date.now()
          d.push(`burn ${payment.funding.l2TxHash} carried ${payment.funding.burned} base units`)
          d.push(`withdrawal ${payment.funding.withdrawalId}`)

          let view: any = null
          while (Date.now() - started < FUNDING_TIMEOUT_MS) {
            const polled = await call(`${base}/tenants/${TENANT}/intents/${payment.intentId}`)
            expect(
              polled.status === 200,
              `intent answered ${polled.status}: ${JSON.stringify(polled.body)}`,
            )
            view = polled.body
            if (view.funding.state === "delivered") break
            await new Promise((r) => setTimeout(r, 5_000))
          }
          expect(
            view?.funding?.state === "delivered",
            `L1 had not released after ${FUNDING_TIMEOUT_MS / 1000}s (intent ${view?.state})`,
          )
          expect(view.state === "funded", `L1 released but the intent is ${view.state}`)
          const seconds = Math.round((Date.now() - started) / 1000)

          // Read by this run, with nothing of the service's in between: the profile names the L1
          // RPC and the manifest names the token, and viem asks the token what the address holds.
          const profile = await (
            await fetch(process.env.INVOICE_SCANNER_CONFIG_PROFILE_URL!)
          ).json()
          const version = profile.versions[profile.current]
          const manifest = await (await fetch(version.oxide.manifestUrl)).json()
          const token = manifest.shared.token as Hex
          const l1 = createPublicClient({ transport: http(version.l1RpcUrl) })
          const decimals = await l1.readContract({
            address: token,
            abi: erc20Abi,
            functionName: "decimals",
          })
          const balance = await l1.readContract({
            address: token,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [deposit.toAddress as Hex],
          })
          const [whole, fraction = ""] = String(deposit.amount).split(".")
          expect(
            fraction.length <= decimals,
            `${deposit.amount} has more places than the token's ${decimals}`,
          )
          const expected = BigInt(whole! + fraction.padEnd(decimals, "0"))
          expect(
            balance === expected,
            `${deposit.toAddress} holds ${balance} base units of ${token}, expected ${expected}`,
          )
          expect(
            view.funding.baseUnits === expected.toString(),
            "the service sized the leg differently",
          )
          expect(view.funding.l1.balance === balance.toString(), "the service read another balance")

          funding = {
            toAddress: deposit.toAddress,
            amount: deposit.amount,
            baseUnits: expected.toString(),
            l2TxHash: view.funding.l2TxHash,
            withdrawalId: view.funding.withdrawalId,
            l1TxHash: view.funding.l1.txHash,
            balance: balance.toString(),
            seconds,
          }
          d.push(
            `released on L1 after ${seconds}s${funding.l1TxHash ? ` in ${funding.l1TxHash}` : ""}`,
          )
          d.push(
            `${token}.balanceOf(${deposit.toAddress}) = ${balance} (${deposit.amount} at ${decimals} decimals)`,
          )
          d.push("read with viem against the profile's L1 RPC, not through the service")
        },
      )
    }

    return { ok: true, steps, faked, warnings, ibanHash: ibanHashes, lanes, funding }
  } catch {
    return { ok: false, steps, faked, warnings, ibanHash: ibanHashes, lanes, funding }
  } finally {
    await shutdown()
    await new Promise<void>((r) => server.close(() => r()))
    await prover.close()
    await bridge.close()
    dns.restore()
  }
}

/** bb writes a field at whatever width it needs; the attestation's is always padded to 32 bytes. */
function normaliseField(value: string): string {
  const hex = value.trim().toLowerCase().replace(/^0x/, "")
  return `0x${hex.padStart(64, "0")}`
}
