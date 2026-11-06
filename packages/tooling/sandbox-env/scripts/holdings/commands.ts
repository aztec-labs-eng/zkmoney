/**
 * The `savings`, `invest` and `holdings` commands: a sandbox zk.money account's moves between a
 * holding's base and the holding, by its `holdings.json` tag, through front-core's Moves service.
 * `savings` moves yield holdings, `invest` spot holdings; `holdings` lists every holding and holds
 * the account, SIPA and bridge commands. Every command takes --account <alias> (default
 * `default`); add, withdraw, send and moves take --wait <s> (default 300), how long to settle
 * before returning; recover takes --id <move> --to <L1 address>, for a move on a rail that recovers.
 */
import { execFileSync } from "node:child_process"
import { parseArgs } from "node:util"
import { holdingFeatures, multiStepFeature } from "@obsidion/core/oxide"
import type { HoldingFeature, HoldingKind } from "@obsidion/core/oxide"
import { catalogHoldings } from "@obsidion/front-core/holdings"
import type { HoldingSummary } from "@obsidion/front-core/holdings"
import { selectMoveState, waitForMoveState, WalletError } from "@obsidion/front-core/moves"
import type { MoveRecord, WithdrawalRecord } from "@obsidion/front-core/moves"
import { readTokenPrice, wrapsNative } from "@obsidion/sdk"
import {
  createPublicClient,
  erc20Abi,
  erc4626Abi,
  formatUnits,
  http,
  isAddress,
  parseUnits,
} from "viem"
import { foundry } from "viem/chains"
import type { Address, PublicClient } from "viem"
import { readSandboxHoldings } from "../lib/sandboxHoldings.js"
import type { SandboxHolding } from "../lib/sandboxHoldings.js"
import { createAccount, L1_RPC_URL, readStoredAccount, recoveryAddress } from "./account.js"
import { fundWithEth } from "./ethEdges.js"
import { holdingFeatureIdOf, holdingRows } from "./holdingRows.js"
import { sendHolding } from "./send.js"
import type { Unit } from "./send.js"
import { fundAccount, openMovesSession, sandboxHoldings } from "./session.js"
import type { Opened } from "./session.js"
import {
  addTokenSipaRows,
  AS_WETH,
  awaitSweep,
  fundSipa,
  resolveSipa,
  sipaChain,
  sipaSees,
} from "./sipa.js"

export type Product = "savings" | "invest" | "holdings"

/** The kind each product moves; `holdings` names every kind. */
const KIND: Record<Product, HoldingKind | undefined> = {
  savings: "yield",
  invest: "spot",
  holdings: undefined,
}
const PRODUCT_OF: Record<HoldingKind, Product> = { yield: "savings", spot: "invest" }
const DEFAULT_WAIT_S = 300

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "account": { type: "string", default: "default" },
    "to": { type: "string" },
    "from": { type: "string" },
    "holding": { type: "string" },
    "amount": { type: "string" },
    "id": { type: "string" },
    "to-l1": { type: "string" },
    "to-user": { type: "string" },
    "to-sipa": { type: "string" },
    "as": { type: "string" },
    "asset": { type: "string" },
    "wait": { type: "string" },
    "replace": { type: "boolean", default: false },
  },
})
const alias = values.account
const log = (line: string) => console.log(line)
const waitMs = () => Number(values.wait ?? DEFAULT_WAIT_S) * 1000

function required(value: string | undefined, flag: string): string {
  if (!value) throw new WalletError("config.invalid", `${flag} is required`)
  return value
}

const requiredTag = (flag: "to" | "from" | "holding") => required(values[flag], `--${flag}`)

/** `--to` names a holding; an L1 address goes in `--to-l1`. */
function refuseAddressTo(): void {
  if (values.to)
    throw new WalletError(
      "config.invalid",
      "--to names a holding; give the L1 recipient as --to-l1",
    )
}

function table(rows: string[][]): void {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)))
  for (const row of rows)
    log(
      row
        .map((cell, i) => cell.padEnd(widths[i]!))
        .join("  ")
        .trimEnd(),
    )
}

const ETH: Unit = { symbol: "ETH", decimals: 18 }

