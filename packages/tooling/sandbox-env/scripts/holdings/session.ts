/**
 * One `savings`, `invest` or `holdings` command's session: the account's Moves service over a
 * database in the state dir, with the runtime that settles its moves. The service builds routes, tracks burns and derives
 * state; this file only gives it the sandbox's account, L1 and blocks.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { fetchConfigProfile, resolveVersion } from "@obsidion/config-client"
import { pinnedOxideDeployment } from "@obsidion/core/oxide"
import type { OxideBridge, OxideDeployment } from "@obsidion/core/oxide"
import {
  createMoveStore,
  createWithdrawals,
  memoryStore,
  openDatabase,
  resource,
  startRuntime,
  task,
  withdrawalTracker,
} from "@obsidion/front-core/moves"
import type { Runtime } from "@obsidion/front-core/moves"
import {
  deriveMoveSalts,
  movesServiceTasks,
  openMoves,
  sdkMoveRoutes,
} from "@obsidion/front-core/moves"
import { holdingCatalog } from "@obsidion/front-core/holdings"
import type { HoldingListing } from "@obsidion/front-core/holdings"
import type { MovesAccount, MovesService } from "@obsidion/front-core/moves"
import {
  L1WithdrawalFinalizationReader,
  HOLDING_ADAPTERS,
  nextOperationId,
  readExecutorSubsidy,
  recoverMoveBurns,
  waitForSandboxL1ToL2Message,
} from "@obsidion/sdk"
import { PlainWithdrawalSubsidyAbi } from "@oxide/l1-contracts"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import type { Address, Hex } from "viem"
import { depositSandboxToken } from "../lib/sandboxTokenDeposit.js"
import { sandboxPortal } from "../sandboxManifest.js"
import { dbPath, L1_RPC_URL, openSession, recoveryAddress } from "./account.js"
import type { CliSession } from "./account.js"
import { fileBackend } from "./fileBackend.js"
import { WalletError } from "@obsidion/core/errors"

const CONFIG_SERVICE = process.env.CONFIG_SERVICE_URL ?? "http://localhost:8083"
const BLOCKS_EVERY_MS = 10_000

export interface SandboxHoldings {
  deployment: OxideDeployment
  pinned: { portal: string }
  /** The sandbox profile's `holdings`. */
  listings: readonly HoldingListing[]
}

/** The sandbox manifest's pinned deployment, and the holdings its profile lists. */
export async function sandboxHoldings(): Promise<SandboxHoldings> {
  const manifestUrl = `${CONFIG_SERVICE}/oxide/sandbox.json`
  const [response, profile] = await Promise.all([
    fetch(manifestUrl),
    fetchConfigProfile(`${CONFIG_SERVICE}/profiles/sandbox.json`),
  ])
  if (!response.ok)
    throw new WalletError(
      "config.invalid",
      `sandbox manifest ${manifestUrl}: HTTP ${response.status}`,
    )
  const pinned = { portal: sandboxPortal() }
  return {
    deployment: pinnedOxideDeployment(await response.json(), pinned).deployment,
    pinned,
    listings: resolveVersion(profile).version.holdings ?? [],
  }
}

/** The ETH/USD feed the deployment's withdrawal subsidies price with. */
export async function ethUsdFeed(session: CliSession, main: OxideBridge): Promise<Address> {
  const executor = main.tuple.plainWithdrawalExecutor as Address
  return session.l1.readContract({
    address: await readExecutorSubsidy(session.l1, executor),
    abi: PlainWithdrawalSubsidyAbi,
    functionName: "PRICE_FEED",
  })
}

/** The account's L2 side, as the Moves service takes it. */
export function sandboxAccount(session: CliSession): MovesAccount {
  const { account, stored, tokenService } = session
  return {
    address: account.getAddress(),
    networkId: session.wallet.networkId,
    recoveryAccount: recoveryAddress(stored),
    salts: (nonce: Hex) => deriveMoveSalts(Fr.fromString(stored.masterSecret), nonce),
    balance: async (bridge) => (await tokenService(bridge)).getBalance(),
    burn: (burn, onTxHash) =>
      session.serial(async () => {
        const service = await tokenService(burn.source)
        const sent = await service.exitToL1Private(
          burn.multiStep.operation.executor,
          String(burn.amount),
          {
            userAccount: account,
            useRawAmount: true,
            proverTip: 0n,
            operationId: burn.operationId,
            onTxHash,
            resolveSpendMetadata: await account.makeSpendMetadataResolver(),
            withdrawal: { tuple: burn.source.tuple, l1: session.l1, multiStep: burn.multiStep },
          },
        )
        const { txHash, blockNumber } = await sent.txPromise
        return { txHash: String(txHash), blockNumber: Number(blockNumber) }
      }),
    async claim(bridge, deposit) {
      await waitForSandboxL1ToL2Message(session.node, Fr.fromHexString(deposit.messageKey))
      // The claim simulates at the PXE's anchor, which a new block moves past the message.
      await session.advance()
      const service = await tokenService(bridge)
      await session.serial(() =>
        service.ensureSweptDeposit({
          inboxIndex: deposit.inboxIndex,
          amount: deposit.amount,
          recipient: account.getAddress(),
          sharedSecretSalt: deposit.secret,
        }),
      )
    },
    async moveBurns(bridge) {
      // Reading the token's events syncs it, which needs its immutables in this PXE.
      await (await tokenService(bridge)).getTokenContract()
      const portal = await new OxidePortalContract(
        session.l1 as never,
        bridge.portal as Address,
      ).getPortalDomain()
      return recoverMoveBurns({ wallet: session.wallet, portal, owner: account.getAddress() })
    },
  }
}

