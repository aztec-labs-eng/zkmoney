import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import { PortalLink } from "@oxide/oxide-lib/types.js"
import type { Hex } from "viem"
import { foundry } from "viem/chains"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { EXECUTOR_PROJECT } from "@obsidion/core/oxide"
import type { ContractName, OxideEnvTuple, OxideFeature } from "@obsidion/core/types"
import { nodeDebug, waitForProvenBlock } from "@obsidion/e2e-harness/proven"
import type { ObsidionAccount } from "../../../../sdk/src/obsidion/alpha/account/ObsidionAccount.js"
import { ObsidionWalletTest } from "../../../../sdk/src/obsidion/ObsidionWalletTest.js"
import { makeRollupNonCanonical } from "../../../../sdk/src/sandbox/rollup.js"
import { alphaPasskeySet } from "../../../../sdk/src/obsidion/alpha/account/alphaPasskeySet.js"
import {
  readRefundableFrozenDeposits,
  readRefundableFrozenNotes,
} from "../../../../sdk/src/services/migration/FrozenRefundMigrationRuntime.js"
import { readSipaDepositsConsumed } from "../../../../sdk/src/services/sipa/sipaClaim.js"
import { TokenService } from "../../../../sdk/src/services/token/TokenService.js"
import { waitForSandboxL1ToL2Message } from "../../../../sdk/src/utils/helper.js"
import { lightWorld } from "../../../../sdk/test/lightnode/snapshots.js"
import type { World } from "../../../../sdk/test/lightnode/world.js"
import { setupAdditionalPXE } from "../../../../sdk/test/utils/helper.js"
import {
  l1DepositAndClaimPrivateBalance,
  l1PortalDeposit,
  linkSandboxTeeSigner,
  publishThrough,
  tryDeploySandboxTeePortalStack,
  type OxideTokenSandbox,
} from "../../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import { SoftwareWebauthnKey } from "../../../../sdk/test/utils/wallet/softwareWebauthn.js"

/** The rollup a source portal lives on, reached through its own test wallet. */
export type SourceChain = Pick<
  OxideTokenSandbox,
  "wallet" | "node" | "accounts" | "sponsoredFeePaymentMethod" | "rollupVersion"
> & {
  nodeUrl: string
}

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
 * account's own key on Aztec v5; `other` is the second, so the same three keys derive the same account again.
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
      const user = await new PasskeyAccountWallet(wallet.pxe, node, wallet.networkId, {
        contractService: () => wallet.contractService,
      }).createObsidionAccount(secret, signer.provider(set))
      await wallet.setAccounts([user], "alpha")
      return user
    }),
  )
}

/**
 * One secret and passkey set: the account on the destination and on a fresh device, and its own address on Aztec v5.
 */
export const accountKeys = () => ({
  secret: Fr.random(),
  passkey: new SoftwareWebauthnKey(),
  other: new SoftwareWebauthnKey(),
})

/** The two notes a self-transfer turns the funding deposit into. */
export const FROZEN_NOTES = [30n * 10n ** 18n, 20n * 10n ** 18n] as const

/** A deposit left unspent at the freeze and spent on L2 after it: the portal still refunds it. */
export const SPENT_AFTER_FREEZE = 10n * 10n ** 18n

/** The second deposit of a source holding only deposits; the funding deposit is the first. */
export const SECOND_DEPOSIT = 20n * 10n ** 18n

/** A deposit whose message the freeze archive never absorbed: the portal refunds it from the L1 Inbox. */
export const UNPROCESSED_DEPOSIT = 5n * 10n ** 18n

/** Anvil's default finality lag; the refund classifier reads an unprocessed deposit only once it is final. */
const FINALITY_BLOCKS = 64

export type FrozenFunds = "notes" | "deposits"

const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"

