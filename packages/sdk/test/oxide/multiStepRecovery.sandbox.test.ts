/**
 * A payout that no relayer releases is recovered by its recovery account: it signs the
 * `MultiStepExecutor`'s `recover` over the burn's own release arguments, and the executor pays all
 * of it but the prover tip to an address the account picks. The suite never steps aztec-relay's
 * relayer, so the release each burn requests stays unrun.
 * A payout with no swap has its recipient as its recovery account. The release arguments come from
 * the owner's recovery events, or from the finalization request the burn reported, which needs no
 * wallet: a link's burn has only that.
 */
import { beforeAll, expect, it } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { MintableTokenAbi } from "@obsidion/l1-contracts/artifacts.js"
import { getAddress, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { L1_RPC_URL } from "@obsidion/core/constants"
import {
  buildBurnReleaseArgs,
  buildWithdrawFinalizationCall,
  WithdrawFinalizationError,
} from "../../src/oxide/withdrawal/withdrawFinalizationCall.js"
import {
  buildMultiStepRecoverCall,
  readMultiStepRecoveries,
} from "../../src/oxide/withdrawal/multiStepRecovery.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { sendEmptyTx } from "../../src/utils/helper.js"
import { TIMEOUT } from "../utils/index.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import {
  fundedSandboxUser,
  setupSandboxExits,
  type SandboxExits,
} from "../utils/relay/sandboxExits.js"

const AMOUNT = 2n * 10n ** 18n

let sandbox: OxideTokenSandbox
let exits: SandboxExits
let executor: Address
/** Burns both payouts: the first subscribes it to the exit rail. */
let owner: ObsidionAccount

/** Retries `build` while the burn's epoch is unproven, mining a block between tries. */
async function onceReleasable<T>(build: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 24; attempt++) {
    try {
      return await build()
    } catch (error) {
      if (!(error instanceof WithdrawFinalizationError) || error.reason !== "not-yet-finalizable")
        throw error
      await sendEmptyTx(sandbox.wallet, sandbox.accounts[0]!, sandbox.sponsoredFeePaymentMethod)
    }
  }
  throw new Error("the burn did not become releasable after 24 blocks")
}

async function sendRecover(call: { to: Address; data: Hex }) {
  const sender = createExtendedL1Client(
    [process.env.SANDBOX_L1_RPC_URL || L1_RPC_URL.LOCAL],
    sandbox.oxideStack.relayerPrivateKey,
    foundry,
  )
  const hash = await sender.sendTransaction(call)
  expect((await sandbox.oxideStack.publicClient.waitForTransactionReceipt({ hash })).status).toBe(
    "success",
  )
  return hash
}

const balance = (holder: Address) =>
  sandbox.oxideStack.publicClient.readContract({
    address: sandbox.oxideStack.l1Deployment.testToken,
    abi: MintableTokenAbi,
    functionName: "balanceOf",
    args: [holder],
  })

/** Burns `AMOUNT` to `recipient`, and returns the burn's tx and the finalization requests it reported. */
async function burnTo(recipient: Address) {
  let requests: readonly Hex[] | undefined
  const exit = await sandbox.tokenService.exitToL1PrivateSponsored(
    EthAddress.fromString(recipient),
    AMOUNT.toString(),
    await exits.sponsor(owner.getAddress()),
    {
      userAccount: owner,
      useRawAmount: true,
      withdrawal: await exits.withdrawal(),
      onTxHash: async (_hash, tx) => {
        requests = tx.finalizationRequests
      },
    },
  )
  return { burnTxHash: exit.txHash as Hex, requests }
}

beforeAll(async () => {
  sandbox = await setupOxideTokenSandbox()
  executor = getAddress(sandbox.oxideStack.l1Deployment.multiStepExecutor)
  exits = await setupSandboxExits(sandbox)
  owner = await fundedSandboxUser(sandbox, 2n * AMOUNT)
}, TIMEOUT)

it(
  "recovers a payout to the address its recovery account signs for",
  async () => {
    const recipient = privateKeyToAccount(generatePrivateKey())
    const target = privateKeyToAccount(generatePrivateKey()).address
    const { burnTxHash } = await burnTo(recipient.address)
    const { publicClient } = sandbox.oxideStack
    const release = await onceReleasable(() =>
      buildBurnReleaseArgs(
        {
          node: sandbox.node,
          wallet: sandbox.wallet,
          signer: sandbox.teeSigner,
          portal: sandbox.portalDomain,
          executor,
          l1: publicClient,
        },
        { burnTxHash, owner: owner.getAddress(), tipRecipient: target },
      ),
    )

    const hash = await sendRecover(
      await buildMultiStepRecoverCall({
        executor,
        portal: sandbox.oxideStack.l1Deployment.tokenPortal,
        chainId: BigInt(foundry.id),
        release,
        recoverySalt: Fr.ZERO.toString() as Hex,
        account: recipient.address,
        sign: (digest) => recipient.signMessage({ message: { raw: digest } }),
        recipient: target,
        deadline: (await publicClient.getBlock()).timestamp + 600n,
      }),
    )

    const recovered = release.content.amount - release.content.proverTip
    expect(await balance(target)).toBe(recovered)
    expect(await balance(recipient.address)).toBe(0n)
    const { blockNumber } = await publicClient.getTransactionReceipt({ hash })
    const recoveries = await readMultiStepRecoveries(publicClient, {
      executor,
      withdrawalId: release.withdrawalId,
      from: blockNumber,
      to: blockNumber,
    })
    expect(recoveries).toMatchObject([{ txHash: hash, recipient: target, amount: recovered }])
  },
  TIMEOUT,
)

it(
  "releases and recovers a payout from the finalization request its burn reported, with no wallet",
  async () => {
    const recipient = privateKeyToAccount(generatePrivateKey())
    const target = privateKeyToAccount(generatePrivateKey()).address
    const { burnTxHash, requests } = await burnTo(recipient.address)
    expect(requests).toHaveLength(1)
    const { publicClient } = sandbox.oxideStack
    const deps = {
      node: sandbox.node,
      signer: sandbox.teeSigner,
      portal: sandbox.portalDomain,
      executor,
      l1: publicClient,
    }
    const args = { burnTxHash, finalizationRequest: requests![0]!, tipRecipient: target }
    // The portal's `withdraw` builds from the request alone, as a self-finalize does.
    const withdraw = await onceReleasable(() => buildWithdrawFinalizationCall(deps, args))
    expect(withdraw.to.toLowerCase()).toBe(
      sandbox.oxideStack.l1Deployment.tokenPortal.toLowerCase(),
    )
    const release = await buildBurnReleaseArgs(deps, args)
    expect(release.withdrawalId).toBe(withdraw.withdrawalId)

    await sendRecover(
      await buildMultiStepRecoverCall({
        executor,
        portal: sandbox.oxideStack.l1Deployment.tokenPortal,
        chainId: BigInt(foundry.id),
        release,
        recoverySalt: Fr.ZERO.toString() as Hex,
        account: recipient.address,
        sign: (digest) => recipient.signMessage({ message: { raw: digest } }),
        recipient: target,
        deadline: (await publicClient.getBlock()).timestamp + 600n,
      }),
    )
    expect(await balance(target)).toBe(release.content.amount - release.content.proverTip)
    expect(await balance(recipient.address)).toBe(0n)
  },
  TIMEOUT,
)
