// @vitest-environment node
import { createHash } from "node:crypto"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { PublicKeys } from "@aztec-labs/aztec.js/keys"
import { Schnorr, SchnorrSignature } from "@aztec-labs/foundation/crypto/schnorr"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { describe, expect, it } from "vitest"
import {
  CardFlowError,
  checkedCosignature,
  chunksOf,
  createCardFlows,
  exitNonce,
  PartialWithdrawal,
  type VaultChain,
} from "../../../src/engine/card/cardFlows"
import type { CardOverview, CardService } from "../../../src/engine/card/cardService"
import {
  CENT,
  claimMessage,
  controllerCommitment,
  exitCommitment,
  profileCommitment,
  recoverMessage,
  vaultSecrets,
} from "../../../src/engine/card/vaultKeys"

const MSK = new Fr(0x1234567890abcdefn)
const ACCOUNT = AztecAddress.fromBigIntUnsafe(0x2an)
const ZERO_SLOT = { current: Fr.ZERO, scheduled: Fr.ZERO, appliesAt: 0n }
const NOW_MS = 1_800_000_000_000

type VaultState = {
  deployed: boolean
  controller: Fr
  profile: Fr
  exit: { current: Fr; scheduled: Fr; appliesAt: bigint }
}

function fakeChain(options: { deployedIndices?: number[]; maxNote?: bigint } = {}) {
  const log: string[] = []
  const calls: Record<string, unknown[][]> = {}
  const vaults = new Map<string, VaultState>()
  const byAddress = (a: AztecAddress) => {
    const s = vaults.get(a.toString())
    if (!s) throw new Error("fake chain: unknown vault")
    return s
  }
  const record = (name: string, ...args: unknown[]) => {
    log.push(name)
    ;(calls[name] ??= []).push(args)
    return { txHash: `0x${name}${log.length}` }
  }
  const addressOf = (salt: Fr) => AztecAddress.fromBigIntUnsafe(salt.toBigInt() % 2n ** 200n)
  const preload = new Set<string>()
  const chain: VaultChain = {
    async predict(keys) {
      const address = addressOf(keys.deploySalt)
      if (!vaults.has(address.toString())) {
        const s: VaultState = {
          deployed: false,
          controller: Fr.ZERO,
          profile: Fr.ZERO,
          exit: { ...ZERO_SLOT },
        }
        vaults.set(address.toString(), s)
      }
      return {
        version: 2,
        salt: keys.deploySalt,
        deployer: AztecAddress.ZERO,
        currentContractClassId: new Fr(1),
        originalContractClassId: new Fr(1),
        initializationHash: new Fr(2),
        immutablesHash: new Fr(3),
        publicKeys: PublicKeys.default(),
        address,
      } as unknown as ContractInstanceWithAddress
    },
    async exists(address) {
      return byAddress(address).deployed
    },
    async register() {
      log.push("register")
    },
    async deploy(keys) {
      byAddress(addressOf(keys.deploySalt)).deployed = true
      return record("deploy")
    },
    async claim(vault, controller, signature) {
      byAddress(vault).controller = controller
      return record("claim", vault, controller, signature)
    },
    async initProfile(vault, salt, profile) {
      byAddress(vault).profile = profile
      return record("initProfile", vault, salt, profile)
    },
    async requestExit(vault, salt, exit) {
      byAddress(vault).exit = {
        current: Fr.ZERO,
        scheduled: exit,
        appliesAt: BigInt(NOW_MS / 1000 + 42 * 86400),
      }
      return record("requestExit", vault, salt, exit)
    },
    async recover(vault, controller, nonce, signature) {
      return record("recover", vault, controller, nonce, signature)
    },
    async withdraw(vault, salt, cosignature) {
      return record("withdraw", vault, salt, cosignature)
    },
    async completeExit(vault, salt, exit, chunks) {
      return record("completeExit", vault, salt, exit, chunks)
    },
    async readSlots(vault) {
      const s = byAddress(vault)
      return {
        controller: { current: s.controller, scheduled: Fr.ZERO, appliesAt: 0n },
        profile: { current: s.profile, scheduled: Fr.ZERO, appliesAt: 0n },
        exit: s.exit,
      }
    },
    async fund(vault, amount) {
      return record("fund", vault, amount)
    },
    async maxNoteAmount() {
      return options.maxNote ?? 100n * CENT
    },
  }
  // Marks Vaults that already exist on chain, by index.
  const ready = (async () => {
    for (const index of options.deployedIndices ?? []) {
      const s = await vaultSecrets(MSK, index)
      const address = addressOf(s.deploySalt)
      vaults.set(address.toString(), {
        deployed: true,
        controller: Fr.ZERO,
        profile: Fr.ZERO,
        exit: { ...ZERO_SLOT },
      })
      preload.add(address.toString())
    }
  })()
  return { chain, log, calls, vaults, ready, addressOf }
}