async function tokenUnit(l1: PublicClient, address: Address): Promise<Unit> {
  const read = <F extends "symbol" | "decimals">(functionName: F) =>
    l1.readContract({ address, abi: erc20Abi, functionName })
  const [symbol, decimals] = await Promise.all([read("symbol"), read("decimals")])
  return { symbol, decimals }
}

const amountIn = (value: bigint, unit: Unit) =>
  `${formatUnits(value, unit.decimals)} ${unit.symbol}`

const sandboxHolding = (tag: string) => readSandboxHoldings().find((h) => h.tag === tag)

interface HoldingUnits {
  kind: HoldingKind
  /** What the held bridge holds: a vault's shares, or a spot token under its presented symbol. */
  share: Unit
  /** What a vault's shares redeem for; a spot token's is its share. */
  asset: Unit
  /** The base's token, which a move in burns and a move out pays. */
  base: Unit
  feed?: Address
}

/** The deployed feature of the holding named `tag`. */
function featureOf(opened: Pick<Opened, "deployment">, tag: string): HoldingFeature {
  const holding = sandboxHolding(tag)
  const id = holding && holdingFeatureIdOf(opened.deployment, holding)
  const feature = holdingFeatures(opened.deployment).holdings.find((h) => h.id === id)
  if (!feature) throw new WalletError("holding.unknown", tag)
  return feature
}

/** The feature of the holding `tag` names, which must be of `product`'s kind. */
function productFeature(opened: Pick<Opened, "deployment">, product: Product, tag: string) {
  const feature = featureOf(opened, tag)
  const kind = KIND[product]
  if (kind && feature.kind !== kind) {
    throw new WalletError(
      "holding.noRoute",
      `${tag} is no ${kind} holding: \`pnpm ${PRODUCT_OF[feature.kind]}\` moves it`,
    )
  }
  return feature
}

/** How the holding named `tag` prints. */
async function holdingUnits(opened: Opened, tag: string): Promise<HoldingUnits> {
  const feature = featureOf(opened, tag)
  const { l1 } = opened.session
  const address = feature.held.underlying as Address
  const [held, base] = await Promise.all([
    tokenUnit(l1, address),
    tokenUnit(l1, feature.base.underlying as Address),
  ])
  if (feature.kind === "spot") {
    const listed = sandboxHolding(tag)
    const symbol = (listed?.kind === "spot" && listed.symbol) || held.symbol
    const share = { symbol, decimals: held.decimals }
    const feed = feature.feed as Address | undefined
    return { kind: "spot", share, asset: share, base, ...(feed ? { feed } : {}) }
  }
  const asset = await l1.readContract({ address, abi: erc4626Abi, functionName: "asset" })
  return { kind: "yield", share: held, asset: await tokenUnit(l1, asset), base }
}

const AVAILABILITY: Record<HoldingSummary["availability"], string> = {
  ready: "ready",
  noRoute: "no route",
  unlisted: "the manifest lacks it",
  mismatch: "the manifest disagrees",
}

/** Why a `holdings.json` entry is not on this sandbox. */
const absent = (holding: SandboxHolding) =>
  holding.kind === "spot" || "address" in holding.share
    ? "needs a mainnet-fork sandbox: `pnpm holdings add-bridge`"
    : "not on this sandbox"

const tokenOf = (holding: SandboxHolding) =>
  holding.kind === "spot" ? holding.token : Object.values(holding.share)[0]!

async function list(product: Product): Promise<void> {
  const kind = KIND[product]
  const listed = readSandboxHoldings().filter((h) => !kind || h.kind === kind)
  const rows = holdingRows(listed, await sandboxHoldings())
  table([
    ["NAME", "KIND", "BASE", "CONVERSION", "TOKEN", "FEATURE", "STATUS"],
    ...rows.map(({ holding, summary }) => [
      holding.tag,
      holding.kind,
      (holding.kind === "yield" && holding.base) || "main",
      holding.conversion,
      tokenOf(holding),
      summary?.featureId ?? "-",
      !summary
        ? absent(holding)
        : summary.detail
        ? `${AVAILABILITY[summary.availability]}: ${summary.detail}`
        : AVAILABILITY[summary.availability],
    ]),
  ])
}

/** Main's L1 token, which the account is funded in. */
const mainToken = (opened: Opened) =>
  tokenUnit(opened.session.l1, opened.main.underlying as Address)

