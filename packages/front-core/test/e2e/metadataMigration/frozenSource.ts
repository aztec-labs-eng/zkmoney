import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"
import { nodeDebug, waitForProvenBlock } from "@obsidion/e2e-harness/proven"
import type { ObsidionAccount } from "../../../../sdk/src/obsidion/alpha/account/ObsidionAccount.js"
import { ObsidionWalletTest } from "../../../../sdk/src/obsidion/ObsidionWalletTest.js"
import { readRefundableFrozenNotes } from "../../../../sdk/src/services/FrozenNotesMigrationRuntime.js"
import type { OxideTokenSandbox } from "../../../../sdk/test/utils/oxideTokenSandbox.js"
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

/** Two notes the refund batches can tell apart: the first covers the metadata fee, the second is left over. */
export const FROZEN_NOTES = [30n * 10n ** 18n, 20n * 10n ** 18n] as const

/**
 * The live-source portal, its funds turned into two private notes, frozen by its owner once the notes are in a
 * proven block. A deposit stays a deposit until its first spend, so a self-transfer materializes the notes.
 */
export async function prepareFrozenMetadataSource(
  sandbox: OxideTokenSandbox,
  user: ObsidionAccount,
  chain: SourceChain = destinationChain(sandbox),
) {
  const source = await prepareLiveMetadataSource(sandbox, user, chain)
  const sent = await source.tokenService.sendToken(user.getAddress(), FROZEN_NOTES[0].toString(), {
    userAccount: user,
    useRawAmount: true,
    resolveSpendMetadata: await user.makeSpendMetadataResolver(),
    resolveDepositSpendMetadata: await user.makeDepositSpendMetadataResolver(),
  })
  const { txHash } = await sent.txPromise
  const receipt = await chain.node.getTxReceipt(new TxHash(Fr.fromString(txHash)))
  await waitForProvenBlock(chain.node, nodeDebug(chain.nodeUrl), Number(receipt.blockNumber))
  await source.portal.freeze()
  const notes = await readRefundableFrozenNotes({
    portal: source.portal,
    token: await source.tokenService.getTokenContract(),
    node: chain.node,
    owner: user.getAddress(),
    resolveSpendMetadata: await user.makeSpendMetadataResolver(),
  })
  return { ...source, notes }
}