function fakeService(overrides: Partial<CardService> = {}) {
  const seen: Record<string, unknown[][]> = {}
  const note = (name: string, ...args: unknown[]) => void (seen[name] ??= []).push(args)
  let overview: CardOverview = {
    account: "0xa",
    application: null,
    cards: [],
    vault: null,
    shortfall: { unpaid: "0" },
    holds: [],
    transactions: [],
    declines: [],
  }
  const service: CardService = {
    async apply(application) {
      note("apply", application)
      overview = { ...overview, application: { status: "approved" } }
      return { applicationId: "1", status: "approved" }
    },
    async issueCard() {
      note("issueCard")
      const card = {
        id: "card-1",
        providerCardId: "prov-1",
        status: "active" as const,
        last4: "4242",
        vault: null,
        locked: false,
        providerFrozen: false,
        replaced: false,
      }
      overview = { ...overview, cards: [card] }
      return { cardId: card.id, status: "active" as const, last4: card.last4 }
    },
    async overview() {
      return overview
    },
    async lock(id) {
      note("lock", id)
    },
    async unlock(id) {
      note("unlock", id)
    },
    async replace() {
      throw new Error("not used")
    },
    async secrets() {
      throw new Error("not used")
    },
    async registerVault(request) {
      note("registerVault", request)
    },
    async storeVaultKeys(request) {
      note("storeVaultKeys", request)
      return { verified: true }
    },
    async storeOpening(request) {
      note("storeOpening", request)
    },
    async cosign({ vault, amount, to }) {
      note("cosign", vault, amount, to)
      return {
        amountBaseUnits: String(BigInt(amount) * CENT),
        expiry: String(NOW_MS / 1000 + 600),
        nonce: new Fr(BigInt(seen.cosign!.length)).toString(),
        signature: ["0x1", "0x2", "0x3", "0x4"],
      }
    },
    ...overrides,
  }
  return { service, seen }
}

/** The 4 limbs hold the 64 signature bytes as `[16..32, 0..16, 48..64, 32..48]`. */
const signatureBytes = (limbs: Fr[]) => {
  const part = (i: number) => limbs[i]!.toBuffer().subarray(-16)
  return Buffer.concat([part(1), part(0), part(3), part(2)])
}

const flowsOf = (chain: VaultChain, service: CardService, passed = true) =>
  createCardFlows({
    chain,
    service,
    msk: MSK,
    account: { address: ACCOUNT, proof: { secretKey: MSK, partialAddress: new Fr(0xabcdn) } },
    verifier: {
      verify: async () => ({ pass: passed, age: 30, nationality: "GB", documentCountry: "GB" }),
    },
    now: () => NOW_MS,
  })

describe("chunksOf", () => {
  it("splits a total under a cap", () => {
    expect(chunksOf(250n, 100n)).toEqual([100n, 100n, 50n])
    expect(chunksOf(100n, 100n)).toEqual([100n])
    expect(chunksOf(0n, 100n)).toEqual([])
  })
})

describe("find Vaults on a new device", () => {
  it("scans index 0, 1, ... and stops at the first missing Vault", async () => {
    const fake = fakeChain({ deployedIndices: [0, 1] })
    await fake.ready
    const { service } = fakeService()
    const found = await flowsOf(fake.chain, service).findVaults()
    expect(found.vaults.map((v) => v.index)).toEqual([0, 1])
    expect(found.next).toBe(2)
    expect(fake.log.filter((l) => l === "register")).toHaveLength(2)
  })

  it("finds nothing on a fresh account", async () => {
    const fake = fakeChain()
    const found = await flowsOf(fake.chain, fakeService().service).findVaults()
    expect(found).toEqual({ vaults: [], next: 0 })
  })
})