async function withMoves(run: (opened: Opened) => Promise<void>): Promise<void> {
  readStoredAccount(alias)
  const opened = await openMovesSession(alias)
  try {
    await run(opened)
  } finally {
    await opened.close()
  }
}

async function printBalances(opened: Opened, tags: readonly string[]): Promise<void> {
  const { moves, session } = opened
  const [main, unit] = await Promise.all([
    (await session.tokenService(opened.main)).getBalance(),
    mainToken(opened),
  ])
  log(`account ${alias} ${session.account.getAddress()}`)
  log(`  ${unit.symbol.padEnd(8)} ${formatUnits(main, unit.decimals)}`)
  for (const name of tags) {
    const [b, units] = await Promise.all([
      moves.balance(featureOf(opened, name).id),
      holdingUnits(opened, name),
    ])
    if (units.kind === "spot") {
      log(`  ${name}: ${amountIn(b.amount, units.share)}${await usdOf(opened, units, b.value)}`)
    } else {
      log(`  ${name}: ${amountIn(b.amount, units.share)} = ${amountIn(b.value, units.asset)}`)
    }
  }
}

/** ` ($<usd>)` at the holding's feed, when it names one. */
async function usdOf(opened: Opened, units: HoldingUnits, assets: bigint): Promise<string> {
  if (!units.feed) return ""
  const { decimals } = units.asset
  const price = await readTokenPrice(opened.session.l1, {
    kind: "feed",
    feed: units.feed,
    decimals,
  })
  const usd = (assets * price.usdPerToken) / 10n ** BigInt(decimals)
  return ` ($${Number(formatUnits(usd, 18)).toFixed(2)})`
}

/** The tags of the `product` holdings ready to move. */
const readyNames = (opened: Opened, product: Product) => {
  const ready = new Set(
    opened.moves
      .list()
      .filter((h) => h.availability === "ready")
      .map((h) => h.featureId),
  )
  const kind = KIND[product]
  return readSandboxHoldings()
    .filter(
      (h) => (!kind || h.kind === kind) && ready.has(holdingFeatureIdOf(opened.deployment, h)),
    )
    .map((h) => h.tag)
}

async function balance(product: Product): Promise<void> {
  await withMoves((opened) =>
    printBalances(opened, values.holding ? [values.holding] : readyNames(opened, product)),
  )
}

async function account(): Promise<void> {
  const [, action] = positionals
  if (action === "create") {
    const stored = await createAccount(alias, values.replace)
    log(`account ${alias} ${stored.address}`)
    log(`  recovery EOA ${recoveryAddress(stored)}`)
    return
  }
  if (action !== "fund")
    throw new WalletError("config.invalid", "usage: holdings account create|fund")
  const amountArg = required(values.amount, "--amount")
  const sipa = values["to-sipa"]
  if (sipa) {
    const target = isAddress(sipa) ? ["--sipa", sipa] : ["--tag", sipa]
    execFileSync("pnpm", ["oxide:sandbox:fund-sipa", ...target, "--amount", amountArg], {
      stdio: "inherit",
    })
    return
  }
  await withMoves(async (opened) => {
    const tag = values.to
    if (tag) {
      const { share } = await holdingUnits(opened, tag)
      log(`wrapping ${amountArg} ETH into ${tag}...`)
      await fundWithEth(opened, featureOf(opened, tag).id, parseUnits(amountArg, share.decimals))
      await printBalances(opened, [tag])
      return
    }
    const { symbol, decimals } = await mainToken(opened)
    const amount = parseUnits(amountArg, decimals)
    log(`depositing ${amountArg} ${symbol} to ${opened.session.account.getAddress()}...`)
    await fundAccount(opened, amount)
    await printBalances(opened, [])
  })
}

function withdrawalOf(opened: Opened, id: string): WithdrawalRecord | undefined {
  return opened.moves.withdrawals.get().records.find((r) => r.localId === id)
}

/** The tag of the holding `featureId` names, or of the one holding the same token. */
function tagOfFeature(opened: Opened, featureId: string): string | undefined {
  const rows = readSandboxHoldings().map((h) => ({
    tag: h.tag,
    featureId: holdingFeatureIdOf(opened.deployment, h),
  }))
  const direct = rows.find((r) => r.featureId === featureId)
  if (direct) return direct.tag
  const every = catalogHoldings(opened.catalog)
  const token = every.find((h) => h.featureId === featureId)?.held.l2Token.toLowerCase()
  const twin = every.find(
    (h) => h.featureId !== featureId && h.held.l2Token.toLowerCase() === token,
  )
  return rows.find((r) => r.featureId === twin?.featureId)?.tag
}

