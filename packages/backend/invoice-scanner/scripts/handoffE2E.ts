/**
 * The invoice paid by the PAYER'S OWN WALLET, once, against a live sandbox.
 *
 *   pnpm tsx scripts/handoffE2E.ts
 *
 * `scripts/e2e.ts` walks an invoice to a payout attestation and stops, because the service used to
 * sign the payment itself. It does not any more: the page mints a HANDOFF, the link carries the
 * escrow's terms with no payer in them, and the wallet that opens it fills in its own account,
 * derives the escrow's address from those terms, re-checks both proofs and sends ONE sponsored
 * transaction that funds and claims. This run is that path, with a second account acting as the
 * wallet in this process — a different account from the service's depositor, which is the claim
 * being proved.
 *
 * Real here: both proofs (the invoice leaves and Bridge's signed delivery, against the circuits
 * committed beside their sources), the escrow address (derived twice — once by this run from the
 * terms, once inside the transaction), the transaction, and the L1 balance, read with viem and not
 * through the service.
 *
 * Faked, each at the interface where the missing thing lives and each named in the report: the
 * Gmail mailbox, Bridge's API and webhook key, the invoice-prover's circuit (its job only decides
 * what is payable; the escrow's proof is the real one), and DNS for the corpus signing key.
 */

import type { AddressInfo } from "node:net"

import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import {
  binaryToBytes,
  canonicalizeBody,
  verifyMessage,
  type Canonicalization,
} from "@obsidion/mail-core"
import {
  DEFAULT_CONTRACTS,
  checkInvoiceHandoff,
  createNode,
  deriveDeterministicPaylinkKeys,
  invoiceEscrowInstance,
  invoiceHandoffUrl,
  invoiceTermsFor,
  invoiceTermsHash,
  parseInvoiceHandoffUrl,
  type InvoiceHandoffLink,
} from "@obsidion/sdk"
import { createPublicClient, erc20Abi, http, type Hex } from "viem"

import invoiceNullifiersArtifact from "../../../contracts/dist/artifacts/lazy/invoice_nullifiers.js"
import oxideTokenArtifact from "../../../contracts/dist/artifacts/lazy/oxide_token_contract.js"
import paylinkEmailArtifact from "../../../contracts/dist/artifacts/lazy/paylink_email.js"
import paylinkInvoiceArtifact from "../../../contracts/dist/artifacts/lazy/paylink_invoice.js"
import { loadContractArtifact } from "@aztec/aztec.js/abi"
import { WEBHOOK_SIGNATURE_HEADER } from "../src/pay/payout.js"
import { readPublishedClasses } from "./e2e/handoffChain.js"
import {
  ACCOUNT_NAME,
  CURRENCY,
  IBAN,
  PAYEE_DOMAIN,
  REFERENCE,
  SELECTOR,
  TOTAL,
  signedInvoice,
} from "./e2e/handoffInvoice.js"
import { serveProfile } from "./e2e/handoffProfile.js"
import { proveInvoiceLeaves, provePayoutAttestation } from "./e2e/handoffProofs.js"
import { createPayerWallet } from "./e2e/handoffWallet.js"
import { publishKeys } from "./e2e/dns.js"
import { startFakeBridge } from "./e2e/fakeBridge.js"
import { mailboxHolding } from "./e2e/gmail.js"
import { throwawayPostgres } from "./e2e/postgres.js"
import { startProver } from "./e2e/prover.js"

const TENANT = "e2e"
const MAILBOX = "payables@acme.example"
const BRIDGE_API_KEY = "e2e-bridge-key"
const WALLET_ORIGIN = "https://wallet.zk.money"
const PROFILE_URL =
  process.env.INVOICE_SCANNER_CONFIG_PROFILE_URL?.trim() ||
  "http://localhost:8083/profiles/sandbox.json"
const NODE_URL = process.env.HANDOFF_E2E_NODE_URL?.trim() || "http://localhost:8080"
const PROOF_TIMEOUT_MS = 60_000
/** The L1 release waits on the claim's epoch being proven and a relayer finalizing it. */
const L1_TIMEOUT_MS = 20 * 60_000

