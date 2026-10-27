/**
 * A private withdrawal that funds a HyperCore account: the burn pays a counterfactual CCTPBridgeEscrow, the
 * release funds it, and its run swaps the DAI to USDC and burns it through CCTP to HyperEVM with the HyperCore
 * forward hook. The sandbox's token messenger is a mock that records the burn. A rescan reads the escrow args
 * back off the burn's encrypted memo.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import {
  MintableTokenAbi,
  MintableTokenBytecode,
  MockCurve3PoolAbi,
  MockCurve3PoolBytecode,
  MockTokenMessengerV2Abi,
  MockTokenMessengerV2Bytecode,
  deployCctpBridgeEscrowFactory,
} from "@oxide/l1-contracts"
import { buildCctpBridgeOnWithdraw } from "@oxide/oxide-client/withdraw_escrows/cctp_bridge.js"
import { getAddress, pad, type Address, type Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { L1_RPC_URL, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  CCTP_HYPEREVM_DOMAIN,
  CctpBridgeRoute,
  CctpFinality,
  buildCctpEscrowRunCall,
} from "../../src/oxide/cctpBridge.js"
import { readWithdrawalExecutor } from "../../src/oxide/withdrawalExecutor.js"
import { createWithdrawEventSource } from "../../src/services/withdrawEventSource.js"
import { TIMEOUT } from "../utils/index.js"
import { finalizePaylinkWithdrawal } from "../utils/finalizePaylinkWithdrawal.js"
import { setupOxideTokenSandbox, type OxideTokenSandbox } from "../utils/oxideTokenSandbox.js"
import { HARNESS_WITHDRAWAL_FEE } from "../utils/tee/oxidePortalHarness.js"

const DAI = 10n ** 18n
const AMOUNT = 50n * DAI
const ESCROW_TIP = 2n * DAI
const MAX_FEE = 100_000n
/** 0.995 USDC per DAI, above the escrow's 1% swap floor. */
const USDC_RATE = 995_000n
const FORWARDER = "0x00000000000000000000000000000000000cc7f0" as Address

/** The CCTPBridgeEscrow's HyperCore hook: magic, version 0, 24 bytes of data, the account, the spot dex. */
function hyperCoreHook(account: Address): Hex {
  const magic = Buffer.from("cctp-forward").toString("hex").padEnd(48, "0")
  return `0x${magic}00000000${(24).toString(16).padStart(8, "0")}${account
    .slice(2)
    .toLowerCase()}ffffffff`
}