async function printMove(opened: Opened, product: Product, move: MoveRecord): Promise<void> {
  const withdrawal = withdrawalOf(opened, move.id)
  const state = selectMoveState(move, withdrawal, Date.now())
  const { quote } = move
  const tag = tagOfFeature(opened, move.featureId)
  const units = tag ? await holdingUnits(opened, tag) : undefined
  const raw = { symbol: "(base units)", decimals: 0 }
  const { share, asset, base } = units ?? { share: raw, asset: raw, base: raw }
  const into = move.direction === "in"
  const burned = into ? base : share
  log(`move ${move.direction} ${tag ?? move.featureId}`)
  log(`  id            ${move.id}`)
  if (move.rail && move.rail !== "executor") log(`  rail          ${move.rail}`)
  if (move.escrow) log(`  escrow        ${move.escrow.address}`)
  log(`  amount        ${amountIn(move.amount, burned)}`)
  if (quote) {
    log(`  relayer tip   ${amountIn(quote.relayerTip, burned)}`)
    log(`  routed        ${amountIn(quote.routed, burned)}`)
    const converted = into ? asset : base
    log(
      `  conversion    ${amountIn(quote.conversionOut, converted)}, ` +
        `at least ${amountIn(quote.conversionMinOut, converted)}`,
    )
    if (units?.kind !== "spot") {
      const stepOut = into ? share : asset
      log(`  terms step    ${amountIn(quote.expectedOut, stepOut)}`)
      log(`  min out       ${amountIn(quote.minOut, stepOut)}`)
    }
  }
  if (move.replayedFrom) log(`  replayed from ${move.replayedFrom}`)
  log(`  route         ${move.route.steps.join(" -> ")}`)
  log(`  payload       ${move.route.payloadBytes} bytes`)
  if (withdrawal?.l2TxHash) {
    log(`  L2 burn       ${withdrawal.l2TxHash} (block ${withdrawal.blockNumber ?? "?"})`)
  }
  if (move.l1?.releaseTx) log(`  L1 release    ${move.l1.releaseTx}`)
  if (move.l1?.recoveryTx) log(`  L1 recovery   ${move.l1.recoveryTx} to ${move.recoveredTo}`)
  if (move.deposit) log(`  deposit       ${amountIn(move.deposit.amount, into ? share : base)}`)
  log(`  phase         ${move.phase}`)
  log(`  state         ${JSON.stringify(state)}`)
  if (state.kind !== "done" && state.kind !== "failed") {
    log(`still settling: \`pnpm ${product} moves --account ${alias}\` picks it up`)
  }
}

/** Settles until the move is done or `--wait` ends; the runtime's tasks do the work. */
async function settleThenPrint(opened: Opened, product: Product, move: MoveRecord) {
  await waitForMoveState(opened.moves, move.id, "done", { ms: waitMs() }).catch(
    (error: unknown) => {
      if (!(error instanceof WalletError && error.code === "timeout")) throw error
    },
  )
  const settled = opened.moves.records.get().records.find((m) => m.id === move.id)
  await printMove(opened, product, settled ?? move)
}

async function startMove(product: Product, direction: "in" | "out"): Promise<void> {
  if (direction === "out") refuseAddressTo()
  const name = requiredTag(direction === "in" ? "to" : "from")
  const amountArg = required(values.amount, "--amount")
  await withMoves(async (opened) => {
    const { moves } = opened
    const featureId = productFeature(opened, product, name).id
    const [held, units] = await Promise.all([moves.balance(featureId), holdingUnits(opened, name)])
    const unit = direction === "in" ? units.base : units.share
    const amount =
      direction === "out" && amountArg === "all"
        ? held.amount
        : parseUnits(amountArg, unit.decimals)
    const toL1 = values["to-l1"]
    if (direction === "out" && toL1) {
      await sendFrom(opened, name, amount, { l1: toL1 as Address })
      return
    }
    let move: MoveRecord
    try {
      move =
        direction === "in"
          ? await moves.add(featureId, amount)
          : await moves.withdraw(featureId, amount)
    } catch (error) {
      if (error instanceof WalletError && error.code === "move.termsCapacity") {
        log(`not started, retry later: ${error.detail}. Nothing was burned.`)
        return
      }
      throw error
    }
    log(`burned on L2; settling for up to ${waitMs() / 1000}s...`)
    await settleThenPrint(opened, product, move)
    await printBalances(opened, [name])
  })
}

