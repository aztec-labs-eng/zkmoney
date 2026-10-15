/**
 * The tag change's funding batch on the sandbox: one sponsored tx burns the registration slice to
 * an L1 address through the plain withdrawal executor and sends the rest to the new account.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { keccak256, toBytes, type Hex } from "viem"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { L1_CHAIN_ID } from "@obsidion/core/constants"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { fetchWithdrawalsWithIds } from "../../src/oxide/publishedWithdrawal.js"
import type { ClaimSponsorContext } from "../../src/services/claimSponsor.js"
import { TokenService } from "../../src/services/TokenService.js"
import { TIMEOUT } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxideTokenSandbox.js"
import {
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
} from "../utils/claimFpcFixture.js"

const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const SLICE = 5n * 10n ** 18n
const REST = 15n * 10n ** 18n

describe("tag change funding batch", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let sponsor: ClaimSponsorContext
  let oldAccount: ObsidionAccount
  let newAccount: ObsidionAccount

  const account = (wallet: typeof sandbox.wallet) =>
    wallet.createObsidionAccount(
      Fr.random(),
      new EcdsaK256AlphaAuthProvider(new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()),
    )

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
    const { wallet } = sandbox
    oldAccount = await account(wallet)
    // Created in the old account's wallet, as the tag change mints it.
    newAccount = await account(wallet)
    await sandbox.fundPrivateBalance({ amount: SLICE + REST, recipient: oldAccount.getAddress() })

    const fpc = await setupClaimFPC(
      wallet,
      sandbox.accounts[0]!,
      sandbox.sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 4 })]),
    )
    const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
    const { witness } = await makeNameClaimWitness(
      oldAccount.getAddress(),
      toBytes(keccak256(toBytes("old-tag"))),
      BOOTSTRAP_PK,
    )
    sponsor = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      railId: rail.railId,
      gate: rail.gate,
      policy: rail.policy,
      subscribe: { gate: nameClaimGate(witness) },
    }
  }, TIMEOUT)

  it(
    "burns the slice and sends the rest in one tx",
    async () => {
      const { wallet, teeSigner, tokenContract } = sandbox
      const tokens = (owner: ObsidionAccount) =>
        TokenService.create(wallet, owner, tokenContract.address, teeSigner)
      const sipa = EthAddress.random()

      const { txHash } = await (
        await tokens(oldAccount)
      ).exitAndSendSponsored(
        { l1Recipient: sipa, amount: SLICE, proverTip: 0n, withdrawal: sandbox.withdrawal },
        { recipient: newAccount.getAddress(), amount: REST, recipientTag: "river" },
        sponsor,
        { userAccount: oldAccount },
      )

      const { withdrawals } = await fetchWithdrawalsWithIds(
        sandbox.node,
        TxHash.fromString(txHash),
        {
          l1Portal: sandbox.withdrawal.tuple.portal as Hex,
          l2Portal: tokenContract.address.toString(),
          rollupVersion: sandbox.rollupVersion,
          l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
        },
      )
      expect(withdrawals.map((w) => w.amount)).toEqual([SLICE])
      expect(await (await tokens(oldAccount)).getBalance()).toBe(0n)
      expect(await (await tokens(newAccount)).getBalance()).toBe(REST)
    },
    TIMEOUT,
  )
})
