/**
 * The Sky escrow position for the browser: sUSDS a user holds on the Sky feature's Savings bridge,
 * kept readable and movable to Main. A move out burns the shares into a Sky escrow through
 * `runBurn`; Main's relayer releases and runs the escrow; the settle pass claims its deposit on
 * Main. Nothing here calls a contract itself, and nothing moves funds in.
 */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  TokenService,
  nextOperationId,
  registerBroadcaster,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type RegisteredTeeSigner,
} from "@obsidion/sdk"
import {
  WalletError,
  assertSkyFactoryPortals,
  bestEffort,
  buildSavingsMove,
  featureSkySavings,
  quoteSavingsMove,
  readSavingsPrice,
  readSavingsVault,
  readSkyFactoryPortals,
  savingsSourceExecutor,
  settleSavingsMoves,
  skyBridgesOfFactory,
  SKY_PROJECT,
  tupleField,
  type EscrowSavingsQuote,
  type SavingsMoveRecord,
  type SavingsMoveStage,
  type SavingsMoveStorage,
  type SavingsPrice,
  type SavingsSource,
  type SkyFactoryPortals,
  type SkySavings,
  type WithdrawalRecord,
  type Withdrawals,
} from "@obsidion/front-core"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { formatUnits, getAddress, type Address, type Hex } from "viem"
import { getConfig, type WebWalletConfig } from "../../../config/env"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  getManifestDeployments,
  getOxideDeployment,
  getOxideTuple,
  getPortalTuple,
  l1PublicClient,
  oxideProfileKey,
} from "../../../config/oxideTuple"
import { withTimeout } from "../../../lib/withTimeout"
import { sharesBurnLimitProblem } from "../../limits/withdrawalLimit"
import { runOperation, type OperationHandle } from "../../operations/operations"
import { claimSponsorContext } from "../../registration/claimSponsorship"
import { RAIL_REGISTERED } from "../../registration/rails"
import { l2TokenService } from "../../token/l2TokenService"
import { teeSignerOfToken, txAmountCap } from "../../token/oxideToken"
import {
  noteSponsoredMine,
  ownSwapRecoverer,
  runBurn,
  withdrawalOptions,
  type RescanToken,
} from "../../withdraw/withdrawGateway"
import { executorSubsidyAt, withdrawalExecutorAt } from "../../withdraw/withdrawalFee"
import { moveSummary } from "../moveView"
import { getEscrowMoveStore } from "./escrowMoveStore"

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Sky savings on the pinned deployment, with the id of the feature that lists it. */
export type SkyEscrow = SkySavings & { featureId: string }

let skyCached: { key: string; sky: Promise<SkyEscrow | undefined> } | undefined

/**
 * The pinned deployment's Sky feature with a usable escrow factory, its Main the pinned bridge;
 * undefined where it lists none. Read once per profile; a failed read is not sticky.
 */
export function getSkyEscrow(config: WebWalletConfig): Promise<SkyEscrow | undefined> {
  const key = oxideProfileKey(config)
  if (skyCached?.key !== key) {
    const read = async () => {
      const [{ deployment }, pinned] = await Promise.all([
        getOxideDeployment(config),
        getOxideTuple(config),
      ])
      for (const feature of deployment.features ?? []) {
        if (feature.project !== SKY_PROJECT) continue
        const sky = featureSkySavings(deployment, feature)
        if (sky)
          return {
            ...sky,
            deployments: { ...sky.deployments, main: pinned },
            featureId: feature.id,
          }
      }
      return undefined
    }
    const sky = withTimeout(read(), ASSET_TUPLE_TIMEOUT_MS)
    skyCached = { key, sky }
    sky.catch(() => {
      if (skyCached?.sky === sky) skyCached = undefined
    })
  }
  return skyCached.sky
}

const factoryPortals = new Map<string, Promise<SkyFactoryPortals>>()

/** The portals a Sky escrow factory's escrows deposit into; immutables, read once per session. */
function skyFactoryPortalsAt(factory: Address): Promise<SkyFactoryPortals> {
  const key = getAddress(factory)
  let read = factoryPortals.get(key)
  if (!read) {
    read = readSkyFactoryPortals(l1PublicClient(getConfig()), factory)
    factoryPortals.set(key, read)
    read.catch(() => factoryPortals.delete(key))
  }
  return read
}

