/**
 * A stablecoin payout that no relayer releases is recovered by its recovery account: it signs the
 * executor's `recover` over the burn's own release arguments, and the executor pays the payout to
 * an address the account picks. No relayer watches the harness portal. A DAI payout's recovery
 * account is its recipient. The release arguments come from the owner's recovery events, or from
 * the finalization request the burn reported, which needs no wallet: a link's burn has only that.
 */
import { beforeAll, expect, it } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import {
  deployStablecoinWithdrawalExecutor,
  MintableTokenAbi,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
} from "@oxide/l1-contracts"
import { getAddress, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { L1_RPC_URL } from "@obsidion/core/constants"
import {
  buildBurnReleaseArgs,
  buildWithdrawFinalizationCall,
  WithdrawFinalizationError,
} from "../../src/oxide/withdrawal/withdrawFinalizationCall.js"
import { buildStablecoinWithdrawalRecoverCall } from "../../src/oxide/withdrawal/stablecoinWithdrawalRecovery.js"
import { L1WithdrawalFinalizationReader } from "../../src/oxide/withdrawal/withdrawalFinalization.js"
import { sendEmptyTx } from "../../src/utils/helper.js"
import { TIMEOUT } from "../utils/index.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { HARNESS_FEE_BENEFICIARY, HARNESS_WITHDRAWAL_FEE } from "../utils/tee/oxidePortalHarness.js"

const AMOUNT = 2n * 10n ** 18n
/** No relayer runs here, so the request's target is never called. */
const UNUSED_SUBSIDY = `0x${"5b".repeat(20)}`

let sandbox: OxideTokenSandbox
let executor: Address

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

const stablecoinTuple = () => ({
  ...sandbox.withdrawal.tuple!,
  stablecoinWithdrawalExecutor: executor,
  stablecoinWithdrawalSubsidy: UNUSED_SUBSIDY,
})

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

beforeAll(async () => {
  sandbox = await setupOxideTokenSandbox()
  const l1 = createExtendedL1Client(
    [process.env.SANDBOX_L1_RPC_URL || L1_RPC_URL.LOCAL],
    sandbox.oxideStack.relayerPrivateKey,
    foundry,
  )
  const { address: priceFeed } = await deployL1Contract(
    l1,
    MockV3AggregatorAbi,
    MockV3AggregatorBytecode,
    [8, 3000_00000000n],
  )
  executor = getAddress(
    (
      await deployStablecoinWithdrawalExecutor(
        l1,
        EthAddress.fromString(sandbox.oxideStack.l1Deployment.tokenPortal),
        HARNESS_WITHDRAWAL_FEE,
        EthAddress.fromString(HARNESS_FEE_BENEFICIARY),
        priceFeed,
      )
    ).toString(),
  )
}, TIMEOUT)

it(
  "recovers a stablecoin payout to the address its recovery account signs for",
  async () => {
    const recipient = privateKeyToAccount(generatePrivateKey())
    const target = privateKeyToAccount(generatePrivateKey()).address
    const owner = sandbox.accounts[0]!
    const exit = await sandbox.tokenService.exitToL1Private(
      EthAddress.fromString(recipient.address),
      AMOUNT.toString(),
      {
        withdrawal: {
          ...sandbox.withdrawal,
          tuple: stablecoinTuple(),
          stablecoin: { route: "DAI" },
        },
        userAccount: owner,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    const burnTxHash = (await exit.txPromise).txHash as Hex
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
      await buildStablecoinWithdrawalRecoverCall({
        executor,
        chainId: BigInt(foundry.id),
        release,
        recoverySalt: Fr.ZERO.toString() as Hex,
        account: recipient.address,
        sign: (digest) => recipient.signMessage({ message: { raw: digest } }),
        recipient: target,
        deadline: (await publicClient.getBlock()).timestamp + 600n,
      }),
    )

    const recovered = release.content.amount - release.content.proverTip - HARNESS_WITHDRAWAL_FEE
    expect(await balance(target)).toBe(recovered)
    expect(await balance(recipient.address)).toBe(0n)
    const reader = new L1WithdrawalFinalizationReader(publicClient, {
      portal: sandbox.oxideStack.l1Deployment.tokenPortal as Hex,
    })
    expect(await reader.recoveryIn(hash, executor, release.withdrawalId)).toEqual({
      recipient: target,
      amount: recovered,
    })
  },
  TIMEOUT,
)

it(
  "releases and recovers a payout from the finalization request its burn reported, with no wallet",
  async () => {
    const recipient = privateKeyToAccount(generatePrivateKey()).address
    // A swapped payout's recovery account and salt, as a link claim commits to them.
    const recovery = privateKeyToAccount(generatePrivateKey())
    const salt = Fr.random()
    const target = privateKeyToAccount(generatePrivateKey()).address
    const owner = sandbox.accounts[0]!
    let requests: readonly Hex[] | undefined
    const exit = await sandbox.tokenService.exitToL1Private(
      EthAddress.fromString(recipient),
      AMOUNT.toString(),
      {
        withdrawal: {
          ...sandbox.withdrawal,
          tuple: stablecoinTuple(),
          stablecoin: {
            route: "DAI",
            minOut: 0n,
            recovery: { account: recovery.address, salt },
            nonce: Fr.random().toString() as Hex,
          },
        },
        userAccount: owner,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
        sendOptions: {
          ...(await sandbox.wallet.getDefaultSendOptions(owner.getAddress())),
          onTxHash: async (_hash: string, tx: { finalizationRequests?: readonly Hex[] }) => {
            requests = tx.finalizationRequests
          },
        } as never,
      },
    )
    const burnTxHash = (await exit.txPromise).txHash as Hex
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
      await buildStablecoinWithdrawalRecoverCall({
        executor,
        chainId: BigInt(foundry.id),
        release,
        recoverySalt: salt.toString() as Hex,
        account: recovery.address,
        sign: (digest) => recovery.signMessage({ message: { raw: digest } }),
        recipient: target,
        deadline: (await publicClient.getBlock()).timestamp + 600n,
      }),
    )
    expect(await balance(target)).toBe(
      release.content.amount - release.content.proverTip - HARNESS_WITHDRAWAL_FEE,
    )
    expect(await balance(recipient)).toBe(0n)
  },
  TIMEOUT,
)
