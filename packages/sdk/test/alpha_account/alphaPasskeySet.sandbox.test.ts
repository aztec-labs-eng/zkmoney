/**
 * The passkey set and the address it feeds, against a real PXE: the address depends on the master
 * key and the whole set, a stored address the derivation does not reproduce is refused, the wallet
 * keeps one account object per address with the newest request's provider as its signer, and an
 * account is registered once.
 *
 * Run:
 *   pnpm test:sandbox test/alpha_account/alphaPasskeySet.sandbox.test.ts
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import { FeeJuiceContract } from "@aztec-labs/aztec.js/protocol"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { ContractService, DEFAULT_CONTRACTS } from "../../src/index.js"
import { ObsidionAccountContractManager } from "../../src/obsidion/alpha/account/ObsidionAccountContractManager.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import type { AlphaAuthProvider } from "../../src/obsidion/alpha/auth/AlphaAuthProvider.js"
import {
  pubkeyHexOf,
  type AlphaPasskeySet,
} from "../../src/obsidion/alpha/account/alphaPasskeySet.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"

const randomSigningKey = () => new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

/** A K256 provider whose set resolves only after `release`, holding its request before the cache lookup. */
class StalledProvider extends EcdsaK256AlphaAuthProvider {
  release!: () => void
  private readonly gate = new Promise<void>((resolve) => (this.release = resolve))

  override async getPasskeySet(): Promise<AlphaPasskeySet> {
    await this.gate
    return super.getPasskeySet()
  }
}

/** Two K256 keys committed together: a fresh provider for either key over the set `[A, B]`. */
async function twoKeys() {
  const keyA = randomSigningKey()
  const keyB = randomSigningKey()
  const hexA = await pubkeyHexOf(new EcdsaK256AlphaAuthProvider(keyA))
  const hexB = await pubkeyHexOf(new EcdsaK256AlphaAuthProvider(keyB))
  const set = [hexA, hexB]
  return {
    hexA,
    hexB,
    keyA,
    keyB,
    providerA: () => new EcdsaK256AlphaAuthProvider(keyA, set),
    providerB: () => new EcdsaK256AlphaAuthProvider(keyB, set),
    stalledB: () => new StalledProvider(keyB, set),
  }
}

let wallet: ObsidionWalletTest
let sponsored: SponsoredFeePaymentMethod

beforeAll(async () => {
  const setup = await setupTest()
  wallet = setup.wallet
  sponsored = setup.sponsoredFeePaymentMethod
}, TIMEOUT)

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(() => {
  vi.restoreAllMocks()
})

/** A cheap sponsored protocol call signed by the account's current provider. */
async function sendFrom(account: ObsidionAccount) {
  const from = account.getAddress()
  await FeeJuiceContract.withWallet(wallet)
    .methods.check_balance(0n)
    .send({ from, fee: { paymentMethod: sponsored } })
}

async function isRegistered(account: ObsidionAccount) {
  const registered = await wallet.pxe.getRegisteredAccounts()
  return registered.some((a: CompleteAddress) => a.address.equals(account.getAddress()))
}

/** The complete address the test wallet builds for these inputs, without registering anything. */
async function completeAddressOf(secret: Fr, provider: AlphaAuthProvider) {
  const contractName = DEFAULT_CONTRACTS.obsidionAccountAlphaTest
  const manager = await ObsidionAccountContractManager.create(
    secret,
    await provider.getPasskeySet(),
    {
      artifact: await wallet.contractService.getArtifactForContract(contractName),
      contractName,
      pxe: wallet.pxe,
      contractService: wallet.contractService,
    },
  )
  return manager.getCompleteAddress()
}

