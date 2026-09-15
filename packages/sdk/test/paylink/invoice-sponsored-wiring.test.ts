import { beforeEach, describe, expect, it, vi } from "vitest"
import { NO_FROM } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Capsule } from "@aztec/stdlib/tx"

vi.mock("../../src/services/claimSponsor.js", () => ({
  chainInfoFields: vi.fn(async () => ({ chainId: new Fr(1), version: new Fr(1) })),
  contractClassWitness: vi.fn(async () => ({ artifactHash: Fr.ZERO })),
  registerSponsorFpc: vi.fn(async () => ({})),
  // The one passkey signature the batch carries, taken through the fixture's auth provider.
  authorizeSponsoredBatch: vi.fn(
    async (
      _wallet: unknown,
      _contracts: unknown,
      _sponsor: unknown,
      _user: unknown,
      auth: { createAuthWit: (hash: Fr) => Promise<unknown> },
      intents: Fr[],
    ) => ({
      accountCall: { call: "account authorization" },
      intentHashes: intents,
      combinedAuthWitness: await auth.createAuthWit(new Fr(456)),
    }),
  ),
}))
vi.mock("../../src/services/sponsoredTeeOperation.js", () => ({
  buildSponsoredTeeOperation: vi.fn(async () => ({
    payload: { calls: "sponsored payment" },
    sendOpts: { additionalScopes: [ESCROW], finalize: vi.fn(), fee: {} },
  })),
}))
vi.mock("@aztec/aztec.js/authorization", () => ({
  computeAuthWitMessageHash: vi.fn(async () => new Fr(123)),
}))
vi.mock("../../src/feePaymentMethod/sponsoredCall.js", () => ({
  computeIntentsOnlySignatureHash: vi.fn(async () => new Fr(456)),
}))
vi.mock("../../src/services/paylink/invoiceEscrow.js", async (original) => ({
  ...(await original<typeof import("../../src/services/paylink/invoiceEscrow.js")>()),
  invoiceEscrowContract: vi.fn(),
}))

import { PaylinkService } from "../../src/services/PaylinkService.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { buildSponsoredTeeOperation } from "../../src/services/sponsoredTeeOperation.js"
import {
  claimInvoiceEscrow,
  invoiceEscrowContract,
  PAYOUT_CAPSULE_SLOT,
  type InvoiceClaimWitness,
} from "../../src/services/paylink/invoiceEscrow.js"
import { invoiceTermsArg, type InvoiceTerms } from "../../src/services/paylink/invoiceDeposit.js"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"

const USER = AztecAddress.fromBigIntUnsafe(11n)
const TOKEN = AztecAddress.fromBigIntUnsafe(22n)
const ESCROW = AztecAddress.fromBigIntUnsafe(33n)
const terms: InvoiceTerms = {
  payer: USER.toBigInt(),
  token: TOKEN.toBigInt(),
  payeeDomainHash: 1n,
  ibanHash: 2n,
  invoiceMinor: 100n,
  currency: 3n,
  intentLen: 1n,
  intent: [1n, 0n, 0n],
  funded: 120n,
  swapFactory: 6n,
  relayerTip: 7n,
  dkimKeyHash: 4n,
  bridgeKeyHash: 5n,
}
const field = (n: number) => new Fr(n).toString()
const request = {
  terms,
  masterSecret: new Fr(9),
  invoice: {
    now: 100n,
    leafCount: 1,
    dkim: [field(1)],
    candidates: [field(2)],
    capsules: [{ slot: 0, fields: [field(3)] }],
  },
  payout: {
    publicInputs: Array.from({ length: 13 }, () => field(4)),
    proofFields: [field(5)],
    vk: { fields: [field(6)] },
  },
  swap: { recovery: 8n, nonce: new Fr(10), meta: Array.from({ length: 7 }, () => Fr.ZERO) },
  swapBroadcast: { call: "swap broadcast" } as never,
}
const sponsor = {
  fpcAddress: AztecAddress.fromBigIntUnsafe(44n),
  fpcArtifact: {} as never,
  railId: 1,
  gate: "nameClaim" as const,
  policy: {} as never,
}

function fixture() {
  const sign = vi.fn(async () => ({ witness: "signed pull" }))
  const resolveSpendMetadata = vi.fn()
  const resolveDepositSpendMetadata = vi.fn()
  const account = Object.assign(Object.create(ObsidionAccount.prototype), {
    getAddress: () => USER,
    getAuthProvider: () => ({ createAuthWit: sign }),
    makeSpendMetadataResolver: async () => resolveSpendMetadata,
    makeDepositSpendMetadataResolver: async () => resolveDepositSpendMetadata,
  })
  const sendTx = vi.fn(async () => ({ receipt: { txHash: { toString: () => "0xabc" } } }))
  const transfer = vi.fn(() => ({ action: "pull" }))
  const wallet = { node: {}, sendTx }
  const service = new PaylinkService(
    wallet as never,
    account,
    {
      tokenAddress: TOKEN,
      getTokenContract: async () => ({ address: TOKEN, methods: { transfer } }),
    } as never,
    {} as never,
    undefined,
    {} as never,
  )
  const claimCall = {
    with: vi.fn(function (this: unknown, _options: { capsules: Capsule[] }) {
      return this
    }),
  }
  const claim = vi.fn(() => claimCall)
  const claimPdf = vi.fn(() => claimCall)
  vi.mocked(invoiceEscrowContract).mockReturnValue({
    address: ESCROW,
    methods: { claim, claim_pdf: claimPdf },
  } as never)
  return {
    service,
    sign,
    sendTx,
    claim,
    claimPdf,
    claimCall,
    transfer,
    resolveSpendMetadata,
    resolveDepositSpendMetadata,
  }
}

