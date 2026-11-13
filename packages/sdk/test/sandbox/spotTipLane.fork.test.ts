/**
 * A sell of WETH releases with its relayer tip paid in DAI by a tip lane, and the same sell tipped
 * in WETH does not. Requires the mainnet-fork sandbox with WETH listed (`pnpm sandbox:up` with
 * `SANDBOX_L1_FORK_URL`), the mock TEE, and the relayer that checks profit
 * (`pnpm --dir packages/tooling/sandbox-env/oxide-relayer start:profit`).
 * Run: pnpm --dir packages/sdk test:fork test/sandbox/spotTipLane.fork.test.ts
 */
import { readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { isSpot, pinnedHoldings, pinnedOxideDeployment } from "@obsidion/core/oxide"
import type { ExecutorHolding, InvestPortal, SavingsPortal } from "@obsidion/core/oxide"
import { OperationExecutorAbi } from "@oxide/l1-contracts/artifacts.js"
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import { adapters } from "@oxide/l1-contracts/multi_step/index.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import {
  createPublicClient,
  decodeFunctionData,
  erc20Abi,
  fallback,
  getAddress,
  http,
  isAddressEqual,
  keccak256,
  parseEventLogs,
  toBytes,
} from "viem"
import type { Address, Hex } from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  EcdsaK256AlphaAuthProvider,
  HOLDING_ADAPTERS,
  PAR_TIP_TOKEN,
  SIMULATION_COMMITMENT,
  TokenService,
  assertRouteOnExecutor,
  buildMove,
  compileMove,
  encodeWithdrawalMemo,
  hasClaimFpcSubscription,
  loadTeeSigner,
  quoteMove,
  readAssetUsd,
  readHoldingRoute,
  routeTip,
  simulateExecutorRoute,
} from "../../src/index.js"
import type { HoldingRoute, MoveArgs, TipLane } from "../../src/index.js"
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"
import { quoteStep } from "../../src/oxide/holdings/conversion.js"
import { advanceChain, setupTest, waitForBridgeMessage } from "../utils/index.js"
import { fundOxideDeposit } from "../utils/relayer/oxideDeposit.js"
import {
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
} from "../utils/claimFpc/claimFpcFixture.js"
import { shareStackTokenImmutables } from "../utils/oxide/oxideTokenSandbox.js"

const WETH = getAddress("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2")
const UNISWAP_V3_FACTORY = getAddress("0x1F98431c8aD98523631AE4a59f267346ea31F984")
const FUNDED = 200n * 10n ** 18n
const ONE = 10n ** 18n
/** How long the relayer has to decide on the control sell: several of its 30 s retries. */
const CONTROL_WAIT_MS = 5 * 60_000
const RELAYER_STATE_DIR =
  process.env.RELAYER_WORKDIR ??
  fileURLToPath(new URL("../../../tooling/sandbox-env/oxide-relayer/runtime/", import.meta.url))

const l1 = createPublicClient({
  chain: foundry,
  transport: fallback([http(process.env.L1_RPC_URL ?? "http://localhost:8545")]),
})

/** Throws "not a fork" unless the L1 is a mainnet fork, where Uniswap's factory has code. */
async function assertFork(): Promise<void> {
  const code = await l1.getCode({ address: UNISWAP_V3_FACTORY })
  if (!code || code === "0x") throw new Error("not a fork: the L1 has no Uniswap V3 factory")
}

/** The sandbox's WETH holding, as core reads it from the config profile and the manifest it names. */
async function wethHolding(): Promise<ExecutorHolding> {
  const url = process.env.CONFIG_PROFILE_URL ?? "http://localhost:8083/profiles/sandbox.json"
  const profile = (await fetchJson(url)) as {
    current: string
    versions: Record<
      string,
      {
        oxide: { manifestUrl: string; portal: string }
        portals: { savings?: SavingsPortal[]; invest?: InvestPortal[] }
      }
    >
  }
  const { oxide, portals } = profile.versions[profile.current]!
  const pinned = pinnedOxideDeployment(await fetchJson(oxide.manifestUrl), { portal: oxide.portal })
  const holding = pinnedHoldings(pinned, portals.savings, portals.invest).holdings.find(
    (h): h is ExecutorHolding =>
      h.rail === "executor" && isSpot(h) && isAddressEqual(h.held.underlying as Address, WETH),
  )
  if (!holding) throw new Error("The sandbox lists no WETH holding")
  return holding
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.json()
}

// The sdk's Node types predate `node:sqlite`, which Node 24 ships.
interface SqliteDatabase {
  prepare(sql: string): { get(...params: unknown[]): unknown }
  close(): void
}
const { DatabaseSync } = (await import("node:sqlite" as string)) as {
  DatabaseSync: new (path: string, options: { readOnly: boolean }) => SqliteDatabase
}