describe("create the Vault", () => {
  it("deploys, registers, and claims with the recovery key's signature", async () => {
    const fake = fakeChain()
    const created = await flowsOf(fake.chain, fakeService().service).createVault(0)
    expect(fake.log).toEqual(["deploy", "register", "claim"])
    const secrets = await vaultSecrets(MSK, 0)
    const [vault, controller, signature] = fake.calls.claim![0] as [AztecAddress, Fr, Fr[]]
    expect(vault.equals(created.address)).toBe(true)
    expect(controller.equals(await controllerCommitment(ACCOUNT, secrets.controllerSalt))).toBe(
      true,
    )
    // The contract checks the claim signature against the recovery public key.
    const point = await new Schnorr().computePublicKey(secrets.recoveryKey)
    const message = await claimMessage(vault, controller)
    expect(signature).toHaveLength(4)
    const bytes = signatureBytes(signature)
    expect(await new Schnorr().verifySignature(message, point, new SchnorrSignature(bytes))).toBe(
      true,
    )
  })

  it("does each step once when it repeats", async () => {
    const fake = fakeChain()
    const flows = flowsOf(fake.chain, fakeService().service)
    await flows.createVault(0)
    await flows.createVault(0)
    expect(fake.log.filter((l) => l === "deploy")).toHaveLength(1)
    expect(fake.log.filter((l) => l === "claim")).toHaveLength(1)
  })

  it("resumes at the claim when the deploy already happened", async () => {
    const fake = fakeChain({ deployedIndices: [0] })
    await fake.ready
    await flowsOf(fake.chain, fakeService().service).createVault(0)
    expect(fake.log).toEqual(["register", "claim"])
  })
})

describe("attach the card", () => {
  it("sets the profile once, then registers the Vault with both services", async () => {
    const fake = fakeChain()
    const { service, seen } = fakeService()
    const flows = flowsOf(fake.chain, service)
    await flows.createVault(0)
    const result = await flows.attachCard(0, {
      cardId: "card-internal",
      providerCardId: "card-7f3a",
      perTxnCents: 100000n,
      perDayCents: 250000n,
    })
    expect(result.verified).toBe(true)
    const secrets = await vaultSecrets(MSK, 0)
    const expected = await profileCommitment(
      { perTxnCents: 100000n, perDayCents: 250000n, cards: ["card-7f3a"] },
      secrets.profileSalt,
    )
    expect((fake.calls.initProfile![0]![2] as Fr).equals(expected)).toBe(true)
    const keys = seen.storeVaultKeys![0]![0] as {
      profile: { salt: string; cards: string[] }
      keys: Record<string, string>
      controllerSalt: string
    }
    expect(keys.profile.cards).toEqual(["card-7f3a"])
    expect(keys.profile.salt).toBe(secrets.profileSalt.toString())
    expect(keys.controllerSalt).toBe(secrets.controllerSalt.toString())
    // The Card System gets the privacy keys only, never the Vault secret key.
    expect(Object.keys(keys.keys)).toHaveLength(6)
    expect(Object.values(keys.keys)).not.toContain(secrets.secretKey.toString())
    expect(seen.registerVault![0]![0]).toMatchObject({ cardId: "card-internal" })
  })

  it("refuses a Vault whose profile is another one", async () => {
    const fake = fakeChain()
    const flows = flowsOf(fake.chain, fakeService().service)
    await flows.createVault(0)
    await flows.attachCard(0, { cardId: "i-a", providerCardId: "card-a" })
    await expect(
      flows.attachCard(0, { cardId: "i-b", providerCardId: "card-b" }),
    ).rejects.toMatchObject({
      code: "profile_differs",
    })
  })

  it("does not set the profile twice", async () => {
    const fake = fakeChain()
    const flows = flowsOf(fake.chain, fakeService().service)
    await flows.createVault(0)
    await flows.attachCard(0, { cardId: "i-a", providerCardId: "card-a" })
    await flows.attachCard(0, { cardId: "i-a", providerCardId: "card-a" })
    expect(fake.calls.initProfile).toHaveLength(1)
  })
})

