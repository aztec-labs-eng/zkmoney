import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { Hex } from "viem"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"
import { nodeDebug, waitForProvenBlock } from "@obsidion/e2e-harness/proven"
import type { ObsidionAccount } from "../../../../sdk/src/obsidion/alpha/account/ObsidionAccount.js"
import { ObsidionWalletTest } from "../../../../sdk/src/obsidion/ObsidionWalletTest.js"
import { readRefundableFrozenNotes } from "../../../../sdk/src/services/FrozenRefundMigrationRuntime.js"
import { isSipaDepositClaimed } from "../../../../sdk/src/services/sipaClaim.js"
import {
  l1DepositAndClaimPrivateBalance,
  type OxideTokenSandbox,
} from "../../../../sdk/test/utils/oxideTokenSandbox.js"
import { SoftwareWebauthnKey } from "../../../../sdk/test/utils/softwareWebauthn.js"
import { destinationChain, prepareLiveMetadataSource, type SourceChain } from "./liveSource"

/** The production account class over the sandbox wallet's PXE; the test class verifies only K256 keys. */
class PasskeyAccountWallet extends ObsidionWalletTest {
  protected override getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }
}

/**
 * A frozen refund is authorized by the account's passkey, so the migrating user is a P-256 account: one key and
 * secret, so one address, registered in each chain's wallet.
 */
export async function createPasskeyUsers(
  chains: Array<Pick<SourceChain, "wallet" | "node">>,
): Promise<ObsidionAccount[]> {
  const secret = Fr.random()
  const key = new SoftwareWebauthnKey()
  return Promise.all(
    chains.map(async ({ wallet, node }) => {
      const user = await new PasskeyAccountWallet(wallet.pxe, node).createObsidionAccount(
        secret,
        key.provider(),
      )
      await wallet.setAccounts([user], "alpha")
      return user
    }),
  )
}

/** The two notes a self-transfer turns the funding deposit into. */
export const FROZEN_NOTES = [30n * 10n ** 18n, 20n * 10n ** 18n] as const

/** A deposit left unspent at the freeze and spent on L2 after it: the portal still refunds it. */
export const SPENT_AFTER_FREEZE = 10n * 10n ** 18n

/** The second deposit of a source holding only deposits; the live fixture's 50-token deposit is the first. */
export const SECOND_DEPOSIT = 20n * 10n ** 18n

export type FrozenFunds = "notes" | "deposits"

/**
 * The live-source portal, frozen by its owner once its funds are in a proven block, and the refund inputs of every
 * deposit it ever took. `notes`: a self-transfer turns the funding deposit into two notes (a deposit stays a deposit
 * until its first spend), and a second deposit stays unspent until after the freeze. `deposits`: two unspent deposits.
 */
export async function prepareFrozenMetadataSource(
  sandbox: OxideTokenSandbox,
  user: ObsidionAccount,
  chain: SourceChain = destinationChain(sandbox),
  funds: FrozenFunds = "notes",
) {
  const source = await prepareLiveMetadataSource(sandbox, user, chain)
  const send = async (amount: bigint) => {
    const sent = await source.tokenService.sendToken(user.getAddress(), amount.toString(), {
      userAccount: user,
      useRawAmount: true,
      resolveSpendMetadata: await user.makeSpendMetadataResolver(),
      resolveDepositSpendMetadata: await user.makeDepositSpendMetadataResolver(),
    })
    await sent.txPromise
  }
  const deposit = (amount: bigint) =>
    l1DepositAndClaimPrivateBalance({
      oxideStack: source.stack,
      wallet: chain.wallet,
      feePaymentMethod: chain.sponsoredFeePaymentMethod,
      claimSender: chain.accounts[0]!,
      recipient: user.getAddress(),
      amount,
      sharedSecretFr: Fr.random(),
      l1ChainId: 31337n,
      teeSigner: source.signer,
      tokenContract: source.tokenContract,
      adminUrl: chain.adminUrl,
    })
  // The funding deposit is first: in `notes` it is claimed before the freeze, so it refunds as notes.
  const descriptors = [source.deposit]
  if (funds === "notes") {
    await send(FROZEN_NOTES[0])
    // After the send, which could otherwise spend it.
    descriptors.push(await deposit(SPENT_AFTER_FREEZE))
  } else {
    descriptors.push(await deposit(SECOND_DEPOSIT))
  }
  // A stored deposit's message is in a block already, so the tip covers every fund.
  await waitForProvenBlock(
    chain.node,
    nodeDebug(chain.nodeUrl),
    Number(await chain.node.getBlockNumber()),
  )
  await source.portal.freeze()
  if (funds === "notes") {
    // Spending more than the notes hold consumes the deposit, after the freeze archive.
    await send(FROZEN_NOTES[0] + FROZEN_NOTES[1] + SPENT_AFTER_FREEZE / 2n)
    const spent = descriptors[1]!
    const consumed = await isSipaDepositClaimed(chain.node, {
      l1Portal: source.tuple.portal as Hex,
      l1ChainId: 31337n,
      l2Token: AztecAddress.fromStringUnsafe(source.tuple.l2Token),
      rollupVersion: chain.rollupVersion,
      recipient: user.getAddress(),
      messageSecret: Fr.fromString(spent.sharedSecretSalt),
      amount: BigInt(spent.amount),
      inboxIndex: BigInt(spent.messageLeafIndex),
      masterNullifierHidingKey: (
        await (
          await user.makeDepositSpendMetadataResolver()
        )(user.getAddress())
      ).masterNullifierHidingKey,
    })
    if (!consumed) throw new Error("The post-freeze spend did not consume the deposit")
  }
  const notes = await readRefundableFrozenNotes({
    portal: source.portal,
    token: await source.tokenService.getTokenContract(),
    node: chain.node,
    owner: user.getAddress(),
    resolveSpendMetadata: await user.makeSpendMetadataResolver(),
  })
  return {
    ...source,
    notes,
    descriptors,
    total: source.total + (funds === "notes" ? SPENT_AFTER_FREEZE : SECOND_DEPOSIT),
  }
}
