/**
 * Real LOCAL fund -> claim_pdf -> _settle -> OxideToken.withdraw transaction.
 *
 * Run from packages/sdk with pnpm exec vitest, never pnpm test (its script deletes shared pxe-*).
 * INVOICE_PDF_SANDBOX=1 PDF_E2E_OUTPUT_DIR=/private/cache/e2e pnpm exec vitest run test/paylink/invoice/pdf-sandbox.test.ts
 *
 * Inputs are generated outside the repo by mail-extension/test/objects/prove.node.test.ts. The
 * contracts-ready marker is written only after the escrow's admitted keys and artifact are built.
 * All accounts, token funding and payout signatures are synthetic. No L1 withdrawal is finalized.
 */
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest"
import { access, mkdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"

import { Fr } from "@aztec/aztec.js/fields"
import { waitForTx } from "@aztec/aztec.js/node"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { TxHash } from "@aztec/stdlib/tx"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { PaylinkService } from "../../../src/services/PaylinkService.js"
import { packIntent, type InvoiceTerms } from "../../../src/services/paylink/invoiceDeposit.js"
import type { InvoiceClaimWitness } from "../../../src/services/paylink/invoiceEscrow.js"
import { setupInvoicePdfSandbox } from "../../utils/invoicePdfSandbox.js"
import { localPayoutFixture, LOCAL_PAYOUT_SOURCE, type LocalPayoutFixture } from "../../utils/invoicePayoutFixture.js"
import { getChainTimestamp } from "../../utils/email.js"
import { inspectTransaction } from "../../utils/txInspector.js"

const CONTRACTS = fileURLToPath(new URL("../../../../contracts/", import.meta.url))
const WITHDRAW_TIP = 100_000_000_000_000_000n
const PDF_BODY_SLOT = 0x30001
const PDF_PAGE_BASE = 0x30020
const PDF_BODY_PROOF_AT = 1 + 80 // root kind, then the public BoundBodyClaim
const RECURSIVE_PROOF_FIELDS = 410

interface SavedInvoice {
  invoice: Omit<InvoiceClaimWitness, "now"> & { now: string }
  claim: string[]
}

async function waitForFile(path: string): Promise<void> {
  const deadline = Date.now() + 5_400_000
  let lastReport = 0
  for (;;) {
    try { await access(path); return } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for the local proof prerequisite ${path}`)
    if (Date.now() - lastReport >= 30_000) {
      console.log(`[invoice-local] waiting for ${path}`)
      lastReport = Date.now()
    }
    await delay(1_000)
  }
}

describe.skipIf(process.env.INVOICE_PDF_SANDBOX !== "1")("PDF invoice LOCAL settlement with real proofs", () => {
  let sandbox: Awaited<ReturnType<typeof setupInvoicePdfSandbox>> | undefined
  let output: string
  let payouts: LocalPayoutFixture[]

  beforeAll(async () => {
    if (!process.env.PDF_E2E_OUTPUT_DIR) throw new Error("PDF_E2E_OUTPUT_DIR must name the private synthetic proof output directory")
    output = resolve(process.env.PDF_E2E_OUTPUT_DIR)
    await mkdir(output, { recursive: true })
    console.log("[invoice-local] creating an isolated PXE, fresh lab account and locally funded asset")
    sandbox = await setupInvoicePdfSandbox()
    console.log(`[invoice-local] isolated state ${sandbox.directory}`)
    payouts = []
    for (const count of [1, 2]) {
      payouts.push(await localPayoutFixture({ directory: output, name: `pdf-${count}` }))
    }
  }, 7_200_000)

  // Load only after the awaited proof exists. A corrected proof/root must never be submitted using
  // an artifact cached while its producer was still rebuilding the admitted commitments.
  async function invoiceService(): Promise<PaylinkService> {
    if (!sandbox) throw new Error("Local sandbox setup did not finish")
    await waitForFile(join(output, "contracts-ready"))
    const fresh = async (folder: string, contract: string) => loadContractArtifact(JSON.parse(await readFile(join(CONTRACTS, "src/artifacts/target", folder, `${folder}-${contract}.json`), "utf8")))
    const invoiceArtifact = await fresh("paylink_invoice", "PaylinkInvoice")
    const nullifiersArtifact = await fresh("invoice_nullifiers", "InvoiceNullifiers")
    sandbox.contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkInvoice, invoiceArtifact)
    sandbox.contractService.overrideArtifact(DEFAULT_CONTRACTS.invoiceNullifiers, nullifiersArtifact)
    const nullifiers = await getContractInstanceFromInstantiationParams(nullifiersArtifact, { salt: Fr.ZERO })
    const classKeys = await readFile(join(CONTRACTS, "contracts/paylink/paylink_invoice/src/class_keys.nr"), "utf8")
    expect(classKeys).toContain(nullifiers.address.toString())
    expect(classKeys).toMatch(/FUNDING_CUT:\s*u128\s*=\s*0;/)
    const circuitKeys = await readFile(join(CONTRACTS, "contracts/paylink/paylink_invoice/src/circuit_keys.nr"), "utf8")
    const payoutKey = circuitKeys.match(/PAYOUT_VKEY_HASH:\s*Field\s*=\s*(0x[\da-f]+|\d+)/i)?.[1]
    expect(payoutKey).toBeDefined()
    for (const payout of payouts) expect(BigInt(payout.proof.vk.hash)).toBe(BigInt(payoutKey!))
    return new PaylinkService(sandbox.wallet, sandbox.accounts[0]!, sandbox.tokenService, sandbox.contractService, undefined, sandbox.teeSigner)
  }

  afterAll(async () => {
    if (sandbox) await sandbox.wallet.pxe.stop()
    // The task-owned directory is retained for diagnostics; no shared PXE directory is touched.
  })

  it.each([1, 2])("settles a %i-page proof and rejects substitutions", async (count) => {
    if (!sandbox) throw new Error("Local sandbox setup did not finish")
    const path = join(output, `pdf-${count}.json`)
    await waitForFile(path)
    const otherPath = join(output, `pdf-${count === 1 ? 2 : 1}.json`)
    await waitForFile(otherPath)
    const paylink = await invoiceService()
    const saved = JSON.parse(await readFile(path, "utf8")) as SavedInvoice
    expect(saved.claim).toHaveLength(7)
    expect(BigInt(saved.claim[1]!)).toBe(payouts[count - 1]!.expected.minor)
    // Attachment proofs authenticate bytes. DKIM expiry is checked by the escrow at execution, so
    // use the sandbox's current chain clock instead of the generator's earlier wall-clock sample.
    const chainTime = BigInt(await getChainTimestamp(sandbox.node))
    const invoice = { ...saved.invoice, now: chainTime }
    expect(invoice.format).toBe("pdf-bound-v2")
    expect(invoice.pageRootCount).toBe(count)
    const payout = payouts[count - 1]!
    expect(payout.proof.sourceAmount).toBe(LOCAL_PAYOUT_SOURCE)
    expect(payout.proof.sourceCurrency).toBe("usdc")
    expect(payout.proof.sourceRail).toBe("ethereum")
    expect(payout.proof.ibanHash).toBe(BigInt(saved.claim[6]!))
    const terms: InvoiceTerms = {
      payer: sandbox.accounts[0]!.getAddress().toBigInt(), token: sandbox.tokenContract.address.toBigInt(),
      payeeDomainHash: BigInt(saved.claim[0]!), invoiceMinor: BigInt(saved.claim[1]!), currency: BigInt(saved.claim[2]!),
      ibanHash: BigInt(saved.claim[6]!), dkimKeyHash: BigInt(saved.claim[5]!), bridgeKeyHash: payout.proof.bridgeKeyHash,
      ...packIntent(payout.intentId), funded: LOCAL_PAYOUT_SOURCE + WITHDRAW_TIP,
    }
    const options = {
      resolveSpendMetadata: sandbox.resolveSpendMetadata,
      resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      sendOptions: { from: sandbox.accounts[0]!.getAddress(), fee: { paymentMethod: sandbox.sponsoredFeePaymentMethod } },
    }
    const request = (data: InvoiceClaimWitness) => ({ terms, masterSecret: Fr.random(), invoice: data, payout: payout.proof })

    const malformedPage = structuredClone(invoice)
    const page = malformedPage.capsules.find((capsule) => capsule.slot === PDF_PAGE_BASE)
    expect(page).toBeDefined()
    page!.fields[0] = new Fr(2).toString()
    await expect(paylink.payInvoiceEscrow(request(malformedPage), options)).rejects.toThrow(/PDF page proof has an unknown kind/)

    const otherInvoice = JSON.parse(await readFile(otherPath, "utf8")) as SavedInvoice
    const otherBody = otherInvoice.invoice.capsules.find((capsule) => capsule.slot === PDF_BODY_SLOT)
    const substitutedProof = structuredClone(invoice)
    const body = substitutedProof.capsules.find((capsule) => capsule.slot === PDF_BODY_SLOT)
    expect(body).toBeDefined()
    expect(otherBody).toBeDefined()
    expect(body!.fields).toHaveLength(PDF_BODY_PROOF_AT + RECURSIVE_PROOF_FIELDS)
    expect(otherBody!.fields).toHaveLength(PDF_BODY_PROOF_AT + RECURSIVE_PROOF_FIELDS)
    expect(BigInt(body!.fields[0]!)).toBe(BigInt(otherBody!.fields[0]!))
    expect(body!.fields.slice(1, PDF_BODY_PROOF_AT)).not.toEqual(otherBody!.fields.slice(1, PDF_BODY_PROOF_AT))
    // A genuine body-node proof from the other invoice has valid encoding and curve points.
    // Retaining this invoice's claim tests statement binding rather than malformed-point parsing.
    body!.fields.splice(PDF_BODY_PROOF_AT, RECURSIVE_PROOF_FIELDS, ...otherBody!.fields.slice(PDF_BODY_PROOF_AT))
    // Keep the real method: the spy proves this rejection passed the wallet's preflight simulation
    // and entered the real PXE proving path with the public statement unchanged.
    const realProve = vi.spyOn(sandbox.wallet.pxe, "proveTx")
    let proofFailure: unknown
    try {
      try { await paylink.payInvoiceEscrow(request(substitutedProof), options) }
      catch (error) { proofFailure = error }
      console.log(`[invoice-local] foreign body proof rejected; real prove calls=${realProve.mock.calls.length}: ${proofFailure instanceof Error ? proofFailure.message : String(proofFailure)}`)
      expect(proofFailure).toBeInstanceOf(Error)
      expect(realProve).toHaveBeenCalled()
      expect((proofFailure as Error).message).toContain("Failed to verify the generated proof")
    } finally {
      realProve.mockRestore()
    }

    const before = await sandbox.tokenService.getBalance(sandbox.accounts[0]!)
    const sent = await paylink.payInvoiceEscrow(request(invoice), options)
    const txHash = TxHash.fromString(sent.txHash)
    const receipt = await waitForTx(sandbox.node, txHash, { timeout: 600 })
    expect(receipt.blockNumber).toBeGreaterThan(0)
    const after = await sandbox.tokenService.getBalance(sandbox.accounts[0]!)
    expect(before - after).toBe(terms.funded)
    const effect = await inspectTransaction(txHash, sandbox.node)
    expect(effect.l2ToL1MsgCount).toBeGreaterThan(0)
    await writeFile(join(output, `settlement-${count}.json`), JSON.stringify({
      localOnly: true, realProofs: true, pageCount: count, txHash: sent.txHash,
      escrow: sent.escrowAddress.toString(), blockNumber: receipt.blockNumber,
      funded: terms.funded.toString(), balanceDecrease: (before - after).toString(),
      l2ToL1MsgCount: effect.l2ToL1MsgCount, l1Finalized: false,
      rejectedPageKind: 2, foreignProofRejectedDuringProving: true,
    }), { mode: 0o600 })
    console.log(`[invoice-local] ${count}-page invoice settled locally in ${sent.txHash}`)
  }, 7_200_000)
})
