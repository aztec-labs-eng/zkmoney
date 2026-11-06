/**
 * The production `ObsidionAccountAlpha` (WebAuthn P-256) against a real PXE with software
 * authenticators. Any member of the passkey set committed into the address signs; `entrypoint`
 * refuses, one check at a time, a witness over another set, a key outside the set, and a member's
 * key with another member's signature, and the intent entrypoints refuse a witness over another
 * set. The other alpha-account suites run the K256 test class and cannot prove any of this.
 *
 * A send that lands is also the stub-parity check: `sendTx` simulates against the stub class,
 * declares that estimate as the limits (no send here supplies its own), then proves against this
 * class, and `assertProvenGasWithinLimits` fails the send when the stub under-estimates.
 *
 * Run:
 *   pnpm test:sandbox test/alpha_account/productionKeyBinding.sandbox.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { FeeJuiceContract } from "@aztec-labs/aztec.js/protocol"
import { SponsoredFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createPXE, getPXEConfig } from "@aztec-labs/pxe/server"
import type { ContractName } from "@obsidion/contracts"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  NodeContractServiceStorage,
  Network,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
} from "../../src/index.js"
import { readNetworkId } from "../../src/obsidion/ObsidionWallet.js"
import { ObsidionWalletTest, pxeDataDirectory } from "../../src/obsidion/ObsidionWalletTest.js"
import type { AlphaAuthProvider } from "../../src/obsidion/alpha/auth/AlphaAuthProvider.js"
import { WebAuthnAlphaAuthProvider } from "../../src/obsidion/alpha/auth/WebAuthnAlphaAuthProvider.js"
import { alphaPasskeySet } from "../../src/obsidion/alpha/account/alphaPasskeySet.js"
import {
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/claimFpc/sponsoredCall.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import {
  ForeignKeyAlphaAuthProvider,
  SoftwareWebauthnKey,
} from "../utils/wallet/softwareWebauthn.js"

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
    dataDirectory: pxeDataDirectory(`pxe-prod-${label}-${Date.now()}`),
  })
  const pxe = await createPXE(node, pxeConfig, { loggers: {} })
  const wallet = new ProductionAccountWallet(pxe, node, await readNetworkId(node))
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(await getSponsoredFPCInstance())
  const sponsored = await getSponsoredFeePaymentMethod(wallet.pxe)
  pointContractServiceAt(wallet)
  return { wallet, sponsored }
}

/**
 * Two software keys committed together, ordered by slot: `first` hashes lowest and `second`
 * takes the next slot, so signing with `second` exercises a non-first member.
 */
async function committedPair() {
  const a = new SoftwareWebauthnKey()
  const b = new SoftwareWebauthnKey()
  const set = [a.pubkeyHex, b.pubkeyHex]
  const { keys } = await alphaPasskeySet(set)
  const [first, second] = keys[0] === a.pubkeyHex ? [a, b] : [b, a]
  return { first, second, set, provider: (key: SoftwareWebauthnKey) => key.provider(set) }
}

/** A cheap sponsored protocol call through the account's `entrypoint`. */
async function sendThrough(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
  paymentMethod: SponsoredFeePaymentMethod,
) {
  const feeJuice = FeeJuiceContract.withWallet(wallet)
  await feeJuice.methods.check_balance(0n).send({ from, fee: { paymentMethod } })
}

/** `authorize_intents` as the account's own call: the outer tx rides `entrypoint_with_intent`. */
async function authorizeThrough(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
  paymentMethod: SponsoredFeePaymentMethod,
  innerSigner: AlphaAuthProvider,
) {
  const intents = padIntentHashes([Fr.random()])
  const innerWitness = await innerSigner.createAuthWit(
    await computeIntentsOnlyAuthWitHash(from, await wallet.getChainInfo(), intents),
  )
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

describe("ObsidionAccountAlpha validates against the committed passkey set", () => {
  it(
    "entrypoint: either member sends; another set, a key outside the set, and another member's signature are each refused",
    async () => {
      const { wallet, sponsored } = await productionWallet("entrypoint")
      const { first, second, set, provider } = await committedPair()
      const account = await wallet.createObsidionAccount(Fr.random(), provider(first))
      const from = account.getAddress()

      await sendThrough(wallet, from, sponsored)
      account.setAuthProvider(provider(second))
      await sendThrough(wallet, from, sponsored)

      // Another set: the set-hash check fires before membership.
      const other = new SoftwareWebauthnKey()
      account.setAuthProvider(other.provider())
      await expect(sendThrough(wallet, from, sponsored)).rejects.toThrow(
        /passkey set does not match/,
      )

      // The account's real slots with a key outside the set: the membership check fires.
      account.setAuthProvider(new ForeignKeyAlphaAuthProvider(other, await account.getPasskeySet()))
      await expect(sendThrough(wallet, from, sponsored)).rejects.toThrow(
        /key is not in the account's passkey set/,
      )

      // A member's key and slots with the other member's signature: the signature check fires.
      account.setAuthProvider(
        new WebAuthnAlphaAuthProvider(first.pubkeyX, first.pubkeyY, (c) => second.sign(c), set),
      )
      await expect(sendThrough(wallet, from, sponsored)).rejects.toThrow(
        /entrypoint validation failed/,
      )

      // A provider over a set without its own key is refused before any witness exists.
      await expect(
        wallet.createObsidionAccount(
          Fr.random(),
          first.provider([second.pubkeyHex, other.pubkeyHex]),
        ),
      ).rejects.toThrow(/not in its passkey set/)
    },
    TIMEOUT,
  )

  it(
    "entrypoint_with_intent and authorize_intents: either member passes both; another set fails whichever signer carries it",
    async () => {
      const { wallet, sponsored } = await productionWallet("intents")
      const { first, second, provider } = await committedPair()
      const account = await wallet.createObsidionAccount(Fr.random(), provider(first))
      const from = account.getAddress()

      await authorizeThrough(wallet, from, sponsored, provider(first))
      account.setAuthProvider(provider(second))
      await authorizeThrough(wallet, from, sponsored, provider(second))
      await authorizeThrough(wallet, from, sponsored, provider(first))

      // The outer entrypoint still signs with a member; only the inner witness is over another set.
      const other = new SoftwareWebauthnKey()
      await expect(authorizeThrough(wallet, from, sponsored, other.provider())).rejects.toThrow(
        /passkey set does not match/,
      )

      // The inner witness is right; only the outer `entrypoint_with_intent` signer is over another set.
      account.setAuthProvider(other.provider())
      await expect(authorizeThrough(wallet, from, sponsored, provider(first))).rejects.toThrow(
        /passkey set does not match/,
      )
    },
    TIMEOUT,
  )

  it(
    "a cold second PXE rebuilds the same account from the secret and the set, and sends with the other member",
    async () => {
      const first = await productionWallet("cold-a")
      const { first: keyA, second: keyB, provider } = await committedPair()
      const secret = Fr.random()
      const account = await first.wallet.createObsidionAccount(secret, provider(keyA))
      await sendThrough(first.wallet, account.getAddress(), first.sponsored)

      const second = await productionWallet("cold-b")
      const rebuilt = await second.wallet.createObsidionAccount(secret, provider(keyB))
      expect(rebuilt.getAddress().equals(account.getAddress())).toBe(true)
      await sendThrough(second.wallet, rebuilt.getAddress(), second.sponsored)
    },
    TIMEOUT,
  )
})