const APPLICATION = { firstName: "Ada", lastName: "Lovelace" }

describe("set up a card", () => {
  it("applies, creates the Vault, issues the card and attaches it with the provider's card id", async () => {
    const fake = fakeChain()
    const { service, seen } = fakeService()
    const result = await flowsOf(fake.chain, service).setUpCard(0, APPLICATION)
    expect(result).toMatchObject({ cardId: "card-1", verified: true })
    const request = seen.apply![0]![0] as {
      application: { kycProofHash: string; firstName: string }
      identityProof: { pass: boolean }
    }
    expect(request.identityProof.pass).toBe(true)
    expect(request.application.firstName).toBe(APPLICATION.firstName)
    // The Card API hashes the proof with SHA-256 over its JSON, and the application must bind that hash.
    const expectedHash = createHash("sha256")
      .update(JSON.stringify(request.identityProof))
      .digest("hex")
    expect(request.application.kycProofHash).toBe(expectedHash)
    const keys = seen.storeVaultKeys![0]![0] as { profile: { cards: string[] } }
    expect(keys.profile.cards).toEqual(["prov-1"])
    expect(seen.registerVault![0]![0]).toMatchObject({ cardId: "card-1" })
    expect(fake.log.filter((l) => l !== "register")).toEqual(["deploy", "claim", "initProfile"])
  })

  it("stops when the identity check fails", async () => {
    const fake = fakeChain()
    const { service, seen } = fakeService()
    await expect(
      flowsOf(fake.chain, service, false).setUpCard(0, APPLICATION),
    ).rejects.toMatchObject({
      code: "kyc_refused",
    })
    expect(seen.apply).toBeUndefined()
    expect(fake.log).toEqual([])
  })

  it("stops when the application is pending or rejected", async () => {
    const fake = fakeChain()
    const pending = fakeService({ apply: async () => ({ applicationId: "1", status: "pending" }) })
    await expect(
      flowsOf(fake.chain, pending.service).setUpCard(0, APPLICATION),
    ).rejects.toMatchObject({
      code: "application_pending",
    })
    const rejected = fakeService({
      apply: async () => ({ applicationId: "1", status: "rejected" }),
    })
    await expect(
      flowsOf(fake.chain, rejected.service).setUpCard(0, APPLICATION),
    ).rejects.toMatchObject({
      code: "application_rejected",
    })
    expect(fake.log).toEqual([])
  })

  it("stops, with the Vault ready, while the provider has not issued the card", async () => {
    const fake = fakeChain()
    const { service } = fakeService({
      issueCard: async () => ({ cardId: "c", status: "issue_pending", last4: null }),
    })
    await expect(flowsOf(fake.chain, service).setUpCard(0, APPLICATION)).rejects.toMatchObject({
      code: "card_pending",
    })
    expect(fake.log.filter((l) => l !== "register")).toEqual(["deploy", "claim"])
  })

  it("applies only once when the set-up repeats", async () => {
    const fake = fakeChain()
    const { service, seen } = fakeService()
    const flows = flowsOf(fake.chain, service)
    await flows.setUpCard(0, APPLICATION)
    await flows.setUpCard(0, APPLICATION)
    expect(seen.apply).toHaveLength(1)
  })
})

describe("fund", () => {
  it("sends the cents as token base units to the Vault", async () => {
    const fake = fakeChain()
    const flows = flowsOf(fake.chain, fakeService().service)
    const { address } = await flows.createVault(0)
    await flows.fund(0, 2500n)
    const [vault, amount] = fake.calls.fund![0] as [AztecAddress, bigint]
    expect(vault.equals(address)).toBe(true)
    expect(amount).toBe(2500n * CENT)
  })
})