/**
 * The escrow's Savings token for the withdrawal rescan and the sync: a fresh device rebuilds its
 * moves out from this token's burns, and the sync reads its shares. A burn through a Sky executor
 * the manifest knows is a move out. Undefined where the deployment has no Sky escrow.
 */
export async function escrowRescanToken(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
): Promise<(RescanToken & { tokenService: TokenService }) | undefined> {
  const config = getConfig()
  const sky = await getSkyEscrow(config)
  if (!sky) return undefined
  const tuple = sky.deployments.savings
  const [tokenService, skyExecutors] = await Promise.all([
    l2TokenService(wallet, account, tuple.l2Token),
    knownSkyExecutors(config, sky),
  ])
  return {
    tokenService,
    tuple,
    executorKind: (executor) =>
      skyExecutors.executors.has(executor.toLowerCase()) ? "sky" : "plain",
    ...(skyExecutors.complete ? {} : { partial: true }),
  }
}

/**
 * The Sky executors a Savings burn may name: today's, and each one a Sky feature of the manifest
 * lists. A failed manifest read leaves today's alone, and the list incomplete.
 */
async function knownSkyExecutors(
  config: WebWalletConfig,
  sky: SkyEscrow,
): Promise<{ executors: Set<string>; complete: boolean }> {
  let complete = true
  const deployments = await getManifestDeployments(config).catch((err: unknown) => {
    console.warn("[escrow] manifest read failed; the rescan knows today's Sky executor only", err)
    complete = false
    return []
  })
  const listed = deployments.flatMap((deployment) =>
    (deployment.features ?? []).flatMap((feature) =>
      feature.project === SKY_PROJECT && feature.contracts.skyWithdrawalExecutor
        ? [feature.contracts.skyWithdrawalExecutor]
        : [],
    ),
  )
  const executors = new Set([sky.deployments.skyExecutor, ...listed].map((a) => a.toLowerCase()))
  return { executors, complete }
}

/** The Savings deployment's co-signer, which a burn out of Savings and its release need. */
export async function connectSavingsSigner(savings: OxideEnvTuple): Promise<RegisteredTeeSigner> {
  try {
    return await teeSignerOfToken(savings.l2Token)
  } catch (cause) {
    throw new WalletError("savings.signerUnreachable", savings.l2Token, { cause })
  }
}

/** What finalizing a move out's burn by hand runs on: the burn's Savings deployment and its co-signer. */
export async function savingsFinalizeDeployment(
  burn: Pick<WithdrawalRecord, "deployment">,
): Promise<{ tuple: OxideEnvTuple; signer: RegisteredTeeSigner }> {
  const config = getConfig()
  const current = (await getSkyEscrow(config))?.deployments.savings
  // An older move keeps its own deployment after Savings moves to a new portal.
  const portal = burn.deployment?.portal
  const tuple =
    portal && !sameAddress(portal, current?.portal ?? "")
      ? await getPortalTuple(config, portal)
      : current
  if (!tuple) throw new WalletError("savings.escrowUnavailable", portal)
  return { tuple, signer: await connectSavingsSigner(tuple) }
}

/**
 * `runBurn` drops a seed that never went out (a cancel, a burn a node refused for a pending one);
 * the move goes with it. A seed kept as failed keeps its move, whose row reads Failed.
 */
export async function dropMoveWithSeed(
  moves: Pick<SavingsMoveStorage, "remove">,
  burns: Pick<Withdrawals, "get">,
  localId: string | undefined,
): Promise<void> {
  if (!localId || (await burns.get(localId))) return
  await bestEffort("unknown", moves.remove(localId))
}

export interface EscrowDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  /** Main's token service: what claims a move out. */
  tokenService: TokenService
  withdrawals: Withdrawals
  /** The account's master secret; undefined while the key is locked. */
  secretKey(): Promise<Fr | undefined>
  /** Reads the balances again: a claim moves them with no `Transfer` event. */
  refreshBalance(): Promise<void>
}

export async function openEscrow(deps: EscrowDeps): Promise<SavingsSource | null> {
  const sky = await getSkyEscrow(getConfig())
  return sky ? createEscrowSource(deps, sky) : null
}

/** How long one price read answers for; Home and the move sheet read together. */
const PRICE_TTL_MS = 5_000

