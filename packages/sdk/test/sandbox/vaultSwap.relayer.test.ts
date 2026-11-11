/**
 * Spike (Phase 6): a swap from one vault to another in one burn, through the running relayer.
 * Requires `pnpm sandbox:up --no-ticker` with the `svdai` and `svdai2` mock vaults.
 * Run: pnpm --dir packages/sdk exec vitest run -c vitest.relayer.config.ts test/sandbox/vaultSwap.relayer.test.ts
 */
import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { DA_GAS_PER_FIELD } from "@aztec-labs/constants"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import {
  oxideManifestEntries,
  pinnedHoldings,
  pinnedOxideDeployment,
  type ExecutorHolding,
} from "@obsidion/core/oxide"
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  erc20Abi,
  fallback,
  http,
  keccak256,
  maxUint256,
  parseAbi,
  parseEther,
  toBytes,
} from "viem"
import type { Address, Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  EcdsaK256AlphaAuthProvider,
  HOLDING_ADAPTERS,
  TokenService,
  buildBurnReleaseArgs,
  buildMove,
  buildMultiStepRecoverCall,
  buildVaultSwap,
  encodeWithdrawalMemo,
  hasClaimFpcSubscription,
  isWithdrawalSpent,
  loadTeeSigner,
  quoteMove,
  readHoldingRoute,
  readMultiStepRecovery,
} from "../../src/index.js"
import type { HoldingRoute } from "../../src/index.js"
import { quoteVaultSwap } from "../../src/oxide/holdings/vaultSwapQuote.js"
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"
import { advanceChain, setupTest, waitForBridgeMessage } from "../utils/index.js"
import { fundOxideDeposit } from "../utils/relayer/oxideDeposit.js"
import {
  setupClaimFPC,
  makeTestClaimFpcConfig,
  openRailSpec,
  fixtureRail,
  TEST_RAIL_REGISTERED,
  makeNameClaimWitness,
  nameClaimGate,
} from "../utils/claimFpc/claimFpcFixture.js"
import { shareStackTokenImmutables } from "../utils/oxide/oxideTokenSandbox.js"