/** Pays `amount` of `name` to an L1 address, or a user's SIPA, in the token of `--as`. */
async function sendFrom(
  opened: Opened,
  name: string,
  amount: bigint,
  to: { l1: Address } | { user: string },
): Promise<void> {
  const { l1 } = opened.session
  const asTag = values.as ?? name
  const as = productFeature(opened, "invest", asTag)
  const token = as.held.underlying as Address
  const { executor } = multiStepFeature(opened.deployment)
  const wrapped = !!executor && (await wrapsNative(l1, executor, token))
  const native = "l1" in to && wrapped
  const [source, out] = await Promise.all([holdingUnits(opened, name), holdingUnits(opened, asTag)])
  const unit = native ? ETH : "user" in to ? await tokenUnit(l1, token) : out.share
  await sendHolding(
    opened,
    {
      featureId: productFeature(opened, "invest", name).id,
      amount,
      recipient:
        "l1" in to
          ? to.l1
          : await resolveSipa(sipaChain(l1, opened.deployment, opened.main.portal), to.user),
      as: { featureId: as.id, token },
      native,
      ...("user" in to ? { sipa: true as const } : {}),
      ...("user" in to && wrapped ? { note: AS_WETH } : {}),
    },
    { source: source.share, out: unit },
    waitMs(),
    log,
  )
  await printBalances(opened, [name])
}

/** `--to-l1 <address>` or `--to-user <tag|SIPA>`. */
function recipientFlag(): { l1: Address } | { user: string } {
  const l1 = values["to-l1"]
  const user = values["to-user"]
  if (!l1 === !user)
    throw new WalletError("config.invalid", "give one of --to-l1 <address> or --to-user <tag|SIPA>")
  return l1 ? { l1: l1 as Address } : { user: user! }
}

async function send(): Promise<void> {
  refuseAddressTo()
  const name = requiredTag("from")
  const amountArg = required(values.amount, "--amount")
  const to = recipientFlag()
  await withMoves(async (opened) => {
    const featureId = productFeature(opened, "invest", name).id
    const [held, units] = await Promise.all([
      opened.moves.balance(featureId),
      holdingUnits(opened, name),
    ])
    const amount = amountArg === "all" ? held.amount : parseUnits(amountArg, units.share.decimals)
    await sendFrom(opened, name, amount, to)
  })
}

/** The sandbox's deployment and the SIPA contracts, without opening an account. */
async function sandboxChain() {
  const { deployment, pinned } = await sandboxHoldings()
  const l1 = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  return sipaChain(l1, deployment, pinned.portal)
}

/** `--amount` of the spot holding `--asset`'s token to a user's SIPA, from the fork's dev account. */
async function sipaSend(): Promise<void> {
  const user = required(values.to ?? values["to-user"], "--to")
  const tag = required(values.asset, "--asset")
  const amountArg = required(values.amount, "--amount")
  const chain = await sandboxChain()
  const { l1 } = chain
  const feature = featureOf(chain, tag)
  if (feature.kind !== "spot")
    throw new WalletError("holding.noRoute", `--asset ${tag} is no spot holding`)
  const token = feature.held.underlying as Address
  const { executor } = multiStepFeature(chain.deployment)
  const wraps = !!executor && (await wrapsNative(l1, executor, token))
  const unit = await tokenUnit(l1, token)
  const sipa = await resolveSipa(chain, user)
  const whose = sipa === user ? "SIPA" : `${user}'s SIPA`
  log(`send ${amountArg} ${unit.symbol} from the dev account to ${whose} ${sipa}`)
  log(`  recipient     ${await sipaSees(chain, token, unit.symbol)}`)
  if (wraps) log(`  note          ${AS_WETH}`)
  const fromBlock = await l1.getBlockNumber()
  const sent = await fundSipa(chain, token, wraps, sipa, parseUnits(amountArg, unit.decimals))
  log(`  sent          ${sent}`)
  await awaitSweep(chain, token, unit, sipa, fromBlock, waitMs(), log)
}