/** A second portal on `chain`, on the destination's L1 token, holding one claimed deposit for `user`. */
async function deploySourcePortal(
  sandbox: OxideTokenSandbox,
  user: ObsidionAccount,
  chain: SourceChain,
) {
  const { wallet, node, accounts, rollupVersion } = chain
  const unlinked = new LocalTeeSigner(
    Buffer32.random(),
    PortalLink.from({
      l1Portal: EthAddress.ZERO,
      l2Token: AztecAddress.ZERO,
      teeRegistry: EthAddress.ZERO,
    }),
    SignatureBudget.create(),
  )
  const tokenService = await TokenService.create(wallet, user)
  const publisher = publishThrough(tokenService, accounts[0]!)
  const stack = await tryDeploySandboxTeePortalStack(node, unlinked, {
    publishL2Token: publisher.publishL2Token,
    existingTestToken: sandbox.oxideStack.l1Deployment.testToken,
    relayerPrivateKey: sandbox.oxideStack.relayerPrivateKey,
  })
  if (!stack) throw new Error("The source portal stack needs the sandbox's L1")
  const token = publisher.published()
  await waitForSandboxL1ToL2Message(node, stack.teeRegistration.messageKey, {
    nodeUrl: chain.nodeUrl,
  })
  const { teeSigner } = linkSandboxTeeSigner(unlinked, stack)
  tokenService.setTeeSigner(teeSigner)
  const total = 50n * 10n ** 18n
  const deposit = await l1DepositAndClaimPrivateBalance({
    oxideStack: stack,
    wallet,
    recipient: user.getAddress(),
    amount: total,
    sharedSecretFr: Fr.random(),
    tokenContract: token,
    nodeUrl: chain.nodeUrl,
  })
  // Each service retains its own token; restore the composition root's default to the destination.
  await sandbox.contractService.setContractAddress(
    DEFAULT_CONTRACTS.oxideToken,
    sandbox.tokenContract.address,
  )
  const d = stack.l1Deployment
  const features: readonly OxideFeature[] = [
    {
      id: "fea-multistep-harness",
      project: EXECUTOR_PROJECT,
      bridges: {},
      contracts: { multiStepExecutor: d.multiStepExecutor },
      variables: {},
    },
  ]
  const tuple = {
    portal: d.tokenPortal,
    token: d.testToken,
    l2Token: token.address.toString(),
    features,
    rollupVersion: String(rollupVersion),
  } as OxideEnvTuple
  return {
    total,
    deposit,
    stack,
    tokenContract: token,
    tokenService,
    portal: d.portal,
    tuple,
    signer: teeSigner,
  }
}

/**
 * A source portal on `chain`, frozen by its owner, and the refund inputs of every deposit it ever took. `notes` holds
 * two notes and a deposit spent only after the freeze; `deposits` holds two unspent deposits. Both add a deposit the
 * freeze leaves unprocessed.
 */
export async function prepareFrozenMetadataSource(
  sandbox: OxideTokenSandbox,
  user: ObsidionAccount,
  chain: SourceChain,
  funds: FrozenFunds = "notes",
) {
  const source = await deploySourcePortal(sandbox, user, chain)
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
  await makeRollupNonCanonical(
    createExtendedL1Client([L1_URL], source.stack.relayerPrivateKey, foundry),
    source.stack.l1Deployment.portal,
    L1_URL,
  )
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

/**
 * The frozen source's rollup, read through its own test wallet: another node on the same L1, the sandbox's second
 * network or the light world's other rollup.
 */
async function sourceRollupChain({ contractService }: OxideTokenSandbox): Promise<SourceChain> {
  const world = lightWorld() as World | undefined
  const nodeUrl = process.env.METADATA_SOURCE_NODE_URL ?? (await world?.otherRollup())?.nodeUrl
  if (!nodeUrl) throw new Error("Set METADATA_SOURCE_NODE_URL, or run on the light node")
  const node = createAztecNodeClient(nodeUrl)
  const { rollupVersion } = await node.getNodeInfo()
  const chain = await setupAdditionalPXE({ node, contractService }, `pxe-source-${Date.now()}`)
  return { ...chain, node, nodeUrl, rollupVersion: BigInt(rollupVersion) }
}

/** A two-rollup mode's world: the source rollup's wallet, the account on both chains, and its frozen portal. */
export async function frozenSourceWorld(sandbox: OxideTokenSandbox, funds: FrozenFunds) {
  const chain = await sourceRollupChain(sandbox)
  try {
    const keys = accountKeys()
    const [user, sourceUser] = await createPasskeyUsers([sandbox, chain], keys)
    const frozen = await prepareFrozenMetadataSource(sandbox, sourceUser!, chain, funds)
    return { chain, keys, user: user!, sourceUser: sourceUser!, frozen }
  } catch (error) {
    await chain.wallet.stop()
    throw error
  }
}
