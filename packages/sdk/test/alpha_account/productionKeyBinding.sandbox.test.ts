import { beforeAll, describe, expect, it } from "vitest"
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
import type { ContractServiceFactory } from "../../src/obsidion/ObsidionWallet.js"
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

class ProductionAccountWallet extends ObsidionWalletTest {
  protected override getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }
}

let node: AztecNode

const ownContractService: ContractServiceFactory = (node, pxe) =>
  new ContractService(new NodeContractServiceStorage(Network.SANDBOX), node, pxe, Network.SANDBOX, {
    source: "local-ledger",
    oxideEnvProfile: null,
  })

async function productionWallet(label: string) {
  const pxeConfig = Object.assign(getPXEConfig(), {
    proverEnabled: false,
    autoSync: false,
    dataDirectory: pxeDataDirectory(`pxe-prod-${label}-${Date.now()}`),
  })
  const pxe = await createPXE(node, pxeConfig, { loggers: {} })
  const wallet = new ProductionAccountWallet(pxe, node, await readNetworkId(node), {
    contractService: ownContractService,
  })
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(await getSponsoredFPCInstance())
  const sponsored = await getSponsoredFeePaymentMethod(wallet.pxe)
  return { wallet, sponsored }
}

async function committedPair() {
  const a = new SoftwareWebauthnKey()
  const b = new SoftwareWebauthnKey()
  const set = [a.pubkeyHex, b.pubkeyHex]
  const { keys } = await alphaPasskeySet(set)
  const [first, second] = keys[0] === a.pubkeyHex ? [a, b] : [b, a]
  return { first, second, set, provider: (key: SoftwareWebauthnKey) => key.provider(set) }
}

async function sendThrough(
  wallet: ObsidionWalletTest,
  from: AztecAddress,
  paymentMethod: SponsoredFeePaymentMethod,
) {
  const feeJuice = FeeJuiceContract.withWallet(wallet)
  await feeJuice.methods.check_balance(0n).send({ from, fee: { paymentMethod } })
}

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
  const artifact = await wallet.contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccountAlpha,
  )
  await Contract.at(from, artifact, wallet).methods.authorize_intents!(intents)
    .with({ authWitnesses: [innerWitness] })
    .send({ from, fee: { paymentMethod } })
}

beforeAll(async () => {
  const setup = await setupTest()
  node = setup.node
}, TIMEOUT)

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

      const other = new SoftwareWebauthnKey()
      account.setAuthProvider(other.provider())
      await expect(sendThrough(wallet, from, sponsored)).rejects.toThrow(
        /passkey set does not match/,
      )

      account.setAuthProvider(new ForeignKeyAlphaAuthProvider(other, await account.getPasskeySet()))
      await expect(sendThrough(wallet, from, sponsored)).rejects.toThrow(
        /key is not in the account's passkey set/,
      )

      account.setAuthProvider(
        new WebAuthnAlphaAuthProvider(first.pubkeyX, first.pubkeyY, (c) => second.sign(c), set),
      )
      await expect(sendThrough(wallet, from, sponsored)).rejects.toThrow(
        /entrypoint validation failed/,
      )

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

      const other = new SoftwareWebauthnKey()
      await expect(authorizeThrough(wallet, from, sponsored, other.provider())).rejects.toThrow(
        /passkey set does not match/,
      )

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