async function sipaRows(): Promise<void> {
  await addTokenSipaRows(await sandboxChain(), log)
}

/** The product's holdings in the catalog, listed or not; `--holding` narrows them to one tag. */
function shownFeatures(opened: Opened, product: Product): Set<string> {
  const kind = KIND[product]
  const tag = values.holding
  return new Set(
    catalogHoldings(opened.catalog)
      .filter(
        (h) => (!kind || h.kind === kind) && (!tag || tagOfFeature(opened, h.featureId) === tag),
      )
      .map((h) => h.featureId),
  )
}

async function moves(product: Product): Promise<void> {
  await withMoves(async (opened) => {
    await opened.settle()
    const shown = shownFeatures(opened, product)
    const records = opened.moves.records.get().records.filter((m) => shown.has(m.featureId))
    if (!records.length) log(`account ${alias} has no moves`)
    for (const move of records) await printMove(opened, product, move)
  })
}

/** `recover --id <move> --to <address>`: sends the move's funds back to `--to` while its route has not run. */
async function recover(product: Product): Promise<void> {
  const id = required(values.id, "--id")
  const to = required(values.to, "--to")
  if (!isAddress(to)) throw new WalletError("config.invalid", `--to ${to} is not an L1 address`)
  await withMoves(async (opened) => {
    const move = opened.moves.records.get().records.find((m) => m.id === id)
    if (!move || !shownFeatures(opened, product).has(move.featureId)) {
      throw new WalletError("move.noRecovery", `account ${alias} has no ${product} move ${id}`)
    }
    if (!opened.moves.recoverable(move)) {
      throw new WalletError(
        "move.noRecovery",
        `the ${move.rail ?? "executor"} rail has no recovery`,
      )
    }
    const txHash = await opened.moves.recover(move.featureId, id, to)
    log(`recovered ${id} to ${to}: ${txHash}`)
    await printMove(opened, product, opened.moves.records.get().records.find((m) => m.id === id)!)
  })
}

async function addBridge(): Promise<void> {
  const name = requiredTag("holding")
  const row = holdingRows(readSandboxHoldings(), await sandboxHoldings()).find(
    (r) => r.holding.tag === name,
  )
  if (!row) throw new WalletError("holding.unknown", name)
  if (row.summary) {
    log(`${name} already has its bridge: ${row.summary.featureId}`)
    return
  }
  throw new WalletError(
    "holding.unlisted",
    absent(row.holding).startsWith("needs")
      ? `${name}: the sandbox bring-up deploys its portal on a mainnet fork: ` +
        "`SANDBOX_L1_FORK_URL=<rpc> SANDBOX_L1_FORK_BLOCK=<n> pnpm sandbox:up`"
      : `${name}: the sandbox bring-up deploys it; restart the sandbox`,
  )
}

type Commands = Record<string, () => Promise<void>>

const moveCommands = (product: Product): Commands => ({
  list: () => list(product),
  balance: () => balance(product),
  add: () => startMove(product, "in"),
  withdraw: () => startMove(product, "out"),
  moves: () => moves(product),
  recover: () => recover(product),
})

const COMMANDS: Record<Product, Commands> = {
  savings: moveCommands("savings"),
  invest: { ...moveCommands("invest"), send },
  holdings: {
    "list": () => list("holdings"),
    "balance": () => balance("holdings"),
    account,
    "moves": () => moves("holdings"),
    "recover": () => recover("holdings"),
    "sipa-send": sipaSend,
    "sipa-rows": sipaRows,
    "add-bridge": addBridge,
  },
}

/** Runs the `product` command `argv` names, then exits. */
export function runCli(product: Product): void {
  const commands = COMMANDS[product]
  const command = commands[positionals[0] ?? ""]
  const run = command
    ? command()
    : Promise.reject(
        new WalletError("config.invalid", `usage: ${product} ${Object.keys(commands).join("|")}`),
      )
  run.then(
    () => process.exit(0),
    (error: unknown) => {
      const code = error instanceof WalletError ? `${error.code}: ` : ""
      console.error(`${code}${error instanceof Error ? error.message : String(error)}`)
      process.exit(1)
    },
  )
}