beforeEach(() => vi.clearAllMocks())

describe("invoice payment sponsorship", () => {
  it.each([
    [{ pageRootCount: 1 }, /complete pdf-bound-v3/],
    [{ format: "pdf-bound-v2", pageRootCount: 1 }, /complete pdf-bound-v3/],
    [{ format: "pdf-bound-v3", pageRootCount: 0 }, /one to four/],
    [{ format: "pdf-bound-v3", pageRootCount: 5 }, /one to four/],
    [{ format: "pdf-bound-v3", pageRootCount: 1.5 }, /one to four/],
    [{ format: "pdf-bound-v3" }, /specify its page count/],
  ] as const)(
    "refuses incomplete PDF formats before constructing a claim (case %#)",
    (change, message) => {
      const f = fixture()
      const escrow = { address: ESCROW, methods: { claim: f.claim, claim_pdf: f.claimPdf } }
      expect(() =>
        claimInvoiceEscrow({
          escrow: escrow as never,
          terms,
          invoice: { ...request.invoice, ...change } as InvoiceClaimWitness,
          payout: request.payout,
          swap: request.swap,
        }),
      ).toThrow(message)
      expect(f.claim).not.toHaveBeenCalled()
      expect(f.claimPdf).not.toHaveBeenCalled()
    },
  )

  it.each([false, true])(
    "signs one funding pull and sends the claim with the swap broadcast (PDF: %s)",
    async (pdf) => {
      const f = fixture()
      vi.spyOn(f.service, "invoiceEscrow").mockResolvedValue({
        instance: { address: ESCROW },
        artifact: {},
        keys: {},
      } as never)
      const input = {
        ...request,
        invoice: {
          ...request.invoice,
          ...(pdf ? { format: "pdf-bound-v3" as const, pageRootCount: 1 } : {}),
        },
      }
      const result = await f.service.payInvoiceEscrowSponsored(input, sponsor, {
        operationId: "invoice-test",
      })
      expect(f.sign).toHaveBeenCalledTimes(1)
      expect(f.sign).toHaveBeenCalledWith(new Fr(456))
      expect(f.transfer).toHaveBeenCalledWith(USER, ESCROW, terms.funded, expect.anything(), 0)
      expect(computeAuthWitMessageHash).toHaveBeenCalledWith(
        { caller: ESCROW, action: { action: "pull" } },
        { chainId: new Fr(1), version: new Fr(1) },
      )
      expect(pdf ? f.claimPdf : f.claim).toHaveBeenCalledTimes(1)
      const args = (pdf ? f.claimPdf : f.claim).mock.calls[0]!
      expect(args).toHaveLength(8)
      expect(args[0]).toEqual(invoiceTermsArg(terms))
      expect(args[6]).toEqual({ recovery: 8n, nonce: new Fr(10) })
      expect(args[7]).toHaveLength(7)
      expect((pdf ? f.claimPdf : f.claim).mock.calls[0]![2]).toBe(
        pdf ? 1 : request.invoice.leafCount,
      )
      const capsules = f.claimCall.with.mock.calls[0]![0].capsules
      expect(capsules.map((c: { storageSlot: Fr }) => c.storageSlot.toNumber())).toEqual([
        0,
        PAYOUT_CAPSULE_SLOT,
      ])
      const build = vi.mocked(buildSponsoredTeeOperation).mock.calls[0]![1]
      expect(build.operations).toHaveLength(1)
      expect(build.teeUnsignedInteractions).toEqual([request.swapBroadcast])
      expect(build.operationClassWitnesses).toHaveLength(1)
      expect(build.resolveSpendMetadata).toBe(f.resolveSpendMetadata)
      expect(build.resolveDepositSpendMetadata).toBe(f.resolveDepositSpendMetadata)
      expect(build.combinedAuthWitness).toEqual({ witness: "signed pull" })
      expect(f.sendTx).toHaveBeenCalledTimes(1)
      expect(f.sendTx).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          from: NO_FROM,
          sendMessagesAs: USER,
          additionalScopes: [USER, ESCROW],
          operationId: "invoice-test",
          finalize: expect.any(Function),
        }),
      )
      expect(result).toEqual({ escrowAddress: ESCROW, txHash: "0xabc" })
    },
  )

  it.each([
    [{ payer: 99n }, /payer/],
    [{ token: 99n }, /token/],
    [{ funded: 0n }, /positive/],
  ] as const)("refuses invalid funding terms before signing (case %#)", async (change, message) => {
    const f = fixture()
    await expect(
      f.service.payInvoiceEscrowSponsored({ ...request, terms: { ...terms, ...change } }, sponsor),
    ).rejects.toThrow(message)
    expect(f.sign).not.toHaveBeenCalled()
    expect(f.sendTx).not.toHaveBeenCalled()
  })
})
