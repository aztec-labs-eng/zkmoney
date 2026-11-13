/**
 * A sell of WETH, quoted and built by the sdk, releases with its relayer tip paid in DAI by its tip
 * lane, and the same sell tipped as much in WETH does not. Requires the mainnet-fork sandbox with WETH listed (`pnpm sandbox:up` with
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
  TokenService,
  assertRouteOnExecutor,
  buildMove,
  encodeWithdrawalMemo,
  hasClaimFpcSubscription,
  loadTeeSigner,
  quoteMove,
  readAssetUsd,
  readHoldingRoute,
} from "../../src/index.js"
import type { HoldingRoute, MoveArgs } from "../../src/index.js"
import type { ClaimSponsorContext } from "../../src/services/claimFpc/claimSponsor.js"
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

await assertFork()
const holding = await wethHolding()

it("releases a WETH sell whose tip lane pays in DAI, and defers one tipped as much in WETH", async () => {
  const baseTuple = holding.base.tuple
  const heldTuple = holding.held.tuple
  const route = await readHoldingRoute(l1, HOLDING_ADAPTERS, holding)
  const { deployment } = route
  const { executor } = deployment
  const dai = deployment.base.token
  const operationExecutor = getAddress(heldTuple.operationExecutor!)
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
      moveRoute: HoldingRoute = route,
    ) => {
      const { operation, payload, payoutToken } = buildMove(moveRoute, {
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
            multiStep: { operation, executor: holding.executor, payoutToken },
          },
        },
      )
      return { txHash: sent.txHash, fromBlock, burnedAt: Date.now(), payoutToken }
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
    const buy = await burn(main, baseTuple, {
      direction: "in",
      amount: FUNDED,
      minOut: buyQuote.minOut,
      conversionMinOut: buyQuote.conversionMinOut,
      relayerTip: buyQuote.relayerTip,
      recipientCommitment: buyCommitment,
    })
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

    // The sell, quoted with its tip lane: the slice of WETH the pool swaps for the relayer's DAI.
    const sellQuote = await quoteMove(l1, route, {
      direction: "out",
      amount: half,
      eth,
      recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: Fr.random().toString() as Hex } }),
    })
    const tipLane = sellQuote.tipLane!
    expect(sellQuote.relayerTip).toBe(0n)

    const sellSecret = Fr.random()
    const sellCommitment = await commitment(sellSecret)
    const daiBefore = await main.getBalance()
    const sell = await burn(held, heldTuple, {
      direction: "out",
      amount: half,
      minOut: sellQuote.minOut,
      conversionMinOut: sellQuote.conversionMinOut,
      relayerTip: sellQuote.relayerTip,
      recipientCommitment: sellCommitment,
      tipLane,
    })
    expect(sell.payoutToken).toBe(dai)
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
    expect(toExecutor?.args.value).toBeGreaterThanOrEqual(tipLane.minOut)
    expect(toRelayer?.args.value).toBe(toExecutor?.args.value)
    expect(relayerRecord(heldTuple.portal as Address, sell.txHash)).toMatchObject({
      status: "executed",
    })

    // The sell's DAI landed in Main's bridge for the account.
    expect(sold.args.amount!).toBeGreaterThanOrEqual(sellQuote.conversionMinOut)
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
      `tip lane sell of ${half} WETH wei: lane ${tipLane.amount} WETH wei for at least ${tipLane.minOut} DAI wei; ` +
        `lane paid ${toExecutor!.args.value} DAI wei; release gas ${receipt.gasUsed}; ` +
        `the executor's gas floor ${cost} DAI wei (gasToCover ${gasToCover} at ` +
        `${receipt.effectiveGasPrice} wei, ${tokenWeiPerEth} DAI wei per ETH); ` +
        `released ${releaseMs} ms after the burn; sold for ${sold.args.amount} DAI wei`,
    )

    // The control: the other half, built as before tip lanes and tipped in WETH worth the lane's DAI
    // at the feed price.
    const { spot, ...unlaned } = deployment
    const { usdPerToken } = await readAssetUsd(l1, spot!.price, 18)
    const controlTip = (tipLane.minOut * ONE + usdPerToken - 1n) / usdPerToken
    const controlFloor = await route.conversion.quote("out", weth - half - controlTip)
    const controlCommitment = await commitment(Fr.random())
    const control = await burn(
      held,
      heldTuple,
      {
        direction: "out",
        amount: weth - half,
        minOut: 1n,
        conversionMinOut: controlFloor.minOut,
        relayerTip: controlTip,
        recipientCommitment: controlCommitment,
      },
      { ...route, deployment: unlaned },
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
      `control sell of ${weth - half} WETH wei tipped ${controlTip} WETH wei: ` +
        `the relayer deferred it as ${deferred.last_reason}, status ${deferred.status}`,
    )
  } finally {
    await wallet.stop()
  }
})
