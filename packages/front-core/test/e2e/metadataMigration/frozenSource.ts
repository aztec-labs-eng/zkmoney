import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { RegistryContract } from "@aztec-labs/ethereum/contracts"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import { MockRollupAbi, MockRollupBytecode } from "@oxide/l1-contracts/artifacts.js"
import { createWalletClient, http, parseAbi, toHex, type Hex } from "viem"
import { foundry } from "viem/chains"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"
import { nodeDebug, waitForProvenBlock } from "@obsidion/e2e-harness/proven"
import type { ObsidionAccount } from "../../../../sdk/src/obsidion/alpha/account/ObsidionAccount.js"
import { ObsidionWalletTest } from "../../../../sdk/src/obsidion/ObsidionWalletTest.js"
import { alphaPasskeySet } from "../../../../sdk/src/obsidion/alpha/account/alphaPasskeySet.js"
import {
  readRefundableFrozenDeposits,
  readRefundableFrozenNotes,
} from "../../../../sdk/src/services/FrozenRefundMigrationRuntime.js"
import { readSipaDepositsConsumed } from "../../../../sdk/src/services/sipaClaim.js"
import {
  l1DepositAndClaimPrivateBalance,
  l1PortalDeposit,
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
 * A frozen refund is authorized by a member of the account's passkey set, so the migrating user is a P-256 account
 * committed to two keys and signing with the one in the second slot: one secret and set, so one address, registered
 * in each chain's wallet, and the refund circuits prove a non-first member. `passkey` is one member, and the
 * account's own key on Aztec v5.
 */
export async function createPasskeyUsers(
  chains: Array<Pick<SourceChain, "wallet" | "node">>,
  {
    secret,
    passkey,
    other = new SoftwareWebauthnKey(),
  }: { secret: Fr; passkey: SoftwareWebauthnKey; other?: SoftwareWebauthnKey } = {
    secret: Fr.random(),
    passkey: new SoftwareWebauthnKey(),
  },
): Promise<ObsidionAccount[]> {
  const set = [passkey.pubkeyHex, other.pubkeyHex]
  const signer = (await alphaPasskeySet(set)).keys[1] === passkey.pubkeyHex ? passkey : other
  return Promise.all(
    chains.map(async ({ wallet, node }) => {
      const user = await new PasskeyAccountWallet(wallet.pxe, node).createObsidionAccount(
        secret,
        signer.provider(set),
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

/** A deposit whose message the freeze archive never absorbed: the portal refunds it from the L1 Inbox. */
export const UNPROCESSED_DEPOSIT = 5n * 10n ** 18n

/** Anvil's default finality lag; the refund classifier reads an unprocessed deposit only once it is final. */
const FINALITY_BLOCKS = 64

export type FrozenFunds = "notes" | "deposits"

const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"

/**
 * A portal freezes only once its rollup is no longer the registry's canonical one. The registry's governance makes a
 * stand-in rollup canonical, as Oxide's own e2e does; the sandbox's nodes keep running their own rollups.
 */
async function makeRollupNonCanonical(stack: OxideTokenSandbox["oxideStack"]) {
  const { portal } = stack.l1Deployment
  const l1 = createExtendedL1Client([L1_URL], stack.relayerPrivateKey, foundry)
  const registryAddress = (await portal.getRegistry()).toString()
  const registry = new RegistryContract(l1, registryAddress)
  if (!(await registry.getCanonicalAddress()).equals(await portal.getRollup())) return
  const { address: standIn } = await deployL1Contract(l1, MockRollupAbi, MockRollupBytecode, [])
  const governance = (await registry.getOwner()).toString()
  const anvil = (method: string, params: unknown[]) =>
    stack.publicClient.request({ method, params } as never)
  await anvil("anvil_impersonateAccount", [governance])
  try {
    await anvil("anvil_setBalance", [governance, toHex(10n ** 18n)])
    const hash = await createWalletClient({
      account: governance,
      chain: foundry,
      transport: http(L1_URL),
    }).writeContract({
      address: registryAddress,
      abi: parseAbi(["function addRollup(address)"]),
      functionName: "addRollup",
      args: [standIn.toString()],
    })
    await stack.publicClient.waitForTransactionReceipt({ hash })
  } finally {
    await anvil("anvil_stopImpersonatingAccount", [governance])
  }
}

/**
 * The live-source portal, frozen by its owner, and the refund inputs of every deposit it ever took. `notes` holds two
 * notes and a deposit spent only after the freeze; `deposits` holds two unspent deposits. Both add a deposit the freeze
 * leaves unprocessed.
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
      recipient: user.getAddress(),
      amount,
      sharedSecretFr: Fr.random(),
      tokenContract: source.tokenContract,
      nodeUrl: chain.nodeUrl,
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
  // The freeze comes before a checkpoint absorbs this deposit.
  const unprocessed = await l1PortalDeposit({
    oxideStack: source.stack,
    recipient: user.getAddress(),
    amount: UNPROCESSED_DEPOSIT,
    sharedSecretFr: Fr.random(),
  })
  descriptors.push(unprocessed)
  const { publicClient } = source.stack
  await makeRollupNonCanonical(source.stack)
  await source.portal.freeze({ waitForReceipt: true })
  await (publicClient as never as { request(args: unknown): Promise<unknown> }).request({
    method: "anvil_mine",
    params: [`0x${FINALITY_BLOCKS.toString(16)}`],
  })
  const {
    refundable: [classified],
  } = await readRefundableFrozenDeposits({
    portal: source.portal,
    node: chain.node,
    depositMetadata: await (await user.makeDepositSpendMetadataResolver())(user.getAddress()),
    descriptors: [unprocessed],
  })
  if (classified?.kind !== "unprocessed-deposit")
    throw new Error(`The freeze left the deposit ${classified?.kind ?? "unrefundable"}`)
  if (funds === "notes") {
    // Spending more than the notes hold consumes the deposit, after the freeze archive.
    await send(FROZEN_NOTES[0] + FROZEN_NOTES[1] + SPENT_AFTER_FREEZE / 2n)
    const spent = descriptors[1]!
    const [consumed] = await readSipaDepositsConsumed(
      chain.node,
      {
        l2Token: AztecAddress.fromStringUnsafe(source.tuple.l2Token),
        masterNullifierHidingKey: (
          await (
            await user.makeDepositSpendMetadataResolver()
          )(user.getAddress())
        ).masterNullifierHidingKey,
      },
      [spent.messageKey as Hex],
    )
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
    total:
      source.total +
      (funds === "notes" ? SPENT_AFTER_FREEZE : SECOND_DEPOSIT) +
      UNPROCESSED_DEPOSIT,
  }
}
