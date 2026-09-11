/**
 * Tag-sender wiring guard for the ClaimFPC-sponsored paylink paths.
 *
 * The sponsored create keeps the creator as the tx-level tag sender, because that tx also emits the
 * creator's own notes — the funding change note and the refreshed ClaimFPC `SubscriptionNote` —
 * and those must stay discoverable after a reload, when the escrow is no longer one of the PXE's
 * accounts. (An escrow-tagged `SubscriptionNote` reads as "unsubscribed", and the wallet answers
 * that by replaying the one-per-account subscribe nullifier: every later sponsored tx then dies on
 * a nullifier collision.)
 *
 * What that costs is the escrow's own token note, which the oxide token also delivers under the
 * tx-level sender: a claimer's PXE scans `getSenders() ∪ keyStore.getAccounts()` and never holds
 * the creator, so it reads a zero escrow balance and the claim reverts inside the token with
 * "Balance too low". The create therefore returns `escrowTagSecret` — the ECDH point behind that
 * tag — for the link to carry, and every claim path registers it as an `arbitrary-secret` source.
 * `direct/escrow-tag-secret.test.ts` proves that unlocks the note on a real token; this file pins
 * the wiring that produces and consumes it.
 *
 * Everything before dispatch (key derivation, authwit, the ClaimFPC batch and its TEE signing) is
 * stubbed — only the dispatch options and the tag-secret plumbing are under test.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { NO_FROM } from "@aztec/aztec.js/account"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { VKEY_FIELD_COUNT, PROOF_FIELD_COUNT } from "@obsidion/core/constants"

const INSTANCE_ADDR = AztecAddress.fromBigIntUnsafe(33n)
const USER_ADDR = AztecAddress.fromBigIntUnsafe(11n)
const TOKEN_ADDR = AztecAddress.fromBigIntUnsafe(44n)
const FPC_ADDR = AztecAddress.fromBigIntUnsafe(55n)

const { depositSpy, claimSpy, TAG_SECRET } = vi.hoisted(() => ({
  depositSpy: vi.fn(() => ({ __fake: "depositInteraction" })),
  claimSpy: vi.fn(() => ({ __fake: "claimInteraction" })),
  TAG_SECRET: { __fake: "escrowTagSecret" },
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
  computeEscrowTagSecret: vi.fn(async () => TAG_SECRET),
  registerEscrowTagSecret: vi.fn(async () => undefined),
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
import {
  computeEscrowTagSecret,
  registerEscrowTagSecret,
} from "../../src/services/paylink/paylinkKeys.js"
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

function makeService(configuredProofRegistry?: AztecAddress) {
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
    {
      getArtifactForContract: vi.fn(async () => ({ __fake: "artifact" })),
      getConfiguredClassId: vi.fn(() => undefined),
      getContractAddress: vi.fn(async () => configuredProofRegistry),
    } as any,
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
  escrowTagSecret: TAG_SECRET as any,
}

describe("sponsored paylink dispatch — tag sender", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([false, true])("maps sponsored email deposit registries in ABI order (configured=%s)", async (configured) => {
    const proofRegistry = AztecAddress.fromBigIntUnsafe(88n)
    const oidcRegistry = AztecAddress.fromBigIntUnsafe(55n)
    const { service } = makeService(configured ? proofRegistry : undefined)
    const hash = await service.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkEmail, "test@example.com")
    await service.createSponsoredPaylink({
      amount: linkParams.amount, token: TOKEN_ADDR, until_claimable: 86_400n, masterSecret: Fr.random(),
      email: { address: "test@example.com", registryAddress: oidcRegistry,
        proofRegistryAddress: configured ? undefined : proofRegistry, vkeyHash: new Fr(66n) },
    }, sponsor)
    expect(depositSpy).toHaveBeenCalledWith(linkParams.amount, proofRegistry, oidcRegistry, hash, 0n, 86_400n, TOKEN_ADDR, USER_ADDR)
  })

  it("rejects sponsored email creation without a proof registry before deposit", async () => {
    const { service, sendTx } = makeService()
    await expect(service.createSponsoredPaylink({
      amount: linkParams.amount, token: TOKEN_ADDR, until_claimable: 86_400n, masterSecret: Fr.random(),
      email: { address: "test@example.com", registryAddress: AztecAddress.fromBigIntUnsafe(55n), vkeyHash: new Fr(66n) },
    }, sponsor)).rejects.toThrow("configure paylinkProofRegistry or pass it explicitly")
    expect(depositSpy).not.toHaveBeenCalled()
    expect(sendTx).not.toHaveBeenCalled()
  })

  it("createSponsoredPaylink tags from the creator and hands the escrow tag secret to the link", async () => {
    const { service, sendTx } = makeService()

    const params = await service.createSponsoredPaylink(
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
    expect(opts.sendMessagesAs).toBe(USER_ADDR)
    expect(opts.from).toBe(NO_FROM)
    expect(opts.additionalScopes).toEqual([USER_ADDR, INSTANCE_ADDR])
    expect(opts.kind).toBe("paylink-create")
    expect(opts.operationId).toBe("op-123")
    expect(depositSpy).toHaveBeenCalledTimes(1)

    // Without this the escrow note is findable in the creator's PXE and nowhere else.
    expect(computeEscrowTagSecret).toHaveBeenCalledWith(
      expect.objectContaining({ creator: USER_ADDR }),
    )
    expect(params.escrowTagSecret).toBe(TAG_SECRET)
  })

  it("claimSponsoredPaylink tags the payout from the claimer and registers the link's tag secret", async () => {
    const { service, sendTx } = makeService()

    await service.claimSponsoredPaylink(linkParams, sponsor)

    expect(sendTx).toHaveBeenCalledTimes(1)
    const opts = sendTx.mock.calls[0]![1] as any
    expect(opts.sendMessagesAs).toBe(USER_ADDR)
    expect(opts.additionalScopes).toEqual([USER_ADDR, INSTANCE_ADDR])
    expect(opts.kind).toBe("paylink-claim")
    expect(claimSpy).toHaveBeenCalledTimes(1)
    expect(registerEscrowTagSecret).toHaveBeenCalledWith({
      wallet: expect.anything(),
      escrow: INSTANCE_ADDR,
      secret: TAG_SECRET,
    })
  })

  it("claimSponsoredPaylink registers nothing for a link with no tag secret", async () => {
    const { service } = makeService()

    await service.claimSponsoredPaylink({ ...linkParams, escrowTagSecret: undefined }, sponsor)

    expect(registerEscrowTagSecret).not.toHaveBeenCalled()
  })

  it("includes the supplied email proof's key hash before the public inputs", async () => {
    const { service } = makeService()
    const vkey = Array.from({ length: VKEY_FIELD_COUNT }, (_, i) => new Fr(i + 1))
    const proof = Array.from({ length: PROOF_FIELD_COUNT }, () => new Fr(2))
    const public_inputs = [USER_ADDR.toField(), ...Array.from({ length: 6 }, (_, i) => new Fr(i + 3))]
      .map((field) => field.toString())

    await service.claimSponsoredPaylink(
      { ...linkParams, paylinkType: DEFAULT_CONTRACTS.paylinkEmail },
      sponsor,
      { zkProof: { vkey, proof, public_inputs } },
    )

    expect(claimSpy).toHaveBeenCalledWith(
      vkey,
      proof,
      new Fr(poseidon2Hash(vkey.map((field) => field.toBigInt()))),
      ...public_inputs.slice(1).map((hex) => Fr.fromHexString(hex)),
      USER_ADDR,
      expect.any(Fr),
    )
  })
})