export interface Opened {
  session: CliSession
  deployment: OxideDeployment
  /** Main's bridge: the pinned deployment's fee token. */
  main: OxideBridge
  account: MovesAccount
  moves: MovesService
  runtime: Runtime
  /** Runs one settle pass, after one tracker pass. */
  settle(): Promise<void>
  close(): Promise<void>
}

/**
 * The account's holdings, with their moves' tasks running until `close`. `wrap` decorates the account the
 * service gets, so a test can act between a move's quote and its burn. `device` opens it as another
 * device would.
 */
export async function openMovesSession(
  alias: string,
  wrap: (account: MovesAccount) => MovesAccount = (account) => account,
  device?: string,
): Promise<Opened> {
  const { deployment, pinned, listings } = await sandboxHoldings()
  const main = deployment.bridges.find(
    (b) => b.portal.toLowerCase() === pinned.portal.toLowerCase(),
  )
  if (!main)
    throw new WalletError(
      "config.invalid",
      `the manifest's pinned deployment has no bridge at ${pinned.portal}`,
    )
  const session = await openSession(alias, deployment.bridges, device)
  const db = openDatabase(fileBackend(dbPath(alias, device)))
  const withdrawals = createWithdrawals({ db })
  const moves = createMoveStore({ db })
  const wallet = resource("wallet", { from: [], backoff: "manual" }, async () => ({
    node: session.node,
  }))
  const reader = (d: { portal: Hex }) =>
    new L1WithdrawalFinalizationReader(session.l1, { portal: d.portal })
  const tracker = withdrawalTracker({
    wallet,
    store: withdrawals,
    rails: async () => ({
      finalizationReader: reader({ portal: main.portal as Hex }),
      deployment: { portal: main.portal as Hex, l2Token: main.l2Token },
      readerForDeployment: reader,
    }),
  })
  const account = wrap(sandboxAccount(session))
  const service = openMoves({
    catalog: holdingCatalog(deployment, pinned, listings),
    adapters: HOLDING_ADAPTERS,
    routes: sdkMoveRoutes(session.l1, { feed: await ethUsdFeed(session, main) }),
    account,
    db,
    moves,
    withdrawals,
    node: session.node,
    operationId: () => nextOperationId("withdraw"),
    wake: () => void runtime.wake(tracker),
  })
  const movesTasks = movesServiceTasks(
    resource("moves", { from: [], backoff: "manual" }, async () => service),
  )
  // The sandbox makes a block only for a tx, and a burn's proof and messages wait on blocks.
  const blocks = task("sandboxBlocks", {
    needs: {},
    every: BLOCKS_EVERY_MS,
    run: async () => {
      if ((await moves.open()).length) await session.advance()
    },
  })
  const runtime = startRuntime([tracker, ...movesTasks, blocks], {
    db,
    milestones: { after: async () => true, reached: () => true },
    visible: memoryStore(true).readonly,
  })
  const settleTask = movesTasks.find((t) => t.name === "movesSettle")
  return {
    session,
    deployment,
    main,
    account,
    moves: service,
    runtime,
    async settle() {
      await runtime.wake(tracker)
      await runtime.wake(settleTask!)
    },
    async close() {
      runtime.stop()
      await session.close()
    },
  }
}

/** Deposits `amount` of sandbox DAI to the account on Main and claims it. */
export async function fundAccount(opened: Opened, amount: bigint): Promise<void> {
  const { session } = opened
  const recipient = session.account.getAddress()
  const params = await depositSandboxToken({
    l1RpcUrl: L1_RPC_URL,
    node: session.node,
    recipient,
    amount,
    advance: session.advance,
  })
  const service = await session.tokenService(opened.main)
  await session.serial(() =>
    service.claimSweptDeposit({
      inboxIndex: BigInt(params.leafIndex),
      amount: BigInt(params.amount),
      recipient,
      sharedSecretSalt: Fr.fromString(params.messageSecret),
    }),
  )
}
