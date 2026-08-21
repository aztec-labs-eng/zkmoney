/**
 * Tag-sender wiring guard for the ClaimFPC-sponsored paylink paths.
 *
 * `paylink-create-wiring.test.ts` pins the same property on the account-paid
 * `createPaylinkContract`. This pins the sponsored twin, which is what the web
 * wallet ships: the deposit MUST go out with `sendMessagesAs = escrow`.
 *
 * Why it matters: the oxide token delivers balance notes with a bare
 * `MessageDelivery::onchain_unconstrained()`, so their tag sender is the
 * tx-level one. PXE discovery scans `getSenders() ∪ keyStore.getAccounts()`,
 * and a link holder knows exactly one of those senders — the reconstructed
 * escrow. Dispatch the deposit as the creator and the escrow's note is
 * discoverable only inside the creator's own PXE; every other wallet's claim
 * reads a zero escrow balance and reverts inside the token with
 * "Balance too low", AFTER the `PaylinkNote` read passes (that note carries a
 * contract-side `with_sender(self.address)`, so it is found either way).
 *
 * The claim direction is pinned too: it keeps `sendMessagesAs = user`, since
 * its payout note is the claimer's own.
 *
 * `direct/cold-claim.test.ts` is the end-to-end proof that an escrow-tagged
 * deposit is claimable from a PXE that never saw the creator; it runs the
 * account-paid create, so the sponsored path's only untested delta was this
 * dispatch option.
 *
 * Everything before dispatch (key derivation, authwit, the ClaimFPC batch and
 * its TEE signing) is stubbed — only the dispatch options are under test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { NO_FROM } from "@aztec/aztec.js/account"

const INSTANCE_ADDR = AztecAddress.fromBigIntUnsafe(33n)
const USER_ADDR = AztecAddress.fromBigIntUnsafe(11n)
const TOKEN_ADDR = AztecAddress.fromBigIntUnsafe(44n)
const FPC_ADDR = AztecAddress.fromBigIntUnsafe(55n)

const { depositSpy, claimSpy } = vi.hoisted(() => ({
  depositSpy: vi.fn(() => ({ __fake: "depositInteraction" })),
  claimSpy: vi.fn(() => ({ __fake: "claimInteraction" })),
}))

// The escrow contract handle: `deposit` on create, `claim` on claim.
vi.mock("@aztec/aztec.js/contracts", async (importActual) => {
  const actual = await importActual<typeof import("@aztec/aztec.js/contracts")>()
  return {
    ...actual,
    Contract: {
      ...(actual.Contract as object),
      at: vi.fn(() => ({ methods: { deposit: depositSpy, claim: claimSpy } })),
    },
  }
})

// Counterfactual address derivation — a fake instance stands in for the real
// class-id/public-keys computation.
vi.mock("@aztec/stdlib/contract", async (importActual) => {
  const actual = await importActual<typeof import("@aztec/stdlib/contract")>()
  return {
    ...actual,
    getContractInstanceFromInstantiationParams: vi.fn(async () => ({
      address: INSTANCE_ADDR,
      initializationHash: Fr.ZERO,
      publicKeys: { __fake: "publicKeys" },
    })),
  }
})

vi.mock("../../src/services/paylink/paylinkKeys.js", () => ({
  registerPaylinkContractWithKeys: vi.fn(async () => undefined),
  reconstructPaylinkPublicKeys: vi.fn(async () => ({ __fake: "publicKeys" })),
  deriveDeterministicPaylinkKeys: vi.fn(async () => paylinkKeyMaterial()),
}))

vi.mock("../../src/services/claimSponsor.js", () => ({
  chainInfoFields: vi.fn(async () => ({ chainId: new Fr(31337n), version: new Fr(1n) })),
  contractClassWitness: vi.fn(async () => ({ __fake: "classWitness" })),
  registerSponsorFpc: vi.fn(async () => ({ __fake: "fpcArtifact" })),
  buildAccountBatchCall: vi.fn(async () => ({ __fake: "accountCall" })),
}))

vi.mock("../../src/services/sponsoredTeeOperation.js", () => ({
  buildSponsoredTeeOperation: vi.fn(async () => ({
    payload: { __fake: "payload" },
    sendOpts: {
      additionalScopes: [INSTANCE_ADDR],
      finalize: { __fake: "finalize" },
      fee: { __fake: "fee" },
    },
  })),
}))

vi.mock("../../src/feePaymentMethod/sponsoredCall.js", () => ({
  computeIntentsOnlySignatureHash: vi.fn(async () => Fr.ZERO),
}))

vi.mock("@aztec/aztec.js/authorization", () => ({
  computeAuthWitMessageHash: vi.fn(async () => Fr.fromString("0xa11ce")),
}))

import { PaylinkService } from "../../src/services/PaylinkService.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"

function paylinkKeyMaterial() {
  return {
    publicKeys: { __fake: "publicKeys" },
    secretKey: Fr.fromString("0x77"),
    taggingSecret: Fr.fromString("0x88"),
    taggingPublicKey: { __fake: "taggingPublicKey" },
  }
}

/**
 * `asObsidionAccount()` gates the sponsored paths on a real `instanceof`, so the
 * stub is built on the prototype rather than as a plain object.
 */