describe("a withdrawal that funds a HyperCore account through CCTP", () => {
  let sandbox: OxideTokenSandbox
  let factory: Address
  let tokenMessenger: Address
  let usdc: Address
  const account = privateKeyToAccount(generatePrivateKey()).address

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox()
    const l1 = createExtendedL1Client(
      [process.env.SANDBOX_L1_RPC_URL || L1_RPC_URL.LOCAL],
      sandbox.oxideStack.relayerPrivateKey,
      foundry,
    )
    const { publicClient, l1Deployment } = sandbox.oxideStack
    const wait = async (hash: Hex) => {
      const receipt = await publicClient.waitForTransactionReceipt({ hash })
      if (receipt.status !== "success") throw new Error(`setup tx ${hash} reverted`)
    }
    const deploy = async (abi: never, bytecode: Hex, args: unknown[] = []) =>
      getAddress((await deployL1Contract(l1, abi, bytecode, args as never)).address.toString())
    usdc = await deploy(MintableTokenAbi as never, MintableTokenBytecode, ["Mock USDC", "mUSDC", 6])
    const threePool = await deploy(MockCurve3PoolAbi as never, MockCurve3PoolBytecode)
    tokenMessenger = await deploy(MockTokenMessengerV2Abi as never, MockTokenMessengerV2Bytecode)
    await wait(
      await l1.writeContract({
        address: usdc,
        abi: MintableTokenAbi,
        functionName: "mint",
        args: [threePool, 1_000_000n * 10n ** 6n],
      }),
    )
    await wait(
      await l1.writeContract({
        address: threePool,
        abi: MockCurve3PoolAbi,
        functionName: "setCoins",
        args: [l1Deployment.testToken, usdc, usdc],
      }),
    )
    await wait(
      await l1.writeContract({
        address: threePool,
        abi: MockCurve3PoolAbi,
        functionName: "setRate",
        args: [usdc, USDC_RATE],
      }),
    )
    factory = getAddress(
      await deployCctpBridgeEscrowFactory(l1, publicClient as never, {
        dai: l1Deployment.testToken,
        usdc,
        threePool,
        tokenMessenger,
        hyperEvmCctpForwarder: FORWARDER,
      }),
    )
  }, TIMEOUT)

  it(
    "burns to the escrow, releases into it, and runs it into a HyperCore burn",
    async () => {
      const owner = sandbox.accounts[0]!
      const tuple = sandbox.withdrawal.tuple!
      const executor = {
        address: EthAddress.fromString(tuple.plainWithdrawalExecutor!),
        fee: HARNESS_WITHDRAWAL_FEE,
      }
      // The sdk registers the broadcaster itself; the build only needs one to name its broadcast.
      const broadcaster = { methods: new Proxy({}, { get: () => () => ({}) }) } as never
      const built = buildCctpBridgeOnWithdraw({
        broadcaster,
        dai: EthAddress.fromString(tuple.token),
        from: owner.getAddress(),
        plainWithdrawalExecutor: executor,
        amount: AMOUNT,
        withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
        proverTip: 0n,
        recoveryAccount: EthAddress.fromString(privateKeyToAccount(generatePrivateKey()).address),
        relayerTip: ESCROW_TIP,
        portal: EthAddress.fromString(tuple.portal),
        cctpBridgeEscrowFactory: EthAddress.fromString(factory),
        destination: {
          name: "HyperCore",
          domain: CCTP_HYPEREVM_DOMAIN,
          route: CctpBridgeRoute.HyperCoreSpot,
          minReceived: 1_000_000n,
          deliveryFee: 0n,
        },
        recipient: EthAddress.fromString(account),
        minFinalityThreshold: CctpFinality.Fast,
        maxFee: MAX_FEE,
      })
      const escrow = getAddress(built.escrow.toString())

      const exit = await sandbox.tokenService.exitToL1Private(built.escrow, AMOUNT.toString(), {
        withdrawal: {
          ...sandbox.withdrawal,
          escrow: {
            escrow: built.escrow,
            userPayload:
              built.operation.kind === "withdraw" ? built.operation.userPayload : Buffer.alloc(0),
            l1Operation: built.l1Operation,
            cctp: { ...built.escrowArgs, factory },
            withdrawalFee: HARNESS_WITHDRAWAL_FEE,
          },
        },
        userAccount: owner,
        useRawAmount: true,
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      })
      const burnTxHash = (await exit.txPromise).txHash as Hex
      const funding = AMOUNT - HARNESS_WITHDRAWAL_FEE - WITHDRAW_RELAYER_TIP
      await finalizePaylinkWithdrawal(sandbox, burnTxHash, owner.getAddress(), escrow, funding)

      const { publicClient } = sandbox.oxideStack
      const l1 = createExtendedL1Client(
        [process.env.SANDBOX_L1_RPC_URL || L1_RPC_URL.LOCAL],
        sandbox.oxideStack.relayerPrivateKey,
        foundry,
      )
      const run = buildCctpEscrowRunCall(factory, built.escrowArgs)
      const receipt = await publicClient.waitForTransactionReceipt({
        hash: await l1.sendTransaction({ to: run.to, data: run.data }),
      })
      expect(receipt.status).toBe("success")

      const burn = await publicClient.readContract({
        address: tokenMessenger,
        abi: MockTokenMessengerV2Abi,
        functionName: "lastBurn",
      })
      expect(burn.amount).toBe(((funding - ESCROW_TIP) * USDC_RATE) / DAI)
      expect(burn.destinationDomain).toBe(CCTP_HYPEREVM_DOMAIN)
      expect(burn.mintRecipient).toBe(pad(FORWARDER).toLowerCase())
      expect(burn.destinationCaller).toBe(pad(FORWARDER).toLowerCase())
      expect(burn.maxFee).toBe(MAX_FEE)
      expect(burn.hookData).toBe(hyperCoreHook(account))
      expect(getAddress(burn.burnToken)).toBe(usdc)

      const source = createWithdrawEventSource({
        wallet: sandbox.wallet,
        portal: sandbox.portalDomain,
        accountAddress: owner.getAddress().toString(),
        readExecutor: (address) => readWithdrawalExecutor(publicClient, address, "plain"),
      })
      const events = await source.listWithdrawals(1, (await source.headBlock()) + 1)
      const rescanned = events.find((event) => event.txHash === burnTxHash)
      expect(rescanned?.l1Recipient).toBe(escrow)
      expect(rescanned?.cctp).toMatchObject({
        route: CctpBridgeRoute.HyperCoreSpot,
        recipient: account,
        maxFee: MAX_FEE,
        relayerTip: ESCROW_TIP,
        factory,
      })
    },
    TIMEOUT,
  )
})
