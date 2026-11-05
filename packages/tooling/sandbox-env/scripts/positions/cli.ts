/**
 * Moves a sandbox zk.money account's DAI into a position by name, and back, through front-core's
 * Positions service. A position is a vault's shares or a plain token, each on its own bridge.
 *
 * Usage: pnpm --filter @obsidion/sandbox-env positions <command>
 *   list                                     vaults.json's positions and whether each can be moved into
 *   account create [--replace]               the account the other commands use
 *   account fund --amount <DAI>              deposits sandbox DAI to it
 *   account fund --to <name> --amount <n>    wraps ETH into the wrapped native token's position
 *   account fund --to-sipa <tag|SIPA> --amount <DAI>
 *                                            funds another user's SIPA with sandbox DAI
 *   balance [--position <name>]              its DAI and positions, each in its presented unit
 *   add --to <name> --amount <DAI>           moves DAI into the position
 *   withdraw --from <name> --amount <n|all> [--to-l1 <address>]
 *                                            moves the position back to DAI, or with --to-l1 the
 *                                            wrapped native token to an L1 address as ETH
 *   send --from <name> --amount <n|all> [--as <name>] (--to-l1 <address> | --to-user <tag|SIPA>)
 *                                            pays a token position to L1, swapped into --as's
 *                                            token; wrapped ETH reaches --to-l1 as ETH
 *   sipa-send --to <tag|SIPA> --asset <name> --amount <n>
 *                                            pays a SIPA a token row's token from the fork's dev
 *                                            account (WETH wrapped from its ETH), then waits for
 *                                            the sweep
 *   sipa-rows                                adds the forwarding-table rows token positions lack
 *   moves [--position <name>]                settles what it can, then lists the moves
 *   recover --from <name> --id <id> [--to-l1 <address>]
 *                                            takes a move back while its route reverts
 *   add-bridge --position <name>             says what a position without a bridge needs
 * A position's name is its `vaults.json` tag. Every command takes --account <alias> (default
 * `default`); add, withdraw and moves take --wait <s> (default 300), how long to settle before
 * returning.
 */
import { execFileSync } from "node:child_process"
import { parseArgs } from "node:util"
import { waitForMoveState } from "@obsidion/front-core/positions"
import type { PositionMoveRecord, PositionSummary } from "@obsidion/front-core/positions"
import { selectPositionMoveState, WalletError } from "@obsidion/front-core/positions"
import type { WithdrawalRecord } from "@obsidion/front-core/positions"
import { multiStepFeature, positionFeatures } from "@obsidion/core/oxide"
import { readTokenPrice, VaultCapacityError, wrapsNative } from "@obsidion/sdk"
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
import { readSandboxVaults } from "../lib/sandboxVaults.js"
import type { SandboxVault } from "../lib/sandboxVaults.js"
import { createAccount, L1_RPC_URL, readStoredAccount, recoveryAddress } from "./account.js"
import { fundWithEth } from "./ethEdges.js"
import { sendPosition } from "./send.js"
import {
  addTokenSipaRows,
  AS_WETH,
  awaitSweep,
  fundSipa,
  resolveSipa,
  sipaChain,
  sipaSees,
} from "./sipa.js"
import { fundAccount, openPositionsSession, sandboxPositions } from "./session.js"
import type { Opened } from "./session.js"
import type { Unit } from "./send.js"
import { vaultFeatureId, vaultRows } from "./vaultRows.js"

const DEFAULT_WAIT_S = 300

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "account": { type: "string", default: "default" },
    "to": { type: "string" },
    "from": { type: "string" },
    "position": { type: "string" },
    /** The old name of every position flag, accepted for one release of the scripts. */
    "vault": { type: "string" },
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
  if (!value) throw new Error(`${flag} is required`)
  return value
}

/** The position tag the command's flag names, or `--vault`. */
const tagOf = (flag: "to" | "from" | "position") => values[flag] ?? values.vault

const requiredTag = (flag: "to" | "from" | "position") => required(tagOf(flag), `--${flag}`)