/** A promise kept until it fails, so one read serves every caller and a failure is retried. */
function once<T>(make: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined
  return () => {
    if (!pending) {
      const made = make()
      pending = made
      made.catch(() => {
        if (pending === made) pending = undefined
      })
    }
    return pending
  }
}

export function createEscrowSource(deps: EscrowDeps, sky: SkyEscrow): SavingsSource {
  const config = getConfig()
  const client = l1PublicClient(config)
  const moves = getEscrowMoveStore()
  const { deployments, factory } = sky
  const { main, savings } = deployments
  const savingsToken = once(() => l2TokenService(deps.wallet, deps.account, savings.l2Token))
  // Reads and claims need no co-signer; only a burn does, so it connects then.
  const savingsSigner = once(() => connectSavingsSigner(savings))
  const vault = once(() => readSavingsVault(client, tupleField(savings, "portal")))

  let lastRead: { at: number; value: Promise<SavingsPrice> } | undefined
  const readPrice = () => {
    const now = Date.now()
    if (lastRead && now - lastRead.at < PRICE_TTL_MS) return lastRead.value
    const value = vault().then((address) =>
      readSavingsPrice(client, address, { l1ChainId: config.l1ChainId }),
    )
    lastRead = { at: now, value }
    value.catch(() => {
      if (lastRead?.value === value) lastRead = undefined
    })
    return value
  }

  // The last quote given for each amount: what its review showed.
  const reviewed = new Map<bigint, EscrowSavingsQuote>()
  const quoteOut = async (amount: bigint) => {
    const quote = await quoteSavingsMove(
      {
        client,
        deployments,
        factory,
        executorReads: { executor: withdrawalExecutorAt, subsidy: executorSubsidyAt },
      },
      "out",
      amount,
    )
    reviewed.set(amount, quote)
    return quote
  }

  const moveFlow = async (
    op: OperationHandle,
    amount: bigint,
    onStage: (stage: SavingsMoveStage) => void,
  ): Promise<SavingsMoveRecord> => {
    onStage("building")
    // Before anything is signed: the escrow must deposit into the bridges the manifest pairs.
    assertSkyFactoryPortals(
      await skyFactoryPortalsAt(factory.address),
      deployments,
      factory.address,
    )
    const sourceToken = await savingsToken()
    sourceToken.setTeeSigner(await savingsSigner())
    const cap = await txAmountCap(client, savings.portal as Address)
    if (sharesBurnLimitProblem(amount, cap)) throw new WalletError("savings.overCap", `${amount}`)
    if ((await sourceToken.getBalance()) < amount)
      throw new WalletError("savings.balanceShort", `${amount}`)
    const confirmed = reviewed.get(amount)
    const priced = await quoteOut(amount)
    // Fees that rose since the review stop the move; the sheet quotes again.
    if (confirmed && priced.net < confirmed.net)
      throw new WalletError("savings.quoteChanged", `${confirmed.net} -> ${priced.net}`)
    const recoverer = await ownSwapRecoverer(main)
    const broadcaster = await registerBroadcaster(
      deps.wallet,
      deps.contractService,
      tupleField(main, "l2Broadcaster"),
    )
    const build = await buildSavingsMove(
      {
        broadcaster,
        deployments,
        factory,
        masterSecret: recoverer.secret,
        recipient: deps.account.getAddress(),
        recoveryAccount: recoverer.account,
      },
      priced,
    )
    const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
    const token = await sourceToken.fetchTokenInformation()
    // The escrow's deposit lands after the burn, so its search starts here.
    const depositScanFrom = (await client.getBlockNumber()).toString()
    const moveOf = (record: WithdrawalRecord): SavingsMoveRecord => ({
      direction: "out",
      withdrawalLocalId: record.localId,
      escrow: build.escrow,
      nonce: build.nonce,
      recipientCommitment: build.recipientCommitment,
      amount: amount.toString(),
      factory: build.skyMove.factory,
      depositScanFrom,
      depositScanFloor: depositScanFrom,
      startTime: record.startTime,
      value: priced.value.toString(),
      net: priced.net.toString(),
    })
    let seeded: WithdrawalRecord | undefined
    const { record, result } = await runBurn({
      op,
      wallet: deps.wallet,
      record: {
        recipient: build.escrow,
        recipientProvenance: "saved-recipient",
        recipientAlias: "Main Account",
        amount: formatUnits(amount, token.decimals),
        rawAmount: amount.toString(),
        relayerTip: priced.releaseTip.toString(),
        tokenSymbol: token.symbol,
        tokenDecimals: token.decimals,
        phase: "submitting",
        startTime: Date.now(),
        deployment: {
          portal: savings.portal as Hex,
          l2Token: savings.l2Token,
          executor: savingsSourceExecutor(deployments, "out"),
        },
        skyMove: { ...build.skyMove, depositScanFrom, value: priced.value.toString() },
      },
      // The move is on both feeds from the seed, while the burn is still proving.
      onSeeded: async (record) => {
        seeded = record
        await moves.put(moveOf(record))
      },
      burn: (_record, onTxHash) => {
        onStage("proving")
        return sourceToken.exitToL1PrivateSponsored(
          build.escrowOptions.escrow,
          amount.toString(),
          sponsor,
          {
            operationId: op.operationId,
            userAccount: deps.account,
            useRawAmount: true,
            withdrawal: { ...withdrawalOptions(savings), escrow: build.escrowOptions },
            onTxHash,
          },
        )
      },
    }).catch(async (err: unknown) => {
      await dropMoveWithSeed(moves, deps.withdrawals, seeded?.localId)
      throw err
    })
    const move = moves.get(record.localId) ?? (await moves.put(moveOf(record)))
    if (!result) return move
    onStage("submitting")
    noteSponsoredMine(deps, sponsor, "move")
    return move
  }

  const moveOut: SavingsSource["moveOut"] = (amount, onStage) =>
    runOperation(
      {
        operationId: nextOperationId("withdraw"),
        flow: "savings",
        summary: moveSummary("out", amount),
      },
      (op) => moveFlow(op, amount, onStage),
    )

  // An older move's escrow deposits into the bridges its factory's Sky feature binds, which the
  // manifest still lists; an older portal's token service is made once per token.
  const olderTokens = new Map<string, Promise<TokenService>>()
  const olderToken = (l2Token: string) => {
    const key = l2Token.toLowerCase()
    let made = olderTokens.get(key)
    if (!made) {
      made = TokenService.create(deps.wallet, deps.account, AztecAddress.fromStringUnsafe(l2Token))
      olderTokens.set(key, made)
      made.catch(() => olderTokens.delete(key))
    }
    return made
  }

  const settle = async () => {
    const masterSecret = await deps.secretKey()
    // Locked: the next pass runs once the key is back.
    if (!masterSecret) return
    const destination = (tuple: OxideEnvTuple, claimer: () => Promise<TokenService>) => ({
      portal: tupleField(tuple, "portal"),
      token: tupleField(tuple, "token"),
      fromBlock: BigInt(tuple.deployedAtBlock ?? 0),
      claimer,
    })
    const mainDestination = destination(main, async () => deps.tokenService)
    const savingsDestination = destination(savings, savingsToken)
    await deps.withdrawals.ready
    await settleSavingsMoves(
      moves,
      {
        publicClient: client,
        vault: await vault(),
        onVaultUnknown: (move, txHash, reason) =>
          console.warn(
            `[escrow] move ${move.withdrawalLocalId} (${move.direction}) has no exact figures: ${reason}`,
            txHash,
          ),
        masterSecret,
        recipient: deps.account.getAddress(),
        refreshBalance: deps.refreshBalance,
        main: mainDestination,
        savings: savingsDestination,
        destinationFor: async (move) => {
          const into = move.direction === "in"
          const current = into ? savingsDestination : mainDestination
          if (sameAddress(move.factory, factory.address)) return current
          // A read that fails or stalls fails this move's search; the pass settles the others.
          const bridges = await skyBridgesOfFactory(
            client,
            await getManifestDeployments(config),
            move.factory,
          )
          if (!bridges) throw new WalletError("savings.escrowUnavailable", move.factory)
          const tuple = into ? bridges.savings : bridges.main
          if (sameAddress(tuple.portal, current.portal)) return current
          return destination(tuple, () => olderToken(tuple.l2Token))
        },
      },
      [...(await deps.withdrawals.all())],
      (move, err) => console.warn(`[escrow] claim for move ${move.escrow} refused:`, err),
    )
  }

  return { featureId: sky.featureId, savings, moves, readPrice, quoteOut, moveOut, settle }
}
