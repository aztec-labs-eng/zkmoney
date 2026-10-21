/**
 * The key commitment and the address it feeds: the TS commitment matches the contract's pinned
 * vector, the address depends on both the master key and the signing key, a stored address the
 * derivation does not reproduce is refused, and the wallet's account cache is keyed by the derived
 * address.
 *
 * Run:
 *   pnpm test:sandbox test/alpha_account/alphaKeyCommitment.sandbox.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { ContractService, DEFAULT_CONTRACTS } from "../../src/index.js"
import { ObsidionAccountContractManager } from "../../src/obsidion/alpha/account/ObsidionAccountContractManager.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  alphaKeyCommitment,
  normalizePubkeyHex,
  pubkeyHexOf,
} from "../../src/obsidion/alpha/account/alphaKeyCommitment.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"

/** `singleton_set_matches_oxide` in `contracts/alpha/lib/src/keys.nr`: x[i] = i + 1, y[i] = 0xff - i. */
const VECTOR_KEY_HEX =
  Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString("hex") +
  Buffer.from(Array.from({ length: 32 }, (_, i) => 0xff - i)).toString("hex")
const VECTOR_COMMITMENT = "0x2b26bbaa93a12de1cf583828e2668c7f889da325cf98385e66390859a1c14d6b"

const randomSigningKey = () => new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

describe("alphaKeyCommitment", () => {
  it("matches the contract's pinned vector, with or without a 0x prefix", async () => {
    expect((await alphaKeyCommitment(VECTOR_KEY_HEX)).toString()).toBe(VECTOR_COMMITMENT)
    expect((await alphaKeyCommitment(`0x${VECTOR_KEY_HEX}`)).toString()).toBe(VECTOR_COMMITMENT)
  })

  it("refuses a key that is not 64 bytes of hex", () => {
    expect(() => normalizePubkeyHex("abcd")).toThrow(/64-byte/)
    expect(() => normalizePubkeyHex(`${VECTOR_KEY_HEX}00`)).toThrow(/64-byte/)
    // 128 characters that decode short: the last limb must not shrink to match a shorter key.
    expect(() => normalizePubkeyHex(`${"00".repeat(63)}gg`)).toThrow(/64-byte/)
  })

  it("reads a provider's key as x‖y hex", async () => {
    const provider = new EcdsaK256AlphaAuthProvider(randomSigningKey())
    const [x, y] = await provider.getPubkeys()
    expect(await pubkeyHexOf(provider)).toBe(Buffer.concat([x, y]).toString("hex"))
  })
})

let node: AztecNode
let wallet: ObsidionWalletTest

beforeAll(async () => {
  const setup = await setupTest()
  node = setup.node
  wallet = setup.wallet
}, TIMEOUT)

afterAll(() => {
  vi.restoreAllMocks()
})

describe("the address binds the master key and the signing key", () => {
  it(
    "derives the created account's address; another key or another secret gives another address",
    async () => {
      const secret = Fr.random()
      const provider = new EcdsaK256AlphaAuthProvider(randomSigningKey())
      const pubkeyHex = await pubkeyHexOf(provider)
      const otherKey = await pubkeyHexOf(new EcdsaK256AlphaAuthProvider(randomSigningKey()))

      const account = await wallet.createObsidionAccount(secret, provider)
      const derived = await wallet.deriveAccountAddress(secret, pubkeyHex)
      expect(derived.equals(account.getAddress())).toBe(true)

      const sameSecretOtherKey = await wallet.deriveAccountAddress(secret, otherKey)
      const otherSecretSameKey = await wallet.deriveAccountAddress(Fr.random(), pubkeyHex)
      expect(sameSecretOtherKey.equals(derived)).toBe(false)
      expect(otherSecretSameKey.equals(derived)).toBe(false)
    },
    TIMEOUT,
  )

  it(
    "restores from a matching stored address, and refuses one the inputs do not reproduce",
    async () => {
      const secret = Fr.random()
      const provider = new EcdsaK256AlphaAuthProvider(randomSigningKey())
      const account = await wallet.createObsidionAccount(secret, provider)
      const stored = account.getCompleteAddress()

      const restored = await wallet.getObsidionAccountWallet(secret, provider, {
        completeAddress: stored,
      })
      expect(restored.getAddress().equals(stored.address)).toBe(true)

      const otherProvider = new EcdsaK256AlphaAuthProvider(randomSigningKey())
      await expect(
        wallet.getObsidionAccountWallet(secret, otherProvider, { completeAddress: stored }),
      ).rejects.toThrow(/re-onboarding/)
      await expect(
        wallet.getObsidionAccountWallet(Fr.random(), provider, { completeAddress: stored }),
      ).rejects.toThrow(/re-onboarding/)

      // The whole preimage must match, not only the address: stale public keys behind the right
      // address would feed encryption and spend metadata. `CompleteAddress.create` refuses such a
      // preimage, so the tampered one is built around it.
      const other = await wallet.createObsidionAccount(Fr.random(), provider)
      const tampered: CompleteAddress = Object.assign(Object.create(CompleteAddress.prototype), {
        address: stored.address,
        publicKeys: other.getCompleteAddress().publicKeys,
        partialAddress: stored.partialAddress,
      })
      await expect(
        wallet.getObsidionAccountWallet(secret, provider, { completeAddress: tampered }),
      ).rejects.toThrow(/re-onboarding/)
    },
    TIMEOUT,
  )

  it(
    "keys the account cache by derived address: two accounts on one wallet, and a pending build is shared only by its own inputs",
    async () => {
      const secretA = Fr.random()
      const providerA = new EcdsaK256AlphaAuthProvider(randomSigningKey())
      const secretB = Fr.random()
      const providerB = new EcdsaK256AlphaAuthProvider(randomSigningKey())

      // Hold A's registration open so its build stays pending.
      let releaseA!: () => void
      const gate = new Promise<void>((resolve) => (releaseA = resolve))
      const original = ContractService.prototype.registerUserAccount
      const spy = vi
        .spyOn(ContractService.prototype, "registerUserAccount")
        .mockImplementationOnce(async function (this: ContractService, ...args) {
          await gate
          return original.apply(this, args)
        })

      const buildA = wallet.getObsidionAccountWallet(secretA, providerA, { register: true })
      const storedA = await completeAddressOf(secretA, providerA)
      const sameInputs = wallet.getObsidionAccountWallet(secretA, providerA, { register: true })
      await expect(
        wallet.getObsidionAccountWallet(secretB, providerB, { completeAddress: storedA }),
      ).rejects.toThrow(/re-onboarding/)
      const accountB = await wallet.getObsidionAccountWallet(secretB, providerB, { register: true })

      releaseA()
      const accountA = await buildA
      expect(await sameInputs).toBe(accountA)
      expect(accountA.getAddress().equals(accountB.getAddress())).toBe(false)
      expect(accountA.getAddress().equals(storedA.address)).toBe(true)

      const again = await wallet.getObsidionAccountWallet(secretA, providerA, { register: true })
      expect(again).toBe(accountA)
      spy.mockRestore()
    },
    TIMEOUT,
  )
})

/** The complete address the test wallet builds for these inputs, without registering anything. */
async function completeAddressOf(secret: Fr, provider: EcdsaK256AlphaAuthProvider) {
  const contractName = DEFAULT_CONTRACTS.obsidionAccountAlphaTest
  const manager = await ObsidionAccountContractManager.create(secret, await pubkeyHexOf(provider), {
    artifact: await ContractService.getInstance().getArtifactForContract(contractName),
    contractName,
    pxe: wallet.pxe,
  })
  return manager.getCompleteAddress()
}