const MOVED = 20n * 10n ** 18n
/** How long a blocked swap is watched after its epoch is proven: past two relayer retries. */
const BLOCKED_WATCH_MS = 150_000
const L1_RPC_URL = process.env.L1_RPC_URL ?? "http://localhost:8545"
/** Anvil account 0, which deploys and owns the mock vaults. */
const OWNER = privateKeyToAccount(
  (process.env.L1_PRIVATE_KEY ??
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80") as Hex,
)
const knobs = parseAbi([
  "function setDepositCap(uint256 assets)",
  "function setLiquidity(uint256 assets)",
])

const l1 = createPublicClient({ chain: foundry, transport: fallback([http(L1_RPC_URL)]) })
const anvil = createTestClient({ chain: foundry, mode: "anvil", transport: http(L1_RPC_URL) })
const ownerClient = createWalletClient({
  chain: foundry,
  account: OWNER,
  transport: http(L1_RPC_URL),
})

async function sandboxVaults(): Promise<ExecutorHolding[]> {
  const url = process.env.OXIDE_MANIFEST_URL ?? "http://localhost:8083/oxide/sandbox.json"
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Sandbox manifest ${url}: HTTP ${response.status}`)
  const manifest: unknown = await response.json()
  const entries = oxideManifestEntries(manifest) as { portal: string }[]
  const pinned = pinnedOxideDeployment(manifest, {
    portal: process.env.OXIDE_PORTAL ?? entries.at(-1)!.portal,
  })
  return pinnedHoldings(pinned).holdings.filter((h): h is ExecutorHolding => h.rail === "executor")
}

const vaults = await sandboxVaults()
const vaultA = vaults.find((h) => h.id.includes("-svdai-"))
const vaultB = vaults.find((h) => h.id.includes("-svdai2-"))
if (!vaultA || !vaultB) throw new Error(`needs svdai and svdai2, got ${vaults.map((h) => h.id)}`)

const knob = async (vault: Address, functionName: "setDepositCap" | "setLiquidity", v: bigint) => {
  const hash = await ownerClient.writeContract({
    address: vault,
    abi: knobs,
    functionName,
    args: [v],
  })
  const receipt = await l1.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error(`${functionName} reverted`)
}

it("swaps svdai shares into svdai2 in one burn, and holds a blocked swap unspent", async () => {
  const [routeA, routeB] = (await Promise.all(
    [vaultA, vaultB].map((h) => readHoldingRoute(l1, HOLDING_ADAPTERS, h)),
  )) as [HoldingRoute, HoldingRoute]
  shareStackTokenImmutables(l1, vaultA.base.tuple, vaultA.held.tuple, vaultB.held.tuple)
  const { wallet, node, accounts, sponsoredFeePaymentMethod } = await setupTest()
  try {
    const fixture = await setupClaimFPC(
      wallet,
      accounts[0]!,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 10 })]),
    )
    const rail = fixtureRail(fixture, TEST_RAIL_REGISTERED)
    const account = await wallet.createObsidionAccount(
      Fr.random(),
      new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
    )
    const { witness } = await makeNameClaimWitness(
      account.getAddress(),
      toBytes(keccak256(toBytes(account.getAddress().toString()))),
      generatePrivateKey(),
    )
    const sponsor = async (): Promise<ClaimSponsorContext> => {
      const base = {
        fpcAddress: fixture.fpcAddress,
        fpcArtifact: fixture.fpcArtifact,
        railId: rail.railId,
        gate: rail.gate,
        policy: rail.policy,
      }
      const subscribed = await hasClaimFpcSubscription(
        wallet,
        fixture.fpcAddress,
        fixture.fpcArtifact,
        account.getAddress(),
        rail.railId,
      )
      return subscribed ? base : { ...base, subscribe: { gate: nameClaimGate(witness) } }
    }
    type Tuple = typeof vaultA.base.tuple
    const signers = new Map<string, Awaited<ReturnType<typeof loadTeeSigner>>>()
    const signer = async (tuple: Tuple) => {
      const key = tuple.portal.toLowerCase()
      if (!signers.has(key)) {
        signers.set(
          key,
          await loadTeeSigner(
            tuple.enclaveUrl,
            tuple.portal as Hex,
            l1 as unknown as Parameters<typeof loadTeeSigner>[2],
          ),
        )
      }
      return signers.get(key)!
    }
    const tokenService = async (tuple: Tuple) =>
      TokenService.create(
        wallet,
        account,
        AztecAddress.fromStringUnsafe(tuple.l2Token),
        await signer(tuple),
      )
    const base = await tokenService(vaultA.base.tuple)
    const heldA = await tokenService(vaultA.held.tuple)
    const heldB = await tokenService(vaultB.held.tuple)
    const recoveryKey = privateKeyToAccount(generatePrivateKey())
    const executor = routeA.deployment.executor
    const eth = { chainId: BigInt(await l1.getChainId()) }
    const l1Balance = (token: Address, holder: Address) =>
      l1.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] })

    const funded = await fundOxideDeposit(account.getAddress().toString(), 2n * MOVED)
    await base.claimSweptDeposit({
      inboxIndex: BigInt(funded.leafIndex),
      amount: BigInt(funded.amount),
      recipient: account.getAddress(),
      sharedSecretSalt: Fr.fromString(funded.messageSecret),
    })

    const burnGas = async (txHash: string) => {
      const hash = TxHash.fromString(txHash)
      const receipt = await node.getTxReceipt(hash)
      const block = await node.getBlock(BlockNumber(Number(receipt.blockNumber)))
      const fees = block!.header.globalVariables.gasFees
      const effect = (await node.getTxEffect(hash))!.data
      const da = BigInt(effect.getNumBlobFields() * DA_GAS_PER_FIELD)
      const l2 = (BigInt(receipt.transactionFee!) - da * fees.feePerDaGas) / fees.feePerL2Gas
      return { l2, da }
    }

    const commitment = async () => {
      const secret = Fr.random()
      const hex = (await computeRecipientCommitment(secret, account.getAddress())).toString() as Hex
      return { secret, recipientCommitment: hex }
    }

    const burn = async (
      service: TokenService,
      sourceTuple: Tuple,
      amount: bigint,
      operation: Parameters<TokenService["exitToL1PrivateSponsored"]>[3]["withdrawal"]["multiStep"],
    ) =>
      service.exitToL1PrivateSponsored(
        EthAddress.fromString(executor),
        amount.toString(),
        await sponsor(),
        {
          userAccount: account,
          useRawAmount: true,
          proverTip: 0n,
          withdrawal: { tuple: sourceTuple, l1, multiStep: operation },
        },
      )

    const waitDeposit = (
      portal: string,
      recipientCommitment: Hex,
      fromBlock: bigint,
      timeout = 480_000,
    ) =>
      vi.waitFor(
        async () => {
          await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
          const [log] = await l1.getContractEvents({
            address: portal as Address,
            abi: OxidePortalAbi,
            eventName: "Deposit",
            args: { recipientCommitment },
            fromBlock,
          })
          if (!log) throw new Error("no deposit yet")
          return log
        },
        { timeout, interval: 10_000 },
      )

    /** DAI into vault A, through the move-in route the wallet runs today. */
    const moveIn = async (amount: bigint) => {
      const recoveryMemo = encodeWithdrawalMemo({
        vaultMove: { nonce: Fr.random().toString() as Hex },
      })
      const quoted = await quoteMove(l1, routeA, { direction: "in", amount, eth, recoveryMemo })
      const { secret, recipientCommitment } = await commitment()
      const { operation } = buildMove(routeA, {
        direction: "in",
        minOut: quoted.minOut,
        conversionMinOut: quoted.conversionMinOut,
        recipientCommitment,
        from: account.getAddress(),
        amount,
        proverTip: 0n,
        relayerTip: quoted.relayerTip,
        recovery: { salt: Fr.random(), account: recoveryKey.address },
        recoveryMemo,
      })
      const fromBlock = await l1.getBlockNumber()
      await burn(base, vaultA.base.tuple, amount, { operation, executor: vaultA.executor })
      const deposit = await waitDeposit(vaultA.held.portal, recipientCommitment, fromBlock)
      await waitForBridgeMessage(node, Fr.fromHexString(deposit.args.key!))
      await heldA.claimSweptDeposit({
        inboxIndex: deposit.args.index!,
        amount: deposit.args.amount!,
        recipient: account.getAddress(),
        sharedSecretSalt: secret,
      })
      return deposit.args.amount!
    }

    /** Quotes and builds a swap of `amount` of A's shares into B, ready to burn. */
    const prepareVaultSwap = async (amount: bigint) => {
      const quoted = await quoteVaultSwap(l1, routeA, routeB, { amount, eth })
      const { secret, recipientCommitment } = await commitment()
      const salt = Fr.random()
      const built = buildVaultSwap(routeA, routeB, {
        ...quoted,
        recipientCommitment,
        from: account.getAddress(),
        amount,
        proverTip: 0n,
        relayerTip: quoted.relayerTip,
        recovery: { salt, account: recoveryKey.address },
        recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: Fr.random().toString() as Hex } }),
      })
      return { quoted, built, secret, recipientCommitment, salt }
    }

    const releaseArgs = async (txHash: string) => {
      await heldA.getTokenContract()
      const portal = await new OxidePortalContract(
        l1 as unknown as ConstructorParameters<typeof OxidePortalContract>[0],
        vaultA.held.portal as Address,
      ).getPortalDomain()
      return buildBurnReleaseArgs(
        {
          node,
          wallet,
          signer: await signer(vaultA.held.tuple),
          portal,
          executor,
          l1: l1 as never,
        },
        {
          burnTxHash: txHash as Hex,
          owner: account.getAddress(),
          tipRecipient: recoveryKey.address,
        },
      )
    }

    /** Waits until the burn's epoch is proven, then watches it stay unreleased. */
    const watchBlocked = async (txHash: string, recipientCommitment: Hex, fromBlock: bigint) => {
      const args = await vi.waitFor(
        async () => {
          await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
          return releaseArgs(txHash)
        },
        { timeout: 480_000, interval: 10_000 },
      )
      const provenAt = Date.now()
      while (Date.now() - provenAt < BLOCKED_WATCH_MS) {
        await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
        await new Promise((r) => setTimeout(r, 10_000))
      }
      const deposits = await l1.getContractEvents({
        address: vaultB.held.portal as Address,
        abi: OxidePortalAbi,
        eventName: "Deposit",
        args: { recipientCommitment },
        fromBlock,
      })
      const spent = await isWithdrawalSpent(l1, vaultA.held.portal as Hex, args.withdrawalId)
      return { args, deposits: deposits.length, spent }
    }

    // 1. DAI into vault A.
    const shares = await moveIn(MOVED)
    expect(await heldA.getBalance()).toBe(shares)

    // 2. All of A's shares into B, in one burn.
    const sw = await prepareVaultSwap(shares)
    console.log(
      `swap quote: amount ${sw.quoted.amount}, tip ${sw.quoted.relayerTip}, ` +
        `redeemMinOut ${sw.quoted.redeemMinOut}, minOut ${sw.quoted.minOut}, ` +
        `expectedOut ${sw.quoted.expectedOut}, gasUsed ${sw.quoted.gasUsed} (route ${sw.quoted.routeGas}), ` +
        `steps ${sw.built.calls.map((c) => c.call).join(",")}, chunks ${sw.built.recoveryChunks}`,
    )
    const fromBlock = await l1.getBlockNumber()
    const started = Date.now()
    const vaultSwapped = await burn(heldA, vaultA.held.tuple, shares, {
      operation: sw.built.operation,
      executor: vaultA.executor,
    })
    const burnedAt = Date.now()
    const deposit = await waitDeposit(vaultB.held.portal, sw.recipientCommitment, fromBlock)
    const releasedAt = Date.now()
    const release = await l1.getTransactionReceipt({ hash: deposit.transactionHash })
    await waitForBridgeMessage(node, Fr.fromHexString(deposit.args.key!))
    await heldB.claimSweptDeposit({
      inboxIndex: deposit.args.index!,
      amount: deposit.args.amount!,
      recipient: account.getAddress(),
      sharedSecretSalt: sw.secret,
    })
    const claimedAt = Date.now()
    const gas = await burnGas(vaultSwapped.txHash)
    console.log(
      `swap: burn ${vaultSwapped.txHash} L2 gas ${gas.l2}, DA gas ${gas.da}; release ${deposit.transactionHash} ` +
        `gas ${release.gasUsed}, quoted ${sw.quoted.gasUsed}; deposited ${deposit.args.amount} svDAI2 ` +
        `(minOut ${sw.quoted.minOut}); burn ${burnedAt - started} ms, release +${
          releasedAt - burnedAt
        } ms, ` +
        `claim +${claimedAt - releasedAt} ms, total ${claimedAt - started} ms`,
    )
    expect(deposit.args.amount!).toBeGreaterThanOrEqual(sw.quoted.minOut)
    expect(await heldA.getBalance()).toBe(0n)
    expect(await heldB.getBalance()).toBe(deposit.args.amount!)
    expect(await l1Balance(routeA.deployment.held.token, executor)).toBe(0n)
    expect(await l1Balance(routeB.deployment.held.token, executor)).toBe(0n)

    // 3. Blocks: more shares of A, half each for B at its cap and A with no free liquidity.
    const more = await moveIn(MOVED)
    const half = more / 2n

    const capped = await prepareVaultSwap(half)
    await knob(routeB.deployment.held.token, "setDepositCap", 1n)
    const cappedFrom = await l1.getBlockNumber()
    const cappedBurn = await burn(heldA, vaultA.held.tuple, half, {
      operation: capped.built.operation,
      executor: vaultA.executor,
    })
    const cap = await watchBlocked(cappedBurn.txHash, capped.recipientCommitment, cappedFrom)
    console.log(
      `blocked at B's cap: burn ${cappedBurn.txHash}, withdrawal ${cap.args.withdrawalId}, ` +
        `deposits ${cap.deposits}, spent ${cap.spent}`,
    )
    expect(cap.deposits).toBe(0)
    expect(cap.spent).toBe(false)
    // Lifted, the relayer's next retry releases it.
    await knob(routeB.deployment.held.token, "setDepositCap", maxUint256)
    const liftedAt = Date.now()
    const unblocked = await waitDeposit(
      vaultB.held.portal,
      capped.recipientCommitment,
      cappedFrom,
      900_000,
    )
    console.log(
      `cap lifted: released ${unblocked.transactionHash} after ${Date.now() - liftedAt} ms`,
    )

    const dry = await prepareVaultSwap(more - half)
    await knob(routeA.deployment.held.token, "setLiquidity", 0n)
    const dryFrom = await l1.getBlockNumber()
    const dryBurn = await burn(heldA, vaultA.held.tuple, more - half, {
      operation: dry.built.operation,
      executor: vaultA.executor,
    })
    const dried = await watchBlocked(dryBurn.txHash, dry.recipientCommitment, dryFrom)
    console.log(
      `blocked by A's liquidity: burn ${dryBurn.txHash}, withdrawal ${dried.args.withdrawalId}, ` +
        `deposits ${dried.deposits}, spent ${dried.spent}`,
    )
    expect(dried.deposits).toBe(0)
    expect(dried.spent).toBe(false)

    // Recovered: the executor pays A's shares, all of the burn, to who the recovery key signs for.
    await anvil.setBalance({ address: recoveryKey.address, value: parseEther("1") })
    const block = await l1.getBlock({ blockTag: "latest" })
    const call = await buildMultiStepRecoverCall({
      executor,
      portal: vaultA.held.portal as Address,
      chainId: eth.chainId,
      release: dried.args,
      recoverySalt: dry.salt.toString() as Hex,
      account: recoveryKey.address,
      sign: (digest) => recoveryKey.signMessage({ message: { raw: digest } }),
      recipient: recoveryKey.address,
      deadline: block.timestamp + 3600n,
    })
    const recoverHash = await createWalletClient({
      chain: foundry,
      account: recoveryKey,
      transport: http(L1_RPC_URL),
    }).sendTransaction(call)
    const recoverReceipt = await l1.waitForTransactionReceipt({ hash: recoverHash })
    const recovered = await readMultiStepRecovery(l1, {
      executor,
      withdrawalId: dried.args.withdrawalId,
      from: recoverReceipt.blockNumber,
      to: recoverReceipt.blockNumber,
    })
    console.log(
      `recovered: tx ${recoverHash}, gas ${recoverReceipt.gasUsed}, paid ${recovered?.amount} ` +
        `of token ${routeA.deployment.held.token} to ${recovered?.recipient}`,
    )
    expect(recovered?.amount).toBe(more - half)
    expect(await l1Balance(routeA.deployment.held.token, recoveryKey.address)).toBe(more - half)
    await knob(routeA.deployment.held.token, "setLiquidity", maxUint256)
  } finally {
    await wallet.stop()
    await knob(routeB.deployment.held.token, "setDepositCap", maxUint256)
    await knob(routeA.deployment.held.token, "setLiquidity", maxUint256)
  }
}, 3_600_000)