/** `--to` names a position; an L1 address goes in `--to-l1`. */
function refuseAddressTo(): void {
  if (values.to) throw new Error("--to names a position; give the L1 recipient as --to-l1")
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

interface PositionUnits {
  kind: "vault" | "token"
  /** What the bridge holds: a vault's shares, or the token under its presented symbol. */
  share: Unit
  /** What a vault's shares redeem for; a token's is its share. */
  asset: Unit
  priceFeed?: Address
}

/** How the position named `tag` prints. */
async function positionUnits(opened: Opened, tag: string): Promise<PositionUnits> {
  const featureId = featureOf(opened, tag)
  const feature = positionFeatures(opened.deployment).positions.find((p) => p.id === featureId)
  if (!feature) throw new WalletError("position.unknown", tag)
  const { l1 } = opened.session
  const address = feature.position.underlying as Address
  const priceFeed = feature.priceFeed as Address | undefined
  const held = await tokenUnit(l1, address)
  if (feature.kind === "token") {
    const symbol = readSandboxVaults().find((v) => v.tag === tag)?.symbol ?? held.symbol
    const share = { symbol, decimals: held.decimals }
    return { kind: "token", share, asset: share, ...(priceFeed ? { priceFeed } : {}) }
  }
  const asset = await l1.readContract({ address, abi: erc4626Abi, functionName: "asset" })
  return { kind: "vault", share: held, asset: await tokenUnit(l1, asset) }
}

const AVAILABILITY: Record<PositionSummary["availability"], string> = {
  ready: "ready",
  noRoute: "no route",
  unlisted: "the manifest lacks it",
  mismatch: "the manifest disagrees",
}

/** Why a `vaults.json` entry is not on this sandbox. */
const absent = (vault: SandboxVault) =>
  "address" in vault.share
    ? "needs a mainnet-fork sandbox: `positions add-bridge`"
    : "not on this sandbox"

async function list(): Promise<void> {
  const rows = vaultRows(readSandboxVaults(), await sandboxPositions())
  table([
    ["NAME", "CONVERSION", "SHARE", "FEATURE", "STATUS"],
    ...rows.map(({ vault, summary }) => [
      vault.tag,
      vault.conversion,
      Object.values(vault.share)[0]!,
      summary?.featureId ?? "-",
      !summary
        ? absent(vault)
        : summary.detail
        ? `${AVAILABILITY[summary.availability]}: ${summary.detail}`
        : AVAILABILITY[summary.availability],
    ]),
  ])
}

/** Main's L1 token, which every move in is denominated in. */
const mainToken = (opened: Opened) =>
  tokenUnit(opened.session.l1, opened.main.underlying as Address)

async function withPositions(run: (opened: Opened) => Promise<void>): Promise<void> {
  readStoredAccount(alias)
  const opened = await openPositionsSession(alias)
  try {
    await run(opened)
  } finally {
    await opened.close()
  }
}

/** The feature of the position named `tag`. */
const featureOf = (opened: Opened, tag: string) =>
  vaultFeatureId(opened.deployment, readSandboxVaults().find((v) => v.tag === tag) ?? { tag })

async function printBalances(opened: Opened, tags: readonly string[]): Promise<void> {
  const { positions, session } = opened
  const [main, unit] = await Promise.all([
    (await session.tokenService(opened.main)).getBalance(),
    mainToken(opened),
  ])
  log(`account ${alias} ${session.account.getAddress()}`)
  log(`  ${unit.symbol.padEnd(8)} ${formatUnits(main, unit.decimals)}`)
  for (const name of tags) {
    const [b, units] = await Promise.all([
      positions.balance(featureOf(opened, name)),
      positionUnits(opened, name),
    ])
    if (units.kind === "token") {
      log(`  ${name}: ${amountIn(b.amount, units.share)}${await usdOf(opened, units, b.value)}`)
    } else {
      log(`  ${name}: ${amountIn(b.amount, units.share)} = ${amountIn(b.value, units.asset)}`)
    }
  }
}

/** ` ($<usd>)` at the position's feed, when it names one. */
async function usdOf(opened: Opened, units: PositionUnits, assets: bigint): Promise<string> {
  if (!units.priceFeed) return ""
  const { decimals } = units.asset
  const price = await readTokenPrice(opened.session.l1, {
    kind: "feed",
    feed: units.priceFeed,
    decimals,
  })
  const usd = (assets * price.usdPerToken) / 10n ** BigInt(decimals)
  return ` ($${Number(formatUnits(usd, 18)).toFixed(2)})`
}

/** The tags of the vaults ready to move. */
const readyNames = (opened: Opened) => {
  const ready = new Set(
    opened.positions
      .list()
      .filter((p) => p.availability === "ready")
      .map((p) => p.featureId),
  )
  return readSandboxVaults()
    .map((vault) => vault.tag)
    .filter((tag) => ready.has(featureOf(opened, tag)))
}

async function balance(): Promise<void> {
  await withPositions((opened) =>
    printBalances(opened, tagOf("position") ? [tagOf("position")!] : readyNames(opened)),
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
  if (action !== "fund") throw new Error("usage: positions account create|fund")
  const amountArg = required(values.amount, "--amount")
  const sipa = values["to-sipa"]
  if (sipa) {
    const target = isAddress(sipa) ? ["--sipa", sipa] : ["--tag", sipa]
    execFileSync("pnpm", ["oxide:sandbox:fund-sipa", ...target, "--amount", amountArg], {
      stdio: "inherit",
    })
    return
  }
  await withPositions(async (opened) => {
    const tag = tagOf("to")
    if (tag) {
      const { share } = await positionUnits(opened, tag)
      log(`wrapping ${amountArg} ETH into ${tag}...`)
      await fundWithEth(opened, featureOf(opened, tag), parseUnits(amountArg, share.decimals))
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
  return opened.positions.withdrawals.get().records.find((r) => r.localId === id)
}

/** The tag of the position `featureId` names. */
const tagOfFeature = (opened: Opened, featureId: string) =>
  readSandboxVaults().find((v) => featureOf(opened, v.tag) === featureId)?.tag

async function printMove(opened: Opened, move: PositionMoveRecord): Promise<void> {
  const withdrawal = withdrawalOf(opened, move.id)
  const state = withdrawal ? selectPositionMoveState(move, withdrawal, Date.now()) : undefined
  const { quote } = move
  const tag = tagOfFeature(opened, move.featureId)
  const [main, units] = await Promise.all([
    mainToken(opened),
    tag ? positionUnits(opened, tag) : undefined,
  ])
  const raw = { symbol: "(base units)", decimals: 0 }
  const { share, asset } = units ?? { share: raw, asset: raw }
  const into = move.direction === "in"
  const burned = into ? main : share
  log(`move ${move.direction} ${tag ?? move.featureId}`)
  log(`  id            ${move.id}`)
  log(`  amount        ${amountIn(move.amount, burned)}`)
  if (quote) {
    log(`  relayer tip   ${amountIn(quote.relayerTip, burned)}`)
    log(`  routed        ${amountIn(quote.routed, burned)}`)
    const converted = into ? asset : main
    log(
      `  conversion    ${amountIn(quote.conversionOut, converted)}, ` +
        `at least ${amountIn(quote.conversionMinOut, converted)}`,
    )
    if (units?.kind !== "token") {
      const stepOut = into ? share : asset
      log(`  vault step    ${amountIn(quote.expectedOut, stepOut)}`)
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
  if (move.deposit) log(`  deposit       ${amountIn(move.deposit.amount, into ? share : main)}`)
  log(`  phase         ${move.phase}`)
  log(`  state         ${JSON.stringify(state)}`)
  if (state && state.kind !== "done" && state.kind !== "failed") {
    log(`still settling: \`pnpm positions moves --account ${alias}\` picks it up`)
  }
}

/** Settles until the move is done or `--wait` ends; the runtime's tasks do the work. */
async function settleThenPrint(opened: Opened, move: PositionMoveRecord): Promise<void> {
  await waitForMoveState(opened.positions, move.id, "done", { ms: waitMs() }).catch(
    (error: unknown) => {
      if (!(error instanceof WalletError && error.code === "timeout")) throw error
    },
  )
  const settled = opened.positions.moves.get().records.find((m) => m.id === move.id)
  await printMove(opened, settled ?? move)
}

async function startMove(direction: "in" | "out"): Promise<void> {
  if (direction === "out") refuseAddressTo()
  const name = requiredTag(direction === "in" ? "to" : "from")
  const amountArg = required(values.amount, "--amount")
  await withPositions(async (opened) => {
    const { positions } = opened
    const featureId = featureOf(opened, name)
    const [held, units] = await Promise.all([
      positions.balance(featureId),
      positionUnits(opened, name),
    ])
    const amount =
      direction === "out"
        ? amountArg === "all"
          ? held.amount
          : parseUnits(amountArg, units.share.decimals)
        : parseUnits(amountArg, (await mainToken(opened)).decimals)
    const toL1 = values["to-l1"]
    if (direction === "out" && toL1) {
      await sendFrom(opened, name, amount, { l1: toL1 as Address })
      return
    }
    let move: PositionMoveRecord
    try {
      move =
        direction === "in"
          ? await positions.add(featureId, amount)
          : await positions.withdraw(featureId, amount)
    } catch (error) {
      if (error instanceof VaultCapacityError) {
        log(
          `not started, retry later: the vault takes ${error.max} now, not the ${error.routed} ` +
            "this move routes. Nothing was burned.",
        )
        return
      }
      throw error
    }
    log(`burned on L2; settling for up to ${waitMs() / 1000}s...`)
    await settleThenPrint(opened, move)
    await printBalances(opened, [name])
  })
}

/** The token position named `tag`'s feature. */
function tokenFeature(opened: Opened, tag: string) {
  const featureId = featureOf(opened, tag)
  const feature = positionFeatures(opened.deployment).positions.find((p) => p.id === featureId)
  if (feature?.kind !== "token") throw new Error(`${tag} is no token position`)
  return feature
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
  const as = tokenFeature(opened, asTag)
  const token = as.position.underlying as Address
  const { executor } = multiStepFeature(opened.deployment)
  const wrapped = !!executor && (await wrapsNative(l1, executor, token))
  const native = "l1" in to && wrapped
  const [source, out] = await Promise.all([
    positionUnits(opened, name),
    positionUnits(opened, asTag),
  ])
  const unit = native ? ETH : "user" in to ? await tokenUnit(l1, token) : out.share
  await sendPosition(
    opened,
    {
      featureId: tokenFeature(opened, name).id,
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
  if (!l1 === !user) throw new Error("give one of --to-l1 <address> or --to-user <tag|SIPA>")
  return l1 ? { l1: l1 as Address } : { user: user! }
}

async function send(): Promise<void> {
  refuseAddressTo()
  const name = requiredTag("from")
  const amountArg = required(values.amount, "--amount")
  const to = recipientFlag()
  await withPositions(async (opened) => {
    const featureId = tokenFeature(opened, name).id
    const [held, units] = await Promise.all([
      opened.positions.balance(featureId),
      positionUnits(opened, name),
    ])
    const amount = amountArg === "all" ? held.amount : parseUnits(amountArg, units.share.decimals)
    await sendFrom(opened, name, amount, to)
  })
}

/** The sandbox's deployment and the SIPA contracts, without opening an account. */
async function sandboxChain() {
  const { deployment, pinned } = await sandboxPositions()
  const l1 = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  return sipaChain(l1, deployment, pinned.portal)
}

/** `--amount` of the token row `--asset` to a user's SIPA, from the fork's dev account. */
async function sipaSend(): Promise<void> {
  const user = required(values.to ?? values["to-user"], "--to")
  const tag = required(values.asset, "--asset")
  const amountArg = required(values.amount, "--amount")
  const chain = await sandboxChain()
  const { l1, deployment } = chain
  const featureId = vaultFeatureId(
    deployment,
    readSandboxVaults().find((v) => v.tag === tag) ?? { tag },
  )
  const feature = positionFeatures(deployment).positions.find((p) => p.id === featureId)
  if (feature?.kind !== "token") throw new Error(`--asset ${tag} is no token row of vaults.json`)
  const token = feature.position.underlying as Address
  const { executor } = multiStepFeature(deployment)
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

async function moves(): Promise<void> {
  await withPositions(async (opened) => {
    await opened.settle()
    const records = opened.positions.moves.get().records.filter((m) => {
      const tag = tagOf("position")
      return !tag || m.featureId === featureOf(opened, tag)
    })
    if (!records.length) log(`account ${alias} has no moves`)
    for (const move of records) await printMove(opened, move)
  })
}

async function recover(): Promise<void> {
  refuseAddressTo()
  const name = requiredTag("from")
  const id = required(values.id, "--id")
  await withPositions(async (opened) => {
    const to = (values["to-l1"] ?? recoveryAddress(readStoredAccount(alias))) as Address
    await opened.positions.recover(featureOf(opened, name), id, to)
  })
}

async function addBridge(): Promise<void> {
  const name = requiredTag("position")
  const row = vaultRows(readSandboxVaults(), await sandboxPositions()).find(
    (r) => r.vault.tag === name,
  )
  if (!row) throw new WalletError("position.unknown", name)
  if (row.summary) {
    log(`${name} already has its bridge: ${row.summary.featureId}`)
    return
  }
  throw new Error(
    "address" in row.vault.share
      ? `${name}: the sandbox bring-up deploys its share portal on a mainnet fork: ` +
        "`SANDBOX_L1_FORK_URL=<rpc> SANDBOX_L1_FORK_BLOCK=<n> pnpm sandbox:up`"
      : `${name}: the sandbox bring-up deploys it; restart the sandbox`,
  )
}

const COMMANDS: Record<string, () => Promise<void>> = {
  list,
  balance,
  account,
  "add": () => startMove("in"),
  "withdraw": () => startMove("out"),
  send,
  "sipa-send": sipaSend,
  "sipa-rows": sipaRows,
  moves,
  recover,
  "add-bridge": addBridge,
}

async function main(): Promise<void> {
  const command = COMMANDS[positionals[0] ?? ""]
  if (!command) throw new Error(`usage: positions ${Object.keys(COMMANDS).join("|")}`)
  await command()
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    const code = error instanceof WalletError ? `${error.code}: ` : ""
    console.error(`${code}${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  },
)