describe("withdraw", () => {
  it("asks for one co-signature and sends one withdraw for each chunk", async () => {
    const fake = fakeChain({ maxNote: 100n * CENT })
    const { service, seen } = fakeService()
    const flows = flowsOf(fake.chain, service)
    await flows.createVault(0)
    const { txHashes } = await flows.withdraw(0, 250n)
    expect(seen.cosign!.map((c) => c[1])).toEqual(["100", "100", "50"])
    expect(seen.cosign!.every((c) => c[2] === ACCOUNT.toString())).toBe(true)
    expect(fake.calls.withdraw).toHaveLength(3)
    expect(txHashes).toHaveLength(3)
    const [, salt, cosignature] = fake.calls.withdraw![0] as [
      unknown,
      Fr,
      { amount: bigint; signature: Fr[] },
    ]
    expect(salt.equals((await vaultSecrets(MSK, 0)).controllerSalt)).toBe(true)
    expect(cosignature.amount).toBe(100n * CENT)
    expect(cosignature.signature).toHaveLength(4)
  })

  it("sends nothing when the co-signature is for another amount", async () => {
    const fake = fakeChain()
    const { service } = fakeService({
      cosign: async () => ({
        amountBaseUnits: "1",
        expiry: String(NOW_MS / 1000 + 600),
        nonce: "0x1",
        signature: ["0x1", "0x2", "0x3", "0x4"],
      }),
    })
    const flows = flowsOf(fake.chain, service)
    await flows.createVault(0)
    await expect(flows.withdraw(0, 5n)).rejects.toMatchObject({ code: "cosignature_invalid" })
    expect(fake.calls.withdraw).toBeUndefined()
  })

  it("reports the chunks done when a later chunk fails", async () => {
    const fake = fakeChain({ maxNote: 100n * CENT })
    let n = 0
    const { service } = fakeService({
      cosign: async ({ amount }) => {
        if (++n === 2) throw new Error("the Co-signer is down")
        return {
          amountBaseUnits: String(BigInt(amount) * CENT),
          expiry: String(NOW_MS / 1000 + 600),
          nonce: "0x1",
          signature: ["0x1", "0x2", "0x3", "0x4"],
        }
      },
    })
    const flows = flowsOf(fake.chain, service)
    await flows.createVault(0)
    const error = await flows.withdraw(0, 250n).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PartialWithdrawal)
    expect((error as PartialWithdrawal).withdrawnCents).toBe(100n)
  })

  it("passes a failure of the first chunk on as it is", async () => {
    const fake = fakeChain()
    const { service } = fakeService({ cosign: async () => Promise.reject(new Error("refused")) })
    const flows = flowsOf(fake.chain, service)
    await flows.createVault(0)
    await expect(flows.withdraw(0, 5n)).rejects.toThrow("refused")
  })
})

describe("checkedCosignature", () => {
  const good = {
    amountBaseUnits: String(5n * CENT),
    expiry: "1000",
    nonce: "0x9",
    signature: ["0x1", "0x2", "0x3", "0x4"],
  }
  it("accepts a matching co-signature", () => {
    expect(checkedCosignature(good, 5n, 100n)).toMatchObject({ amount: 5n * CENT, expiry: 1000n })
  })
  it("refuses a short life, a wrong amount and a wrong limb count", () => {
    expect(() => checkedCosignature(good, 5n, 990n)).toThrow(CardFlowError)
    expect(() => checkedCosignature(good, 6n, 100n)).toThrow(CardFlowError)
    expect(() => checkedCosignature({ ...good, signature: ["0x1"] }, 5n, 100n)).toThrow(
      CardFlowError,
    )
  })
})

