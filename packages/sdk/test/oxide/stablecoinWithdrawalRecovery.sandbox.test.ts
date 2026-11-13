/**
 * A stablecoin payout that no relayer releases is recovered by its recovery account: it signs the
 * executor's `recover` over the burn's own release arguments, and the executor pays the payout to
 * an address the account picks. No relayer watches the harness portal. A DAI payout's recovery
 * account is its recipient.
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
          tuple: {
            ...sandbox.withdrawal.tuple!,
            stablecoinWithdrawalExecutor: executor,
            stablecoinWithdrawalSubsidy: UNUSED_SUBSIDY,
          },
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

    let release: Awaited<ReturnType<typeof buildBurnReleaseArgs>> | undefined
    for (let attempt = 0; attempt < 24 && !release; attempt++) {
      try {
        release = await buildBurnReleaseArgs(
          {
            node: sandbox.node,
            wallet: sandbox.wallet,
            signer: sandbox.teeSigner,
            portal: sandbox.portalDomain,
            executor,
            l1: publicClient,
          },
          { burnTxHash, owner: owner.getAddress(), tipRecipient: target },
        )
      } catch (error) {
        if (!(error instanceof WithdrawFinalizationError) || error.reason !== "not-yet-finalizable")
          throw error
        await sendEmptyTx(sandbox.wallet, owner, sandbox.sponsoredFeePaymentMethod)
      }
    }
    if (!release) throw new Error("the burn did not become releasable after 24 blocks")

    const call = await buildStablecoinWithdrawalRecoverCall({
      executor,
      chainId: BigInt(foundry.id),
      release,
      recoverySalt: Fr.ZERO.toString() as Hex,
      account: recipient.address,
      sign: (digest) => recipient.signMessage({ message: { raw: digest } }),
      recipient: target,
      deadline: (await publicClient.getBlock()).timestamp + 600n,
    })
    const sender = createExtendedL1Client(
      [process.env.SANDBOX_L1_RPC_URL || L1_RPC_URL.LOCAL],
      sandbox.oxideStack.relayerPrivateKey,
      foundry,
    )
    const hash = await sender.sendTransaction(call)
    expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success")

    const balance = (holder: Address) =>
      publicClient.readContract({
        address: sandbox.oxideStack.l1Deployment.testToken,
        abi: MintableTokenAbi,
        functionName: "balanceOf",
        args: [holder],
      })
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
