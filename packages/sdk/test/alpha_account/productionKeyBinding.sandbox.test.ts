/**
 * The production `ObsidionAccountAlpha` (WebAuthn P-256) against a real PXE with a software
 * authenticator. The key committed into the address signs; a different key with an otherwise valid
 * signature is refused by the commitment check on every validating entrypoint. The other
 * alpha-account suites run the K256 test class and cannot prove any of this.
 *
 * A send that lands is also the stub-parity check: `sendTx` simulates against the stub class,
 * declares that estimate as the limits (no send here supplies its own), then proves against this
 * class, and `assertProvenGasWithinLimits` fails the send when the stub under-estimates.
 *
 * Run:
 *   pnpm test:sandbox test/alpha_account/productionKeyBinding.sandbox.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { Contract } from "@aztec/aztec.js/contracts"
import type { AztecNode } from "@aztec/aztec.js/node"
import { createPXE, getPXEConfig } from "@aztec/pxe/server"
import type { ContractName } from "@obsidion/contracts"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  NodeContractServiceStorage,
  Network,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
} from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/sponsoredCall.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { SoftwareWebauthnKey } from "../utils/softwareWebauthn.js"

/** The test wallet, re-pointed at the production WebAuthn account class. */
class ProductionAccountWallet extends ObsidionWalletTest {
  protected override getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }
}

let node: AztecNode
let k256Wallet: ObsidionWalletTest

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

async function productionWallet(label: string) {
  // `ObsidionWalletTest.create` constructs its own class, so build the PXE here and wrap it.
  const pxeConfig = Object.assign(getPXEConfig(), {
    proverEnabled: false,
    autoSync: false,
    dataDirectory: `pxe-prod-${label}-${Date.now()}`,
  })
  const pxe = await createPXE(node, pxeConfig, { loggers: {} })
  const wallet = new ProductionAccountWallet(pxe, node)
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(await getSponsoredFPCInstance())
  const sponsored = await getSponsoredFeePaymentMethod(wallet.pxe)
  pointContractServiceAt(wallet)
  return { wallet, sponsored }
}

/** A cheap sponsored protocol call through the account's `entrypoint`. */
async function sendThrough(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
  paymentMethod: SponsoredFeePaymentMethod,
) {
  const feeJuice = FeeJuiceContract.at((await node.getProtocolContractAddresses()).feeJuice, wallet)
  await feeJuice.methods.check_balance(0n).send({ from, fee: { paymentMethod } })
}

/** `authorize_intents` as the account's own call: the outer tx rides `entrypoint_with_intent`. */
async function authorizeThrough(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
  paymentMethod: SponsoredFeePaymentMethod,
  innerSigner: SoftwareWebauthnKey,
) {
  const intents = padIntentHashes([Fr.random()])
  const innerWitness = await innerSigner
    .provider()
    .createAuthWit(await computeIntentsOnlyAuthWitHash(from, await wallet.getChainInfo(), intents))
  const artifact = await ContractService.getInstance().getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccountAlpha,
  )
  await Contract.at(from, artifact, wallet).methods.authorize_intents!(intents)
    .with({ authWitnesses: [innerWitness] })
    .send({ from, fee: { paymentMethod } })
}

beforeAll(async () => {
  const setup = await setupTest()
  node = setup.node
  k256Wallet = setup.wallet
}, TIMEOUT)

afterAll(() => {
  pointContractServiceAt(k256Wallet)
})

describe("ObsidionAccountAlpha binds the committed key", () => {
  it(
    "entrypoint: the committed key sends, a different key with a valid signature is refused",
    async () => {
      const { wallet, sponsored } = await productionWallet("entrypoint")
      const committed = new SoftwareWebauthnKey()
      const other = new SoftwareWebauthnKey()
      const account = await wallet.createObsidionAccount(Fr.random(), committed.provider())

      await sendThrough(wallet, account.getAddress(), sponsored)

      account.setAuthProvider(other.provider())
      await expect(sendThrough(wallet, account.getAddress(), sponsored)).rejects.toThrow(
        /committed key/,
      )
    },
    TIMEOUT,
  )

  it(
    "entrypoint_with_intent and authorize_intents: the committed key passes both, a different inner key fails authorize_intents",
    async () => {
      const { wallet, sponsored } = await productionWallet("intents")
      const committed = new SoftwareWebauthnKey()
      const other = new SoftwareWebauthnKey()
      const account = await wallet.createObsidionAccount(Fr.random(), committed.provider())

      await authorizeThrough(wallet, account.getAddress(), sponsored, committed)

      // The outer entrypoint still signs with the committed key; only the inner witness is wrong.
      await expect(
        authorizeThrough(wallet, account.getAddress(), sponsored, other),
      ).rejects.toThrow(/committed key/)

      // The inner witness is right; only the outer `entrypoint_with_intent` signer is wrong.
      account.setAuthProvider(other.provider())
      await expect(
        authorizeThrough(wallet, account.getAddress(), sponsored, committed),
      ).rejects.toThrow(/committed key/)
    },
    TIMEOUT,
  )

  it(
    "a cold second PXE rebuilds the same account from the secret and the key, and sends",
    async () => {
      const first = await productionWallet("cold-a")
      const key = new SoftwareWebauthnKey()
      const secret = Fr.random()
      const account = await first.wallet.createObsidionAccount(secret, key.provider())
      await sendThrough(first.wallet, account.getAddress(), first.sponsored)

      const second = await productionWallet("cold-b")
      const rebuilt = await second.wallet.createObsidionAccount(secret, key.provider())
      expect(rebuilt.getAddress().equals(account.getAddress())).toBe(true)
      await sendThrough(second.wallet, rebuilt.getAddress(), second.sponsored)
    },
    TIMEOUT,
  )
})