/** The relayer's own record of the operation an L2 tx broadcast, from its state DB for `portal`. */
function relayerRecord(portal: Address, l2TxHash: string) {
  const suffix = `.${portal.toLowerCase()}.sqlite3`
  const file = readdirSync(RELAYER_STATE_DIR).find(
    (name) => name.endsWith(suffix) && !name.endsWith(`.dry${suffix}`),
  )
  if (!file) throw new Error(`No relayer state DB for ${portal} in ${RELAYER_STATE_DIR}`)
  const db = new DatabaseSync(`${RELAYER_STATE_DIR}/${file}`, { readOnly: true })
  try {
    return db
      .prepare(
        "SELECT status, last_reason, payout_token FROM pending_l1_operations WHERE lower(l2_tx_hash) = ?",
      )
      .get(l2TxHash.toLowerCase()) as
      | { status: string; last_reason: string | null; payout_token: string }
      | undefined
  } finally {
    db.close()
  }
}

/**
 * The sell with the WETH adapter's unwrap and wrap ahead of its swap. Oxide pays each lane at its
 * first adapter before any step runs, and refuses two lanes paid at one adapter, so the move's lane
 * cannot start at the Uniswap adapter the tip lane starts at.
 */
function viaWethAdapter(route: HoldingRoute, wethAdapter: Address): HoldingRoute {
  const { weth } = adapters({
    chainId: route.deployment.chainId,
    configs: { weth: { address: wethAdapter, weth: WETH } },
  })
  const { conversion } = route
  return {
    ...route,
    conversion: {
      ...conversion,
      steps: (direction, minOut) =>
        direction === "out"
          ? [weth.unwrap(), weth.wrap(), ...conversion.steps("out", minOut)]
          : conversion.steps(direction, minOut),
    },
  }
}

await assertFork()
const holding = await wethHolding()