describe("the address binds the master key and the passkey set", () => {
  it(
    "derives the created account's address; another key or another secret gives another address",
    async () => {
      const secret = Fr.random()
      const provider = new EcdsaK256AlphaAuthProvider(randomSigningKey())
      const pubkeyHex = await pubkeyHexOf(provider)
      const otherKey = await pubkeyHexOf(new EcdsaK256AlphaAuthProvider(randomSigningKey()))

      const account = await wallet.createObsidionAccount(secret, provider)
      const derived = await wallet.deriveAccountAddress(secret, [pubkeyHex])
      expect(derived.equals(account.getAddress())).toBe(true)
      expect((await account.getPasskeySet()).keys).toEqual([pubkeyHex])

      const sameSecretOtherKey = await wallet.deriveAccountAddress(secret, [otherKey])
      const otherSecretSameKey = await wallet.deriveAccountAddress(Fr.random(), [pubkeyHex])
      expect(sameSecretOtherKey.equals(derived)).toBe(false)
      expect(otherSecretSameKey.equals(derived)).toBe(false)
    },
    TIMEOUT,
  )

  it(
    "a two-key set is another address than either one-key set, and both members derive it",
    async () => {
      const secret = Fr.random()
      const { hexA, hexB, providerA, providerB } = await twoKeys()

      const both = await wallet.deriveAccountAddress(secret, [hexA, hexB])
      expect(both.equals(await wallet.deriveAccountAddress(secret, [hexB, hexA]))).toBe(true)
      expect(both.equals(await wallet.deriveAccountAddress(secret, [hexA]))).toBe(false)
      expect(both.equals(await wallet.deriveAccountAddress(secret, [hexB]))).toBe(false)

      const viaA = await completeAddressOf(secret, providerA())
      const viaB = await completeAddressOf(secret, providerB())
      expect(viaA.equals(viaB)).toBe(true)
      expect(viaA.address.equals(both)).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "restores from a matching stored address, and refuses one the inputs do not reproduce",
    async () => {
      const secret = Fr.random()
      const signingKey = randomSigningKey()
      const provider = new EcdsaK256AlphaAuthProvider(signingKey)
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

      // The same key over a wider set is another account.
      const own = await pubkeyHexOf(provider)
      const other = await pubkeyHexOf(otherProvider)
      const widened = new EcdsaK256AlphaAuthProvider(signingKey, [own, other])
      await expect(
        wallet.getObsidionAccountWallet(secret, widened, { completeAddress: stored }),
      ).rejects.toThrow(/re-onboarding/)

      // The whole preimage must match, not only the address: stale public keys behind the right
      // address would feed encryption and spend metadata. `CompleteAddress.create` refuses such a
      // preimage, so the tampered one is built around it.
      const another = await wallet.createObsidionAccount(Fr.random(), provider)
      const tampered: CompleteAddress = Object.assign(Object.create(CompleteAddress.prototype), {
        address: stored.address,
        publicKeys: another.getCompleteAddress().publicKeys,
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
      vi.spyOn(ContractService.prototype, "registerUserAccount").mockImplementationOnce(
        async function (this: ContractService, ...args) {
          await gate
          return original.apply(this, args)
        },
      )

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
    },
    TIMEOUT,
  )
})

describe("one account per address; the newest request's provider signs", () => {
  it(
    "a request with the other member returns the same account with that provider installed, and it sends",
    async () => {
      const secret = Fr.random()
      const { providerA, providerB } = await twoKeys()
      const a = providerA()
      const b = providerB()

      const account = await wallet.createObsidionAccount(secret, a)
      expect(account.getAuthProvider()).toBe(a)
      await sendFrom(account)

      const viaB = await wallet.getObsidionAccountWallet(secret, b, {})
      expect(viaB).toBe(account)
      expect(account.getAuthProvider()).toBe(b)
      expect(await wallet.getAccountFromAddress(account.getAddress())).toBe(account)
      await sendFrom(account)
    },
    TIMEOUT,
  )

  it(
    "a second provider object for the same key replaces the first; the next send signs through it",
    async () => {
      const secret = Fr.random()
      const { providerA } = await twoKeys()
      const first = providerA()
      const second = providerA()
      const signedByFirst = vi.spyOn(first, "createAuthWit")
      const signedBySecond = vi.spyOn(second, "createAuthWit")

      const account = await wallet.createObsidionAccount(secret, first)
      const again = await wallet.createObsidionAccount(secret, second)
      expect(again).toBe(account)
      expect(account.getAuthProvider()).toBe(second)

      await sendFrom(account)
      expect(signedBySecond).toHaveBeenCalled()
      expect(signedByFirst).not.toHaveBeenCalled()
    },
    TIMEOUT,
  )

  it(
    "concurrent requests A then B leave B as the signer whichever completes first",
    async () => {
      // B completes first: A resumes behind a newer signer and is refused.
      {
        const secret = Fr.random()
        const { providerB, keyA, hexA, hexB } = await twoKeys()
        const a = new StalledProvider(keyA, [hexA, hexB])
        const b = providerB()
        const requestA = wallet.createObsidionAccount(secret, a)
        const requestB = wallet.createObsidionAccount(secret, b)
        const account = await requestB
        a.release()
        await expect(requestA).rejects.toThrow(/stale request/)
        expect(account.getAuthProvider()).toBe(b)
        expect(await wallet.getAccountFromAddress(account.getAddress())).toBe(account)
      }

      // A completes first and its registration is held open until B has joined the pending build:
      // B shares the account, the registration runs once, and B installs itself.
      {
        const secret = Fr.random()
        const { keyA, keyB, hexA, hexB } = await twoKeys()
        const a = new StalledProvider(keyA, [hexA, hexB])
        const b = new StalledProvider(keyB, [hexA, hexB])
        let releaseRegistration!: () => void
        const gate = new Promise<void>((resolve) => (releaseRegistration = resolve))
        let registrationStarted!: () => void
        const started = new Promise<void>((resolve) => (registrationStarted = resolve))
        const original = ContractService.prototype.registerUserAccount
        const registrations = vi
          .spyOn(ContractService.prototype, "registerUserAccount")
          .mockImplementationOnce(async function (this: ContractService, ...args) {
            registrationStarted()
            await gate
            return original.apply(this, args)
          })

        const requestA = wallet.createObsidionAccount(secret, a)
        const requestB = wallet.createObsidionAccount(secret, b)
        a.release()
        await started
        // B looks the pending build up right after its manager resolves, before the registration
        // released below can finish.
        let managerBuilt!: () => void
        const joined = new Promise<void>((resolve) => (managerBuilt = resolve))
        const create = ObsidionAccountContractManager.create.bind(ObsidionAccountContractManager)
        vi.spyOn(ObsidionAccountContractManager, "create").mockImplementationOnce(
          async (...args) => {
            const manager = await create(...args)
            managerBuilt()
            return manager
          },
        )
        b.release()
        await joined
        releaseRegistration()
        const [viaA, viaB] = await Promise.all([requestA, requestB])
        expect(viaB).toBe(viaA)
        expect(viaA.getAuthProvider()).toBe(b)
        expect(registrations).toHaveBeenCalledTimes(1)
        expect(await isRegistered(viaA)).toBe(true)
      }
    },
    TIMEOUT,
  )

  it(
    "a later request that is refused leaves the earlier signer in place",
    async () => {
      const secret = Fr.random()
      const { providerA, keyA, hexA, hexB } = await twoKeys()
      const a = providerA()
      const account = await wallet.createObsidionAccount(secret, a)
      const stored = account.getCompleteAddress()

      // The same key over the one-key set is another address.
      const narrowed = new EcdsaK256AlphaAuthProvider(keyA)
      await expect(
        wallet.getObsidionAccountWallet(secret, narrowed, { completeAddress: stored }),
      ).rejects.toThrow(/re-onboarding/)
      expect(account.getAuthProvider()).toBe(a)

      // A provider whose own key is outside its set never reaches the account.
      const outsider = new EcdsaK256AlphaAuthProvider(randomSigningKey(), [hexA, hexB])
      await expect(wallet.createObsidionAccount(secret, outsider)).rejects.toThrow(
        /not in its passkey set/,
      )
      expect(account.getAuthProvider()).toBe(a)

      // The signer still works and a later valid request still advances.
      await sendFrom(account)
    },
    TIMEOUT,
  )

  it(
    "a stalled request for B loses to a later completed request for the cached A, through both entry points",
    async () => {
      const secret = Fr.random()
      const { providerA, stalledB, providerB } = await twoKeys()
      const a = providerA()
      const account = await wallet.createObsidionAccount(secret, a)

      const stalledCreate = stalledB()
      const viaCreate = wallet.createObsidionAccount(secret, stalledCreate)
      expect(await wallet.getObsidionAccountWallet(secret, a, {})).toBe(account)
      stalledCreate.release()
      await expect(viaCreate).rejects.toThrow(/stale request/)
      expect(account.getAuthProvider()).toBe(a)

      const stalledGet = stalledB()
      const viaGet = wallet.getObsidionAccountWallet(secret, stalledGet, {})
      expect(await wallet.createObsidionAccount(secret, a)).toBe(account)
      stalledGet.release()
      await expect(viaGet).rejects.toThrow(/stale request/)
      expect(account.getAuthProvider()).toBe(a)

      // A fresh request for B is newer than everything applied and installs B.
      const b = providerB()
      expect(await wallet.getObsidionAccountWallet(secret, b, {})).toBe(account)
      expect(account.getAuthProvider()).toBe(b)
    },
    TIMEOUT,
  )
})

describe("registration", () => {
  it(
    "a newer request whose registration fails never reaches the signer; the older request installs",
    async () => {
      const secret = Fr.random()
      const { providerB, keyA, hexA, hexB } = await twoKeys()
      const older = new StalledProvider(keyA, [hexA, hexB])
      const newer = providerB()
      const registrations = vi
        .spyOn(ContractService.prototype, "registerUserAccount")
        .mockRejectedValueOnce(new Error("pxe unavailable"))

      const requestOlder = wallet.createObsidionAccount(secret, older)
      await expect(wallet.createObsidionAccount(secret, newer)).rejects.toThrow(/pxe unavailable/)
      older.release()
      const account = await requestOlder
      expect(account.getAuthProvider()).toBe(older)
      expect(await isRegistered(account)).toBe(true)
      expect(registrations).toHaveBeenCalledTimes(2)
      await sendFrom(account)
    },
    TIMEOUT,
  )

  it(
    "a registering request refused as stale has still registered the account",
    async () => {
      const secret = Fr.random()
      const { providerA, stalledB } = await twoKeys()
      const stalled = stalledB()
      const a = providerA()

      const requestStalled = wallet.createObsidionAccount(secret, stalled)
      const plain = await wallet.getObsidionAccountWallet(secret, a, { register: false })
      expect(await isRegistered(plain)).toBe(false)
      stalled.release()
      await expect(requestStalled).rejects.toThrow(/stale request/)
      expect(plain.getAuthProvider()).toBe(a)
      expect(await isRegistered(plain)).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "a non-registering request builds the account unregistered; the next registering request registers it once",
    async () => {
      const registrations = vi.spyOn(ContractService.prototype, "registerUserAccount")
      const { providerA } = await twoKeys()

      // register: false, then createObsidionAccount.
      const secret1 = Fr.random()
      const a1 = providerA()
      const built1 = await wallet.getObsidionAccountWallet(secret1, a1, { register: false })
      expect(await isRegistered(built1)).toBe(false)
      expect(registrations).not.toHaveBeenCalled()
      expect(await wallet.createObsidionAccount(secret1, a1)).toBe(built1)
      expect(await isRegistered(built1)).toBe(true)
      expect(registrations).toHaveBeenCalledTimes(1)
      expect(await wallet.createObsidionAccount(secret1, a1)).toBe(built1)
      expect(registrations).toHaveBeenCalledTimes(1)

      // register: false, then register: true.
      const secret2 = Fr.random()
      const a2 = providerA()
      const built2 = await wallet.getObsidionAccountWallet(secret2, a2, { register: false })
      expect(await isRegistered(built2)).toBe(false)
      expect(await wallet.getObsidionAccountWallet(secret2, a2, { register: true })).toBe(built2)
      expect(await isRegistered(built2)).toBe(true)
      expect(registrations).toHaveBeenCalledTimes(2)

      // Mixed concurrent requests share one build and one registration.
      const secret3 = Fr.random()
      const a3 = providerA()
      const [plain, created, registering] = await Promise.all([
        wallet.getObsidionAccountWallet(secret3, a3, { register: false }),
        wallet.createObsidionAccount(secret3, a3),
        wallet.getObsidionAccountWallet(secret3, a3, { register: true }),
      ])
      expect(created).toBe(plain)
      expect(registering).toBe(plain)
      expect(await isRegistered(plain)).toBe(true)
      expect(registrations).toHaveBeenCalledTimes(3)
    },
    TIMEOUT,
  )

  it(
    "a registration that fails once succeeds on the next registering request",
    async () => {
      const secret = Fr.random()
      const { providerA } = await twoKeys()
      const a = providerA()
      const registrations = vi
        .spyOn(ContractService.prototype, "registerUserAccount")
        .mockRejectedValueOnce(new Error("pxe unavailable"))

      await expect(wallet.createObsidionAccount(secret, a)).rejects.toThrow(/pxe unavailable/)
      const account = await wallet.createObsidionAccount(secret, a)
      expect(await isRegistered(account)).toBe(true)
      expect(registrations).toHaveBeenCalledTimes(2)
      await sendFrom(account)
    },
    TIMEOUT,
  )
})
