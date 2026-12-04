/**
 * A bridge that replaces its withdrawal executor strands no withdrawal burned before the change.
 * The account's rescan reads each burn's own executor and that executor's fee, and a burn releases
 * through the executor it named, which pays its fee to its own beneficiary. The earlier burn pays
 * the plain executor; the later one a stablecoin executor, whose payload is longer.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import { deployStablecoinWithdrawalExecutor } from "@obsidion/l1-contracts/deploy/index.js"
import { MockV3AggregatorAbi, MockV3AggregatorBytecode } from "@obsidion/l1-contracts/artifacts.js"
import { getAddress, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { L1_RPC_URL, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { fetchWithdrawalIds } from "../../src/oxide/withdrawal/burnWithdrawals.js"
import { buildWithdrawFinalizationCall } from "../../src/oxide/withdrawal/withdrawFinalizationCall.js"
import { readWithdrawalExecutor } from "../../src/oxide/withdrawal/withdrawalExecutor.js"
import { createWithdrawEventSource } from "../../src/services/withdrawal/withdrawEventSource.js"
import type { WithdrawalOptions } from "../../src/services/withdrawal/plainWithdrawal.js"
import { TIMEOUT } from "../utils/index.js"
import { finalizePaylinkWithdrawal } from "../utils/paylink/finalizePaylinkWithdrawal.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { HARNESS_FEE_BENEFICIARY, HARNESS_WITHDRAWAL_FEE } from "../utils/tee/oxidePortalHarness.js"

const SWAPPED_FEE = 2n * HARNESS_WITHDRAWAL_FEE
const SWAPPED_BENEFICIARY = `0x${"bee".padStart(40, "0")}` as Address
const AMOUNT = 2n * 10n ** 18n

describe("a bridge that replaces its withdrawal executor", () => {
  let sandbox: OxideTokenSandbox
  let original: Address
  let swapped: Address
  let before: { txHash: Hex; recipient: Address }
  let after: { txHash: Hex; recipient: Address }

  const burn = async (withdrawal: WithdrawalOptions) => {
    const recipient = privateKeyToAccount(generatePrivateKey()).address
    const exit = await sandbox.tokenService.exitToL1Private(
      EthAddress.fromString(recipient),
      AMOUNT.toString(),
      {
        withdrawal,
        userAccount: sandbox.accounts[0]!,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    return { txHash: (await exit.txPromise).txHash as Hex, recipient }
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox()
    original = getAddress(sandbox.oxideStack.l1Deployment.plainWithdrawalExecutor)
    before = await burn({ ...sandbox.withdrawal, stablecoin: undefined })

    // The bridge deploys a stablecoin executor with another fee and beneficiary and lists it.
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
    const executor = await deployStablecoinWithdrawalExecutor(
      l1,
      EthAddress.fromString(sandbox.oxideStack.l1Deployment.tokenPortal),
      SWAPPED_FEE,
      EthAddress.fromString(SWAPPED_BENEFICIARY),
      priceFeed,
    )
    swapped = getAddress(executor.toString())
    after = await burn({
      ...sandbox.withdrawal,
      tuple: { ...sandbox.withdrawal.tuple!, stablecoinWithdrawalExecutor: swapped },
    })
  }, TIMEOUT)

  it(
    "rescans each burn with its own executor and fee",
    async () => {
      const source = createWithdrawEventSource({
        wallet: sandbox.wallet,
        portal: sandbox.portalDomain,
        accountAddress: sandbox.accounts[0]!.getAddress().toString(),
        readExecutor: (address) =>
          readWithdrawalExecutor(sandbox.oxideStack.publicClient, address, "plain"),
      })
      const events = await source.listWithdrawals(1, (await source.headBlock()) + 1)
      const of = (txHash: Hex) => events.find((event) => event.txHash === txHash)
      const [attested] = await fetchWithdrawalIds(
        sandbox.node,
        TxHash.fromString(before.txHash),
        sandbox.oxideStack.l1Deployment.l2Token,
      )
      // The id a finalizer keys the release on.
      expect(of(before.txHash)?.withdrawalId).toBe(attested?.withdrawalId.toString())
      expect(of(before.txHash)).toMatchObject({
        executor: original,
        withdrawalFee: HARNESS_WITHDRAWAL_FEE,
        l1Recipient: before.recipient,
      })
      expect(of(after.txHash)).toMatchObject({
        executor: swapped,
        withdrawalFee: SWAPPED_FEE,
        l1Recipient: after.recipient,
      })
    },
    TIMEOUT,
  )

  it(
    "refuses to release an earlier burn through the executor the bridge lists now",
    async () => {
      await expect(
        buildWithdrawFinalizationCall(
          {
            node: sandbox.node,
            wallet: sandbox.wallet,
            signer: sandbox.teeSigner,
            portal: sandbox.portalDomain,
            executor: swapped,
            l1: sandbox.oxideStack.publicClient,
          },
          {
            burnTxHash: before.txHash,
            owner: sandbox.accounts[0]!.getAddress(),
            tipRecipient: SWAPPED_BENEFICIARY,
          },
        ),
      ).rejects.toThrow(/does not withdraw through executor/)
    },
    TIMEOUT,
  )

  it(
    "releases each burn through its own executor, which pays its own fee to its own beneficiary",
    async () => {
      const owner = sandbox.accounts[0]!.getAddress()
      await finalizePaylinkWithdrawal(
        sandbox,
        before.txHash,
        owner,
        before.recipient,
        AMOUNT - HARNESS_WITHDRAWAL_FEE - WITHDRAW_RELAYER_TIP,
        sandbox.wallet,
        { address: original, fee: HARNESS_WITHDRAWAL_FEE, beneficiary: HARNESS_FEE_BENEFICIARY },
      )
      await finalizePaylinkWithdrawal(
        sandbox,
        after.txHash,
        owner,
        after.recipient,
        AMOUNT - SWAPPED_FEE - WITHDRAW_RELAYER_TIP,
        sandbox.wallet,
        { address: swapped, fee: SWAPPED_FEE, beneficiary: SWAPPED_BENEFICIARY },
      )
    },
    TIMEOUT,
  )
})