function makeAccount() {
  const account = Object.create(ObsidionAccount.prototype) as ObsidionAccount
  return Object.assign(account, {
    getAddress: () => USER_ADDR,
    getAuthProvider: () => ({ createAuthWit: vi.fn(async () => ({ __fake: "authwit" })) }),
    makeSpendMetadataResolver: vi.fn(async () => async () => ({} as never)),
    makeDepositSpendMetadataResolver: vi.fn(async () => async () => ({} as never)),
  })
}

function makeService() {
  const sendTx = vi.fn(async (_payload: unknown, _opts: unknown) => ({
    receipt: { txHash: { toString: () => "0xabc" } },
  }))
  const wallet: any = { node: {}, sendTx, registerSender: vi.fn(async () => undefined) }
  const tokenService: any = {
    tokenAddress: TOKEN_ADDR,
    getTokenContract: vi.fn(async () => ({
      address: TOKEN_ADDR,
      methods: { transfer: vi.fn(() => ({ __fake: "transferInteraction" })) },
    })),
  }
  const service = new PaylinkService(
    wallet,
    makeAccount(),
    tokenService,
    { getArtifactForContract: vi.fn(async () => ({ __fake: "artifact" })) } as any,
    undefined,
    { __fake: "teeSigner" } as any,
  )
  // Nonce-slot scan is a node read; the key material it lands on is what matters here.
  ;(service as any).deriveDepositKeys = vi.fn(async () => paylinkKeyMaterial())
  // Class-id + keystore registration of the reconstructed escrow (claim side).
  ;(service as any).reconstructPaylinkContract = vi.fn(async () => ({
    contract: { methods: { claim: claimSpy } },
    instance: {
      address: INSTANCE_ADDR,
      initializationHash: Fr.ZERO,
      publicKeys: { __fake: "publicKeys" },
    },
  }))
  return { service, sendTx }
}

const sponsor = {
  fpcAddress: FPC_ADDR,
  fpcArtifact: { __fake: "fpcArtifact" } as any,
  policy: { __fake: "policy" } as any,
}

const linkParams = {
  secret: Fr.fromString("0x77"),
  initHash: Fr.ZERO,
  txHash: Fr.fromString("0x1234").toString(),
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  amount: 3_000_000_000_000_000_000n,
  taggingPublicKey: { __fake: "taggingPublicKey" } as any,
}

describe("sponsored paylink dispatch — tag sender", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("createSponsoredPaylink tags the deposit from the escrow, not the creator", async () => {
    const { service, sendTx } = makeService()

    await service.createSponsoredPaylink(
      {
        amount: linkParams.amount,
        token: TOKEN_ADDR,
        until_claimable: 86_400n,
        masterSecret: Fr.fromString("0x99"),
      },
      sponsor,
      { operationId: "op-123" },
    )

    expect(sendTx).toHaveBeenCalledTimes(1)
    const opts = sendTx.mock.calls[0]![1] as any
    // The regression: `user` here leaves the escrow note undiscoverable to every
    // wallet but the creator's, and the claim dies in the token.
    expect(opts.sendMessagesAs).toBe(INSTANCE_ADDR)
    expect(opts.from).toBe(NO_FROM)
    expect(opts.additionalScopes).toEqual([USER_ADDR, INSTANCE_ADDR])
    expect(opts.kind).toBe("paylink-create")
    expect(opts.operationId).toBe("op-123")
    expect(depositSpy).toHaveBeenCalledTimes(1)
  })

  it("claimSponsoredPaylink tags the payout from the claimer", async () => {
    const { service, sendTx } = makeService()

    await service.claimSponsoredPaylink(linkParams, sponsor)

    expect(sendTx).toHaveBeenCalledTimes(1)
    const opts = sendTx.mock.calls[0]![1] as any
    expect(opts.sendMessagesAs).toBe(USER_ADDR)
    expect(opts.additionalScopes).toEqual([USER_ADDR, INSTANCE_ADDR])
    expect(opts.kind).toBe("paylink-claim")
    expect(claimSpy).toHaveBeenCalledTimes(1)
  })
})
