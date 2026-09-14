/**
 * `readAlphaKeyStatus` against a real PXE: the TS key id matches the contract's `compute_key_id`,
 * and a cold second PXE — the fresh-browser shape — reads the account's setup and enabled key
 * before the account is in its wallet map, then adopts it and transacts. An account that has not
 * set up leaves nothing of itself in the cold PXE.
 *
 * Run:
 *   pnpm test test/alpha_account/keyStatus.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import type { AztecNode } from "@aztec/aztec.js/node"
import { ContractService, NodeContractServiceStorage, Network } from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { TIMEOUT } from "../utils/index.js"
import { setupAdditionalPXE, setupTest } from "../utils/helper.js"
import { getSandboxGasSettings } from "./helpers.js"

let node: AztecNode
let walletA: ObsidionWalletTest
let sponsoredA: SponsoredFeePaymentMethod

/** Account registration goes through the `ContractService` singleton, so it must own the PXE under test. */
function pointContractServiceAt(wallet: ObsidionWalletTest) {
  ContractService.resetInstance()
  ContractService.getInstance(
    new NodeContractServiceStorage(Network.SANDBOX),
    node,
    wallet.pxe,
    Network.SANDBOX,
    { source: "local-ledger", oxideEnvProfile: null },
  )
}

const randomSigningKey = () => new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

async function pubkeyHex(provider: EcdsaK256AlphaAuthProvider): Promise<string> {
  const [x, y] = await provider.getPubkeys()
  return Buffer.concat([x, y]).toString("hex")
}

/** A cheap sponsored protocol call: the account's first one runs `entrypoint_setup`. */
async function sendThrough(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
  paymentMethod: SponsoredFeePaymentMethod,
) {
  const feeJuice = FeeJuiceContract.at((await node.getProtocolContractAddresses()).feeJuice, wallet)
  await feeJuice.methods.check_balance(0n).send({
    from,
    fee: { paymentMethod, gasSettings: await getSandboxGasSettings(node) },
  })
}

async function isRegisteredIn(wallet: ObsidionWalletTest, address: AztecAddress): Promise<boolean> {
  const registered = await wallet.pxe.getRegisteredAccounts()
  return registered.some((account) => account.address.equals(address))
}

beforeAll(async () => {
  const setup = await setupTest()
  node = setup.node
  walletA = setup.wallet
  sponsoredA = setup.sponsoredFeePaymentMethod
}, TIMEOUT)

afterAll(() => {
  pointContractServiceAt(walletA)
})

describe("readAlphaKeyStatus", () => {
  it(
    "a cold second PXE reads the setup, names exactly the real key once set up, and then transacts as the account",
    async () => {
      const auth = new EcdsaK256AlphaAuthProvider(randomSigningKey())
      const realKey = await pubkeyHex(auth)
      const otherKey = await pubkeyHex(new EcdsaK256AlphaAuthProvider(randomSigningKey()))
      const secretKey = Fr.random()

      const account = await walletA.createObsidionAccount(secretKey, auth)
      const address = account.getAddress()

      const b = await setupAdditionalPXE(node, `pxe-keystatus-${Date.now()}`)
      pointContractServiceAt(b.wallet)
      expect(await b.wallet.readAlphaKeyStatus(secretKey, [realKey, otherKey])).toEqual({
        initialized: false,
        enabled: [],
      })
      expect(await isRegisteredIn(b.wallet, address)).toBe(false)

      pointContractServiceAt(walletA)
      await sendThrough(walletA, address, sponsoredA)

      pointContractServiceAt(b.wallet)
      expect(await b.wallet.readAlphaKeyStatus(secretKey, [realKey, otherKey])).toEqual({
        initialized: true,
        enabled: [realKey],
      })
      expect(await isRegisteredIn(b.wallet, address)).toBe(true)

      const adopted = await b.wallet.createObsidionAccount(secretKey, auth)
      expect(adopted.getAddress().equals(address)).toBe(true)
      await sendThrough(b.wallet, adopted.getAddress(), b.sponsoredFeePaymentMethod)
    },
    TIMEOUT,
  )
})