describe("independent exit", () => {
  it("requests the exit, tells the Vault Manager the opening, and gives the payable date", async () => {
    const fake = fakeChain()
    const { service, seen } = fakeService()
    const flows = flowsOf(fake.chain, service)
    await flows.createVault(0)
    const { payableAt } = await flows.requestExit(0, 700n)
    expect(payableAt).toBe(NOW_MS / 1000 + 42 * 86400)
    const secrets = await vaultSecrets(MSK, 0)
    const commitment = await exitCommitment(700n * CENT, await exitNonce(secrets), secrets.exitSalt)
    expect((fake.calls.requestExit![0]![2] as Fr).equals(commitment)).toBe(true)
    expect(seen.storeOpening![0]![0]).toMatchObject({
      exit: { amountCents: "700", salt: secrets.exitSalt.toString() },
    })
    expect(await flows.exitState(0, 700n)).toEqual({ status: "scheduled", payableAt })
    expect(await flows.exitState(0, 701n)).toEqual({ status: "none" })
  })

  it("refuses to complete before the delay ends, and with no request", async () => {
    const fake = fakeChain()
    const flows = flowsOf(fake.chain, fakeService().service)
    await flows.createVault(0)
    await expect(flows.completeExit(0, 5n)).rejects.toMatchObject({ code: "exit_not_scheduled" })
    await flows.requestExit(0, 5n)
    await expect(flows.completeExit(0, 5n)).rejects.toMatchObject({ code: "exit_not_ready" })
    expect(fake.calls.completeExit).toBeUndefined()
  })

  it("pays the exit in calls of at most 4 chunks once the delay has ended", async () => {
    const fake = fakeChain({ maxNote: 10n * CENT })
    const flows = flowsOf(fake.chain, fakeService().service)
    const { address } = await flows.createVault(0)
    await flows.requestExit(0, 95n)
    // The delay ends: the scheduled value becomes the current one.
    const state = fake.vaults.get(address.toString())!
    state.exit = {
      ...state.exit,
      current: state.exit.scheduled,
      appliesAt: BigInt(NOW_MS / 1000 - 1),
    }
    const { txHashes } = await flows.completeExit(0, 95n)
    expect(txHashes).toHaveLength(3)
    const chunkCalls = fake.calls.completeExit!.map((c) => (c[3] as bigint[]).length)
    expect(chunkCalls).toEqual([4, 4, 2])
    const total = fake.calls
      .completeExit!.flatMap((c) => c[3] as bigint[])
      .reduce((a, b) => a + b, 0n)
    expect(total).toBe(95n * CENT)
    // The call opens the exit with the whole amount, as the Vault checks.
    expect((fake.calls.completeExit![0]![2] as { amount: bigint }).amount).toBe(95n * CENT)
  })

  it("pays only what an earlier call left", async () => {
    const fake = fakeChain({ maxNote: 10n * CENT })
    const flows = flowsOf(fake.chain, fakeService().service)
    const { address } = await flows.createVault(0)
    await flows.requestExit(0, 95n)
    const state = fake.vaults.get(address.toString())!
    state.exit = { ...state.exit, current: state.exit.scheduled, appliesAt: 1n }
    await flows.completeExit(0, 95n, 60n)
    const total = fake.calls
      .completeExit!.flatMap((c) => c[3] as bigint[])
      .reduce((a, b) => a + b, 0n)
    expect(total).toBe(35n * CENT)
  })
})

describe("recovery", () => {
  it("signs the new controller with the recovery key and sends recover", async () => {
    const fake = fakeChain()
    const flows = flowsOf(fake.chain, fakeService().service)
    const { address } = await flows.createVault(0)
    const { txHash } = await flows.recoverVault(0)
    expect(txHash).toContain("recover")
    const [vault, controller, nonce, signature] = fake.calls.recover![0] as [
      AztecAddress,
      Fr,
      Fr,
      Fr[],
    ]
    expect(vault.equals(address)).toBe(true)
    const secrets = await vaultSecrets(MSK, 0)
    expect(controller.equals(await controllerCommitment(ACCOUNT, secrets.controllerSalt))).toBe(
      true,
    )
    // The signature in 4 limbs verifies against the recovery public key.
    const bytes = signatureBytes(signature)
    expect(bytes.length).toBe(64)
    const point = await new Schnorr().computePublicKey(secrets.recoveryKey)
    const message = await recoverMessage(vault, controller, nonce)
    const ok = await new Schnorr().verifySignature(message, point, new SchnorrSignature(bytes))
    expect(ok).toBe(true)
  })

  it("registers the Vault again for the new account", async () => {
    const fake = fakeChain()
    const { service, seen } = fakeService()
    const flows = flowsOf(fake.chain, service)
    await flows.createVault(0)
    await flows.attachCard(0, { cardId: "i-a", providerCardId: "card-a" })
    await flows.registerAgain(0, "i-a", {
      perTxnCents: 100000n,
      perDayCents: 250000n,
      cards: ["card-a"],
    })
    expect(seen.storeVaultKeys).toHaveLength(2)
  })
})