/** The payer's own key. Anything but `INSECURE_SANDBOX_DEPOSITOR_SECRET_KEY`, which is the service's. */
const PAYER_SECRET_KEY = "0x1111111111111111111111111111111111111111111111111111111111111111"
const PAYER_DATA_DIR = "pxe-handoff-payer"
/** Bridged up front, before anything is proved, so a funding failure costs no proving time. */
const PAYER_FUNDING_TARGET = 2_000n * 10n ** 18n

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

const rule = (label: string): void => console.log(`\n${label}\n${"-".repeat(label.length)}`)

interface Step {
  n: number
  title: string
  ok: boolean
  detail: string[]
  faked: string | null
  error: string | null
}

async function main(): Promise<void> {
  const startedAt = Date.now()
  const steps: Step[] = []
  const faked: string[] = []
  const deviations: string[] = []
  const report: Record<string, unknown> = {}

  const step = async (
    n: number,
    title: string,
    fakedInterface: string | null,
    body: (detail: string[]) => Promise<void>,
  ): Promise<boolean> => {
    const detail: string[] = []
    const result: Step = { n, title, ok: false, detail, faked: fakedInterface, error: null }
    steps.push(result)
    if (fakedInterface && !faked.includes(fakedInterface)) faked.push(fakedInterface)
    try {
      await body(detail)
      result.ok = true
    } catch (err) {
      result.error = err instanceof Error ? err.message : String(err)
    }
    console.log(
      `${result.ok ? "PASS" : "GAP "} ${n}. ${title}${fakedInterface ? `  [faked: ${fakedInterface}]` : ""}`,
    )
    for (const line of detail) console.log(`       ${line}`)
    if (result.error) console.log(`       ERROR ${result.error}`)
    return result.ok
  }

  console.log("=".repeat(98))
  console.log("invoice handoff end to end: the PAYER'S OWN WALLET pays an invoice escrow")
  console.log("=".repeat(98))

  // Preflight, before anything is brought up: a sandbox that is not there wastes two proofs.
  const info = await call(NODE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "node_getNodeInfo", params: [], id: 1 }),
  })
  expect(
    Boolean(info.body?.result?.l1ContractAddresses),
    `no sandbox at ${NODE_URL}: ${JSON.stringify(info.body).slice(0, 200)}`,
  )
  console.log(
    `sandbox ${NODE_URL}: rollup ${info.body.result.l1ContractAddresses.rollupAddress}, ` +
      `realProofs=${info.body.result.realProofs}`,
  )

  // What the deployment actually published, against what this binary compiles.
  const published = (await (await fetch(PROFILE_URL)).json()) as {
    current: string
    expiresAt?: string
    versions: Record<string, { contracts: Record<string, { classId?: string }> }>
  }
  const classes = await readPublishedClasses({
    nodeUrl: NODE_URL,
    dataDirectory: "pxe-handoff-preflight",
    artifacts: {
      paylinkInvoice: paylinkInvoiceArtifact,
      invoiceNullifiers: invoiceNullifiersArtifact,
      paylinkEmail: paylinkEmailArtifact,
      // Not an escrow, and the one that decides whether a payment is possible at all: the escrow's
      // `fund` pulls through this contract, so a deployed token of another class is a hard stop.
      oxideToken: oxideTokenArtifact,
    },
    stated: published.versions[published.current]?.contracts ?? {},
  })
  rule("What the deployment publishes, against what this binary compiles")
  for (const [name, c] of Object.entries(classes)) {
    console.log(
      `  ${name.padEnd(18)} local ${c.classId} registered=${c.registered}` +
        (c.stated
          ? `\n  ${"".padEnd(18)} profile states ${c.stated.classId} registered=${c.stated.registered} matches=${c.stated.matches}`
          : `\n  ${"".padEnd(18)} the profile states no class for it`),
    )
  }
  report.classes = classes

  if (!classes.paylinkInvoice!.stated) {
    deviations.push(
      "the published profile states NO paylinkInvoice class, so `assertEscrowClass` would refuse " +
        "every invoice payment. The run supplied the class its own artifact hashes to " +
        `(${classes.paylinkInvoice!.classId}), which makes that one check compare this binary against ` +
        "itself for this run. The deployment, not the run, is what has to state it.",
    )
  }
  if (classes.paylinkEmail?.stated && !classes.paylinkEmail.stated.matches) {
    deviations.push(
      `the sandbox is older than this branch: it states paylinkEmail ${classes.paylinkEmail.stated.classId} ` +
        `and this binary compiles ${classes.paylinkEmail.classId}. Every counterfactual escrow in this ` +
        "run therefore runs on locally compiled code that the deployment has never seen.",
    )
  }
  if (!classes.oxideToken!.registered) {
    deviations.push(
      `the chain has not registered the oxide token class this binary compiles (${classes.oxideToken!.classId}): ` +
        "the deployed token answers to another one, so the payer's PXE holds no artifact for it and every " +
        "token call fails before it reaches a circuit — the balance read, and the escrow's own `fund` pull. " +
        "A run cannot patch around this; the sandbox has to be redeployed from this tree.",
    )
  }

  const profile = await serveProfile({
    upstream: PROFILE_URL,
    classes: classes.paylinkInvoice!.stated
      ? {}
      : { paylinkInvoice: classes.paylinkInvoice!.classId },
  })
  for (const patch of profile.patches) deviations.push(`config profile: ${patch}`)

  const db = await throwawayPostgres({ log: (line) => console.log(`  ${line}`) })

  const invoice = signedInvoice()
  const dns = publishKeys([{ domain: PAYEE_DOMAIN, selector: SELECTOR, spki: invoice.spki }])
  const bridge = await startFakeBridge({ apiKey: BRIDGE_API_KEY })
  const prover = await startProver({
    key: { domain: invoice.domain, selector: invoice.selector, spki: invoice.spki },
  })

  const messageId = `handoff-${Date.now().toString(36)}`
  const mailbox = mailboxHolding({
    id: messageId,
    threadId: `thread-${messageId}`,
    raw: invoice.raw,
    receivedAt: new Date(),
  })

  // Before `app.ts` is imported: it calls dotenv at module load and dotenv never overwrites what is
  // already set, so this is what decides the run's configuration.
  Object.assign(process.env, {
    DATABASE_URL: db.url,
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
    PAYLINK_DOMAIN: WALLET_ORIGIN,
    INVOICE_SCANNER_BRIDGE_API_KEY: BRIDGE_API_KEY,
    INVOICE_SCANNER_BRIDGE_CUSTOMER_ID: "cus_e2e",
    INVOICE_SCANNER_BRIDGE_BASE_URL: bridge.origin,
    INVOICE_SCANNER_BRIDGE_WEBHOOK_PUBLIC_KEY: bridge.webhookPublicKey,
    INVOICE_SCANNER_BRIDGE_SOURCE_CHAIN: "ethereum",
    INVOICE_SCANNER_BRIDGE_SOURCE_CURRENCY: "usdc",
    SCAN_QUERY: "subject:invoice",
    // The service computes the terms on the sandbox; the payer's wallet signs.
    INVOICE_SCANNER_SANDBOX_DEPOSITOR: "1",
    INVOICE_SCANNER_SANDBOX_PAYOUTS: "1",
    INVOICE_SCANNER_CONFIG_PROFILE_URL: profile.url,
    INVOICE_SCANNER_DEPOSITOR_DATA_DIR: "pxe-handoff-depositor",
  })
  delete process.env.INVOICE_SCANNER_L2_NODE_URL
  delete process.env.OBSIDION_TIER

  const { createApp } = await import("../app.js")
  const { loadConfig } = await import("../src/config.js")
  const { app, payouts, shutdown } = await createApp(loadConfig(), undefined, {
    mailbox: mailbox.reader,
  })
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  // AFTER the service: the depositor builds the ContractService singleton for its own PXE at boot
  // and holds it by reference, so the payer takes the singleton over without disturbing it.
  rule("The payer's wallet")
  const wallet = await createPayerWallet({
    profileUrl: profile.url,
    secretKey: PAYER_SECRET_KEY,
    dataDirectory: PAYER_DATA_DIR,
    log: (line) => console.log(`  ${line}`),
  })

  const node = createNode(NODE_URL) as unknown as {
    getTxReceipt(hash: TxHash): Promise<{ transactionFee?: bigint } | undefined>
  }
  const l1 = createPublicClient({ transport: http(wallet.l1RpcUrl) })
  const decimals = await l1.readContract({
    address: wallet.l1Token,
    abi: erc20Abi,
    functionName: "decimals",
  })
  const balanceOf = (address: string) =>
    l1.readContract({
      address: wallet.l1Token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [address as Hex],
    })

  // One secret for the whole run: an escrow's address commits to the payer's key material as well
  // as to the terms, so a second random one would derive a second address.
  const masterSecret = Fr.random()

  let ok = false
  try {
    rule("Run")

    let payment: any
    const funded = await step(0, "the payer's wallet holds enough to fund an escrow", null, async (d) => {
      const funding = await wallet.ensureFunded(PAYER_FUNDING_TARGET)
      d.push(`held ${funding.before}, bridged ${funding.funded}, now ${funding.after}`)
      expect(funding.after > 0n, "the payer holds nothing after the funding leg")
    })

    const paid = await step(1, "a Bridge transfer for one signed invoice", "MailboxReader, BridgeApi", async (d) => {
      const scan = await call(`${base}/tenants/${TENANT}/scan`, { method: "POST" })
      expect(scan.status === 200, `scan answered ${scan.status}: ${JSON.stringify(scan.body)}`)
      expect(scan.body.scanned === 1, `scan found ${scan.body.scanned} invoices, expected 1`)

      const digest = await call(`${base}/tenants/${TENANT}/digest`)
      const row = digest.body.invoices.find((i: any) => i.messageId === messageId)
      expect(!!row, "the scanned invoice is not in the digest")
      expect(row.verification.status === "pass", `DKIM ${row.verification.status}`)
      expect(row.payout?.iban?.value === IBAN, "the digest row carries no IBAN")
      d.push(`invoice ${REFERENCE}, ${TOTAL} ${CURRENCY}, IBAN ${IBAN} (${ACCOUNT_NAME})`)
      d.push(`DKIM ${row.verification.status} on ${row.verification.signingDomain}, aligned`)

      const queued = await call(`${base}/tenants/${TENANT}/invoices/${messageId}/prove`, {
        method: "POST",
      })
      expect(queued.status === 202, `prove answered ${queued.status}: ${JSON.stringify(queued.body)}`)
      const deadline = Date.now() + PROOF_TIMEOUT_MS
      let job = queued.body.job
      while (job.state !== "proven" && job.state !== "failed" && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200))
        job = (await call(`${base}/tenants/${TENANT}/proofs/${job.jobId}`)).body.job
      }
      expect(job.state === "proven", `the service's proof job ended ${job.state}: ${job.error}`)
      d.push(`the service's proof job committed ${job.proven.amountMinor} minor ${job.proven.currency}`)

      const quote = await call(`${base}/tenants/${TENANT}/invoices/${messageId}/pay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "quote", invoiced: { value: TOTAL, currency: CURRENCY } }),
      })
      expect(quote.status === 200, `quote answered ${quote.status}: ${JSON.stringify(quote.body)}`)
      expect(quote.body.route === "bank", `quote routed to ${quote.body.route}, expected bank`)

      const answer = await call(`${base}/tenants/${TENANT}/invoices/${messageId}/pay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "pay",
          invoiced: { value: TOTAL, currency: CURRENCY },
          approvedMaxInput: quote.body.debit.max,
          acknowledgeFirstTimePayee: true,
        }),
      })
      expect(answer.status === 200, `pay answered ${answer.status}: ${JSON.stringify(answer.body)}`)
      payment = answer.body
      expect(!!payment.deposit, "the payment carries no deposit instruction")
      // The escrow is the funding leg now: the service must not have burned anything itself.
      expect(
        payment.funding === undefined,
        "the service funded the deposit address itself; the escrow was to be the only leg",
      )
      d.push(`intent ${payment.intentId}, transfer ${payment.deposit.transferId}`)
      d.push(
        `deposit ${payment.deposit.amount} ${payment.deposit.currency} on ${payment.deposit.chain} ` +
          `-> ${payment.deposit.toAddress}`,
      )
      d.push("the service funded nothing: the escrow the payer opens is the only funding leg")
      report.transfer = {
        transferId: payment.deposit.transferId,
        intentId: payment.intentId,
        amount: payment.deposit.amount,
        currency: payment.deposit.currency,
        toAddress: payment.deposit.toAddress,
        serviceDepositor: payment.refundTo,
      }
    })
    if (!paid) throw new Error("no transfer, so there is nothing to prove or pay")

    let payoutProof!: Awaited<ReturnType<typeof provePayoutAttestation>>
    let invoiceProof!: Awaited<ReturnType<typeof proveInvoiceLeaves>>
    const proved = await step(2, "both proofs, against the compiled circuits", null, async (d) => {
      const transferId = payment.deposit.transferId

      const event = bridge.event(transferId, { eventId: "evt_handoff" })
      const accepted = await call(`${base}/webhooks/bridge`, {
        method: "POST",
        headers: { "content-type": "application/json", [WEBHOOK_SIGNATURE_HEADER]: event.signature },
        body: event.rawBody,
      })
      expect(accepted.status === 200, `the delivery answered ${accepted.status}`)
      expect(accepted.body.attested === true, "the transfer event did not attest its own payout")
      d.push(
        `the service attested the delivery: deposit ${payouts.attestation(transferId)!.publicInputs.depositAddress}`,
      )

      payoutProof = await provePayoutAttestation({
        rawBody: event.rawBody,
        signature: event.signature,
        publicKeyPem: bridge.webhookPublicKey,
        intentId: payment.intentId,
        destination: { iban: IBAN },
      })
      expect(payoutProof.proof.publicInputs.length === 13, "the payout proof is not this circuit's")
      d.push(
        `payout proof (${payoutProof.from} payoutAttest): 13 public inputs, ` +
          `${payoutProof.proof.proofFields.length} proof fields, vk ${payoutProof.proof.vk.fields.length}, ` +
          `${(payoutProof.ms / 1000).toFixed(1)}s`,
      )
      d.push(
        `  publishes deposit ${payoutProof.statement.depositAddress}, source ` +
          `${payoutProof.statement.sourceAmount}, iban_hash 0x${payoutProof.statement.ibanHash.toString(16)}`,
      )

      const verified = await verifyMessage(invoice.raw, {})
      const winner = verified.signatures.find((s) => s.outcome === verified.outcome)
      const mode = (winner?.tags?.canonicalization?.split("/")[1] ?? "simple") as Canonicalization
      const body = binaryToBytes(canonicalizeBody(verified.signedBody!, mode))
      const headers = Buffer.from(invoice.raw).toString("latin1").split("\r\n\r\n")[0]!

      invoiceProof = await proveInvoiceLeaves({ raw: invoice.raw, body, headers })
      d.push(
        `invoice leaves (${invoiceProof.from} invoiceTree): ${invoiceProof.leafCount} leaf, ` +
          `${invoiceProof.proof.leaves[0]!.publicInputs.length} public inputs, ` +
          `${invoiceProof.proof.leaves[0]!.proofFields.length} proof fields, ` +
          `${(invoiceProof.ms / 1000).toFixed(1)}s`,
      )
      d.push(`  body digest ${invoiceProof.bodyDigest}`)
      report.proofs = {
        payout: { ms: payoutProof.ms, from: payoutProof.from, publicInputs: 13 },
        invoice: { ms: invoiceProof.ms, from: invoiceProof.from, leaves: invoiceProof.leafCount },
      }
    })
    if (!proved) throw new Error("no proofs, so there is no handoff to mint")

    let link!: InvoiceHandoffLink
    let linkUrl!: string
    let minted: any
    const handed = await step(3, "a handoff minted, and the link the payer opens", null, async (d) => {
      const response = await call(`${base}/tenants/${TENANT}/invoices/${messageId}/handoff`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          intentId: payment.intentId,
          transferId: payment.deposit.transferId,
          invoiceProof: invoiceProof.proof,
          payoutProof: payoutProof.proof,
        }),
      })
      expect(
        response.status === 200,
        `handoff answered ${response.status}: ${JSON.stringify(response.body).slice(0, 500)}`,
      )
      minted = response.body
      expect(!!minted.handoffId && !!minted.token, "the handoff carries no reference or token")
      expect(!("payer" in minted.terms), "the minted terms name a payer; only the wallet may choose one")
      d.push(`handoff ${minted.handoffId}, ${Object.keys(minted.terms).length} terms fields, NO payer`)
      d.push(`  funded ${minted.terms.funded}, invoiceMinor ${minted.terms.invoiceMinor}`)

      linkUrl = invoiceHandoffUrl(WALLET_ORIGIN, {
        v: 1,
        network: { name: "sandbox", nodeUrl: NODE_URL },
        terms: minted.terms,
        transferId: minted.transferId,
        proofs: { origin: base, id: minted.handoffId, token: minted.token },
        show: {
          payeeDomain: minted.show.payeeDomain,
          destination: { iban: IBAN },
          invoiced: minted.show.invoiced,
          deposit: {
            toAddress: minted.deposit.toAddress,
            amount: minted.deposit.amount,
            currency: minted.deposit.currency,
            chain: minted.deposit.chain,
          },
        },
      })
      d.push(`link ${linkUrl.length} characters, the payload in the fragment`)
      report.link = { length: linkUrl.length, handoffId: minted.handoffId, terms: Object.keys(minted.terms) }
    })
    if (!handed) throw new Error("no handoff, so the wallet has no link to open")

    let served: any
    const opened = await step(4, "the wallet opens the link and re-checks both proofs", null, async (d) => {
      link = parseInvoiceHandoffUrl(linkUrl)
      expect(!("payer" in link.terms), "the decoded terms name a payer")
      d.push(`decoded: transfer ${link.transferId}, network ${link.network.name}, no payer in the terms`)

      const got = await fetch(`${link.proofs.origin}/handoff/${link.proofs.id}`, {
        headers: { "x-obsidion-handoff-token": link.proofs.token },
      })
      expect(got.ok, `the handoff read answered ${got.status}`)
      served = await got.json()
      expect(served.payout.publicInputs.length === 13, "the served payout proof is not this circuit's")
      d.push(
        `read over the capability header: ${served.invoice.leafCount} leaf, payout 13 public inputs`,
      )

      const wrong = await fetch(`${link.proofs.origin}/handoff/${link.proofs.id}`, {
        headers: { "x-obsidion-handoff-token": "not-the-token" },
      })
      expect(wrong.status === 404, `a wrong token answered ${wrong.status}, not 404`)
      d.push("a wrong token answers 404, exactly as a handoff that never existed does")

      const deductions = await wallet.deductions()
      const address = (await checkInvoiceHandoff({
        link,
        swapFactory: wallet.swapFactory,
        publicInputs: served.payout.publicInputs,
        deductions,
      })) as Hex
      d.push(
        "checkInvoiceHandoff passed: bridge key hash, account hash, the shown IBAN and payee domain " +
          "hashed against the terms, the intent's own commitment, the figure, the currency",
      )
      d.push(
        `  funded ${link.terms.funded}: the DAI whose worst swap yields Bridge's ` +
          `${payoutProof.statement.sourceAmount}, + tip ${deductions.tip} + cut ${deductions.cut} ` +
          `+ relayer tip ${link.terms.relayerTip}`,
      )
      d.push(`  the proof publishes deposit ${address}`)
      expect(
        address.toLowerCase() === payment.deposit.toAddress.toLowerCase(),
        `the proof funds ${address}, Bridge named ${payment.deposit.toAddress}`,
      )
      report.checks = { depositAddress: address, deductions: { tip: deductions.tip, cut: deductions.cut } }
    })
    if (!opened) throw new Error("the link did not check out, so nothing may be signed")

    let derived!: string
    await step(5, "the wallet derives the escrow with ITS OWN account as the payer", null, async (d) => {
      const terms = invoiceTermsFor(link, wallet.address)
      expect(terms.payer === wallet.address.toBigInt(), "the terms do not carry the wallet's address")
      const salt = await invoiceTermsHash(terms)
      const keys = await deriveDeterministicPaylinkKeys(masterSecret, 0, 0, DEFAULT_CONTRACTS.paylinkInvoice)
      // `invoiceEscrowInstance` hashes the artifact into the address, and a raw compiled JSON
      // hashes differently from a loaded `ContractArtifact`. The service derives through
      // `getHardcodedArtifact`, which loads; deriving from the bare import here would name an
      // escrow nobody funds.
      const escrowArtifact = loadContractArtifact(paylinkInvoiceArtifact as never)
      const instance = await invoiceEscrowInstance({
        artifact: escrowArtifact as never,
        terms,
        keys,
      })
      derived = instance.address.toString()

      // The same terms under the service's own account derive a different address, which is what
      // "the terms carry no payer" buys: a link cannot name an escrow belonging to anyone else.
      const asService = invoiceTermsFor(link, wallet.address)
      const servicePayer = (report.transfer as any).serviceDepositor
      asService.payer = servicePayer ? BigInt(servicePayer) : asService.payer + 1n
      const other = await invoiceEscrowInstance({
        artifact: escrowArtifact as never,
        terms: asService,
        keys,
      })
      expect(other.address.toString() !== derived, "the escrow address does not depend on the payer")

      d.push(`payer ${wallet.address.toString()}`)
      d.push(`terms hash (the escrow's salt) ${salt.toString()}`)
      d.push(`escrow the WALLET derived ${derived}`)
      d.push(`the same terms under the service's account derive ${other.address.toString()} — a different escrow`)
      report.derived = derived
    })

    let txHash: string | null = null
    const before = await balanceOf(payment.deposit.toAddress)
    await step(6, "one sponsored transaction funds the escrow and claims it", null, async (d) => {
      expect(funded, "the payer was never funded, so nothing can be pulled")
      const held = await wallet.balance()
      expect(
        held >= BigInt(link.terms.funded),
        `the payer holds ${held}, under the ${link.terms.funded} the escrow pulls`,
      )
      d.push(`the payer holds ${held}, the terms pull ${link.terms.funded}`)

      const sponsor = await wallet.sponsor()
      expect(!!sponsor, "no ClaimFPC to sponsor the payment through")
      const terms = invoiceTermsFor(link, wallet.address)
      const depositAddress = (report.checks as { depositAddress?: Hex } | undefined)?.depositAddress
      expect(!!depositAddress, "the link check recorded no deposit address")
      const leg = await wallet.swapLeg(terms, depositAddress!)
      d.push(`swap escrow ${leg.plan.escrow} pays Bridge's ${depositAddress} in USDC`)
      const sent = await wallet.paylink.payInvoiceEscrowSponsored(
        {
          terms,
          masterSecret,
          swap: leg.swap,
          swapBroadcast: leg.swapBroadcast,
          invoice: {
            now: BigInt(served.invoice.now),
            leafCount: served.invoice.leafCount,
            ...(served.invoice.pageRootCount !== undefined
              ? { pageRootCount: served.invoice.pageRootCount }
              : {}),
            dkim: served.invoice.dkim,
            candidates: served.invoice.candidates,
            capsules: served.invoice.capsules,
          },
          payout: {
            publicInputs: served.payout.publicInputs,
            proofFields: served.payout.proofFields,
            vk: { fields: served.payout.vk.fields },
          },
        },
        sponsor!,
        { operationId: `handoff-${messageId}` },
      )
      txHash = sent.txHash
      const escrowAddress = sent.escrowAddress.toString()
      expect(
        escrowAddress === derived,
        `the transaction funded ${escrowAddress}, the wallet derived ${derived}`,
      )
      const receipt = await node.getTxReceipt(TxHash.fromString(sent.txHash)).catch(() => null)
      d.push(`tx ${sent.txHash} — ONE transaction, funding and claiming`)
      d.push(`it funded ${escrowAddress}, the address the wallet derived, to the character`)
      d.push(
        `sponsored by ClaimFPC ${sponsor!.fpcAddress.toString()}: four dispatched calls — the ` +
          "account's authorization, fund, claim, and the token's publish_da",
      )
      d.push(`fee paid by the sponsor: ${receipt?.transactionFee ?? "(receipt not read)"}`)

      const reported = await call(`${base}/handoff/${minted.handoffId}/sent`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-obsidion-handoff-token": minted.token,
        },
        body: JSON.stringify({ txHash: sent.txHash, escrowAddress }),
      })
      expect(reported.status === 200, `reporting the transaction answered ${reported.status}`)
      const status = await fetch(`${base}/handoff/${minted.handoffId}/status`, {
        headers: { "x-obsidion-handoff-token": minted.token },
      })
      const seen = (await status.json()) as { sent: { txHash: string } | null }
      expect(seen.sent?.txHash === sent.txHash, "the service did not record the transaction")
      d.push(`the page's poll now sees it: ${seen.sent!.txHash}`)
      report.payment = {
        txHash: sent.txHash,
        escrowAddress,
        sponsor: sponsor!.fpcAddress.toString(),
        feePaid: receipt?.transactionFee?.toString() ?? null,
      }
    })

    await step(7, "L1 shows the deposit address funded, read by this run", null, async (d) => {
      const [whole, fraction = ""] = String(payment.deposit.amount).split(".")
      const expected = BigInt(whole! + fraction.padEnd(decimals, "0"))
      d.push(`${wallet.l1Token}.balanceOf(${payment.deposit.toAddress}) before: ${before}`)
      expect(txHash !== null, "no transaction was sent, so L1 can only show what was there before")

      const deadline = Date.now() + L1_TIMEOUT_MS
      let after = before
      while (Date.now() < deadline) {
        after = await balanceOf(payment.deposit.toAddress)
        if (after !== before) break
        await new Promise((r) => setTimeout(r, 5_000))
      }
      d.push(`after: ${after}`)
      d.push(`delta ${after - before}, expected ${expected} (${payment.deposit.amount} at ${decimals} places)`)
      report.l1 = {
        token: wallet.l1Token,
        before: before.toString(),
        after: after.toString(),
        expected: expected.toString(),
      }
      expect(after !== before, `L1 never moved in ${L1_TIMEOUT_MS / 60_000} minutes (still ${after})`)
      expect(
        after - before === expected,
        `the deposit address moved by ${after - before}, expected exactly ${expected}`,
      )
      d.push("read with viem against the profile's L1 RPC, not through the service")
    })

    ok = steps.every((s) => s.ok)
  } catch (err) {
    console.error(`\nthe run stopped: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    rule("Accounts")
    console.log(`  service depositor  ${(report.transfer as any)?.serviceDepositor ?? "(not reached)"}`)
    console.log(`  payer's wallet     ${wallet.address.toString()}`)
    console.log(
      `  different accounts ${
        (report.transfer as any)?.serviceDepositor !== wallet.address.toString()
      }`,
    )

    rule("Faked, by interface")
    for (const name of faked) console.log(`  ${name}`)
    console.log("  DNS (the corpus signing key is in nobody's zone)")
    console.log("  Prover (the SERVICE's proof job only; the escrow's two proofs are real)")

    if (deviations.length > 0) {
      rule("What this run had to work around, and what that costs")
      for (const note of deviations) console.log(`  - ${note}`)
    }

    rule("Steps")
    for (const s of steps) console.log(`  ${s.ok ? "PASS" : "GAP "} ${s.n}. ${s.title}`)
    for (const s of steps.filter((x) => !x.ok)) console.log(`\n  GAP ${s.n}: ${s.error}`)

    console.log(
      `\n${ok ? "PASS" : "GAP"} — ${steps.filter((s) => s.ok).length}/${steps.length} steps, ` +
        `${Math.round((Date.now() - startedAt) / 1000)}s wall clock`,
    )
    console.log(JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2))

    await wallet.stop()
    await shutdown()
    await new Promise<void>((r) => server.close(() => r()))
    await prover.close()
    await bridge.close()
    await profile.close()
    dns.restore()
    await db.close()
    if (!ok) process.exitCode = 1
  }
}

await main().catch((err) => {
  console.error("\nthe run could not start:", err instanceof Error ? err.stack : err)
  process.exitCode = 1
})