it("releases a WETH sell whose tip a lane pays in DAI, and defers one tipped in WETH", async () => {
  const baseTuple = holding.base.tuple
  const heldTuple = holding.held.tuple
  const route = await readHoldingRoute(l1, HOLDING_ADAPTERS, holding)
  const { deployment } = route
  const { executor } = deployment
  const dai = deployment.base.token
  const operationExecutor = getAddress(heldTuple.operationExecutor!)
  const wethAdapter = holding.executor.adapters.weth
  if (!wethAdapter) throw new Error("The executor lists no WETH adapter")
  shareStackTokenImmutables(l1, baseTuple, heldTuple)
  const { wallet, node, accounts, sponsoredFeePaymentMethod } = await setupTest()
  try {
    const fixture = await setupClaimFPC(
      wallet,
      accounts[0]!,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig([openRailSpec({ maxTx: 6 })]),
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
    const tokenService = async (tuple: typeof baseTuple) =>
      TokenService.create(
        wallet,
        account,
        AztecAddress.fromStringUnsafe(tuple.l2Token),
        await loadTeeSigner(
          tuple.enclaveUrl,
          tuple.portal as Hex,
          l1 as unknown as Parameters<typeof loadTeeSigner>[2],
        ),
      )
    const main = await tokenService(baseTuple)
    const held = await tokenService(heldTuple)
    const recoveryAccount = privateKeyToAccount(generatePrivateKey()).address
    const eth = { chainId: BigInt(await l1.getChainId()) }

    const funded = await fundOxideDeposit(account.getAddress().toString(), FUNDED)
    await main.claimSweptDeposit({
      inboxIndex: BigInt(funded.leafIndex),
      amount: BigInt(funded.amount),
      recipient: account.getAddress(),
      sharedSecretSalt: Fr.fromString(funded.messageSecret),
    })

    /** Burns a move built from `args`, and returns the burn's L2 tx hash and when it landed. */
    const burn = async (
      source: typeof main,
      sourceTuple: typeof baseTuple,
      args: Omit<MoveArgs, "from" | "recovery" | "recoveryMemo" | "proverTip">,
      moveRoute: HoldingRoute,
      payoutToken?: Address,
    ) => {
      const { operation, payload } = buildMove(moveRoute, {
        ...args,
        from: account.getAddress(),
        proverTip: 0n,
        recovery: { salt: Fr.random(), account: recoveryAccount },
        recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: Fr.random().toString() as Hex } }),
      })
      assertRouteOnExecutor({ executor, payload }, holding.executor)
      const fromBlock = await l1.getBlockNumber()
      const sent = await source.exitToL1PrivateSponsored(
        EthAddress.fromString(executor),
        args.amount.toString(),
        await sponsor(),
        {
          userAccount: account,
          useRawAmount: true,
          proverTip: 0n,
          withdrawal: {
            tuple: sourceTuple,
            l1,
            multiStep: {
              operation,
              executor: holding.executor,
              ...(payoutToken && { payoutToken: EthAddress.fromString(payoutToken) }),
            },
          },
        },
      )
      return { txHash: sent.txHash, fromBlock, burnedAt: Date.now() }
    }

    /** The deposit a release makes at `portal` for `recipientCommitment`, once it lands. */
    const released = (portal: Address, recipientCommitment: Hex, fromBlock: bigint) =>
      vi.waitFor(
        async () => {
          await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
          const [log] = await l1.getContractEvents({
            address: portal,
            abi: OxidePortalAbi,
            eventName: "Deposit",
            args: { recipientCommitment },
            fromBlock,
          })
          if (!log) throw new Error("not released yet")
          return log
        },
        { timeout: 600_000, interval: 10_000 },
      )

    const commitment = async (secret: Fr) =>
      (await computeRecipientCommitment(secret, account.getAddress())).toString() as Hex

    // Buy WETH with the DAI, tipped in DAI as any move in is.
    const buySecret = Fr.random()
    const buyCommitment = await commitment(buySecret)
    const buyQuote = await quoteMove(l1, route, {
      direction: "in",
      amount: FUNDED,
      eth,
      recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: Fr.random().toString() as Hex } }),
    })
    const buy = await burn(
      main,
      baseTuple,
      {
        direction: "in",
        amount: FUNDED,
        minOut: buyQuote.minOut,
        conversionMinOut: buyQuote.conversionMinOut,
        relayerTip: buyQuote.relayerTip,
        recipientCommitment: buyCommitment,
      },
      route,
    )
    const bought = await released(heldTuple.portal as Address, buyCommitment, buy.fromBlock)
    await waitForBridgeMessage(node, Fr.fromHexString(bought.args.key!))
    await held.claimSweptDeposit({
      inboxIndex: bought.args.index!,
      amount: bought.args.amount!,
      recipient: account.getAddress(),
      sharedSecretSalt: buySecret,
    })
    const weth = bought.args.amount!
    const half = weth / 2n

    // The sell with its tip lane, quoted by hand: the DAI the relayer's gas costs at DAI's $1, with
    // the wallet's margin, and the slice of WETH the pool swaps for that plus the slippage.
    const sellRoute = viaWethAdapter(route, getAddress(wethAdapter))
    const spot = deployment.spot!
    const { usdPerToken } = await readAssetUsd(l1, spot.price, 18)
    const laneFor = (minOut: bigint, amount: bigint): TipLane => ({
      amount,
      steps: route.conversion.steps("out", minOut),
      to: operationExecutor,
    })
    const sizingGas = () =>
      simulateExecutorRoute(
        l1,
        deployment,
        { portal: deployment.held.portal, token: deployment.held.token },
        compileMove(sellRoute, {
          direction: "out",
          minOut: 1n,
          conversionMinOut: 1n,
          recipientCommitment: SIMULATION_COMMITMENT,
          tipLane: laneFor(1n, half / 100n),
        }).route,
        { executed: half, relayerTip: 0n },
      )
    const tip = await routeTip(l1, eth, PAR_TIP_TOKEN, sizingGas)
    const laneMinOut = tip.relayerTip
    // The pool prices the slice, not the feed: at the fork's $1 ether the lane is a fraction of a
    // cent, where USDC's six decimals and the pools' rounded-up fees cost more than the slippage.
    const [laneSwap] = route.conversion.steps("out", 0n)
    const laneTarget = (laneMinOut * (10_000n + spot.maxSlippageBps)) / 10_000n
    const sliceFor = async (amount: bigint, tries = 8): Promise<bigint> => {
      const paid = await quoteStep(l1, laneSwap!, amount)
      if (paid >= laneTarget) return amount
      if (tries === 1) throw new Error(`the pool pays ${paid}, under the lane's ${laneTarget}`)
      return sliceFor(paid === 0n ? amount * 2n : (amount * laneTarget) / paid + 1n, tries - 1)
    }
    const laneAmount = await sliceFor((laneTarget * ONE) / usdPerToken + 1n)
    const tipLane = laneFor(laneMinOut, laneAmount)
    const sellQuote = await route.conversion.quote("out", half - laneAmount)

    const sellSecret = Fr.random()
    const sellCommitment = await commitment(sellSecret)
    const daiBefore = await main.getBalance()
    const sell = await burn(
      held,
      heldTuple,
      {
        direction: "out",
        amount: half,
        minOut: 1n,
        conversionMinOut: sellQuote.minOut,
        relayerTip: 0n,
        recipientCommitment: sellCommitment,
        tipLane,
      },
      sellRoute,
      dai,
    )
    const sold = await released(baseTuple.portal as Address, sellCommitment, sell.fromBlock)
    const releaseMs = Date.now() - sell.burnedAt
    const receipt = await l1.getTransactionReceipt({ hash: sold.transactionHash })
    const tx = await l1.getTransaction({ hash: sold.transactionHash })
    const relayer = receipt.from

    // The relayer released it through the OperationExecutor, which passed it the lane's DAI.
    expect(isAddressEqual(receipt.to!, operationExecutor)).toBe(true)
    const release = decodeFunctionData({ abi: OperationExecutorAbi, data: tx.input })
    if (release.functionName !== "execute") throw new Error(`released by ${release.functionName}`)
    const [, , payoutToken, , gasToCover, tokenWeiPerEth] = release.args
    expect(isAddressEqual(payoutToken, dai)).toBe(true)
    const daiTransfers = parseEventLogs({
      abi: erc20Abi,
      eventName: "Transfer",
      logs: receipt.logs,
    }).filter((log) => isAddressEqual(log.address, dai))
    const toExecutor = daiTransfers.find((log) => isAddressEqual(log.args.to, operationExecutor))
    const toRelayer = daiTransfers.find(
      (log) =>
        isAddressEqual(log.args.from, operationExecutor) && isAddressEqual(log.args.to, relayer),
    )
    expect(toExecutor?.args.value).toBeGreaterThanOrEqual(laneMinOut)
    expect(toRelayer?.args.value).toBe(toExecutor?.args.value)
    expect(relayerRecord(heldTuple.portal as Address, sell.txHash)).toMatchObject({
      status: "executed",
    })

    // The sell's DAI landed in Main's bridge for the account.
    expect(sold.args.amount!).toBeGreaterThanOrEqual(sellQuote.minOut)
    await waitForBridgeMessage(node, Fr.fromHexString(sold.args.key!))
    await main.claimSweptDeposit({
      inboxIndex: sold.args.index!,
      amount: sold.args.amount!,
      recipient: account.getAddress(),
      sharedSecretSalt: sellSecret,
    })
    expect(await main.getBalance()).toBe(daiBefore + sold.args.amount!)

    const cost = (gasToCover * receipt.effectiveGasPrice * tokenWeiPerEth + ONE - 1n) / ONE
    console.log(
      `tip lane sell of ${half} WETH wei: lane ${laneAmount} WETH wei for at least ${laneMinOut} DAI wei; ` +
        `lane paid ${toExecutor!.args.value} DAI wei; release gas ${receipt.gasUsed}; ` +
        `the executor's gas floor ${cost} DAI wei (gasToCover ${gasToCover} at ` +
        `${receipt.effectiveGasPrice} wei, ${tokenWeiPerEth} DAI wei per ETH); ` +
        `released ${releaseMs} ms after the burn; sold for ${sold.args.amount} DAI wei`,
    )

    // The control: the other half, tipped in WETH at the feed price, as `quoteMove` quotes it.
    const controlQuote = await quoteMove(l1, route, {
      direction: "out",
      amount: weth - half,
      eth,
      recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: Fr.random().toString() as Hex } }),
    })
    const controlCommitment = await commitment(Fr.random())
    const control = await burn(
      held,
      heldTuple,
      {
        direction: "out",
        amount: weth - half,
        minOut: controlQuote.minOut,
        conversionMinOut: controlQuote.conversionMinOut,
        relayerTip: controlQuote.relayerTip,
        recipientCommitment: controlCommitment,
      },
      route,
    )
    const deferred = await vi.waitFor(
      async () => {
        await advanceChain(wallet, accounts[0]!, sponsoredFeePaymentMethod)
        const record = relayerRecord(heldTuple.portal as Address, control.txHash)
        if (record?.last_reason !== "unprofitable") {
          throw new Error(`the relayer has not deferred the control: ${JSON.stringify(record)}`)
        }
        return record
      },
      { timeout: CONTROL_WAIT_MS, interval: 10_000 },
    )
    expect(deferred).toMatchObject({ status: "pending", last_reason: "unprofitable" })
    const controlReleased = await l1.getContractEvents({
      address: baseTuple.portal as Address,
      abi: OxidePortalAbi,
      eventName: "Deposit",
      args: { recipientCommitment: controlCommitment },
      fromBlock: control.fromBlock,
    })
    expect(controlReleased).toEqual([])
    console.log(
      `control sell of ${weth - half} WETH wei tipped ${controlQuote.relayerTip} WETH wei: ` +
        `the relayer deferred it as ${deferred.last_reason}, status ${deferred.status}`,
    )
  } finally {
    await wallet.stop()
  }
})
