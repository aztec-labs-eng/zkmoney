/**
 * Moves a sandbox zk.money account's DAI into a position by its tag, and back, through
 * front-core's Positions service.
 *
 * Usage: pnpm --filter @obsidion/sandbox-env positions <command>
 *   list                                     vaults.json's positions and whether each can be moved into
 *   account create [--replace]               the account the other commands use
 *   account fund --amount <DAI>              deposits sandbox DAI to it
 *   balance [--position <tag>]               its DAI and positions, a vault's shares valued in its asset
 *   add --to <tag> --amount <DAI>            moves DAI into the position
 *   withdraw --from <tag> --amount <amount|all>
 *                                            moves the position back to DAI
 *   moves [--position <tag>]                 settles what it can, then lists the moves
 *   recover --from <tag> --id <id> [--to-l1 <address>]
 *                                            takes a move back to L1 while its route reverts
 *   add-bridge --position <tag>              says what a position without its bridge needs
 * A position's tag is its `vaults.json` tag. Every command takes --account <alias> (default
 * `default`); add, withdraw and moves take --wait <s> (default 300), how long to settle before
 * returning.
 */
import { parseArgs } from "node:util"
import { waitForMoveState } from "@obsidion/front-core/positions"
import type {
  PositionBalance,
  PositionMoveRecord,
  PositionSummary,
} from "@obsidion/front-core/positions"
import { selectPositionMoveState, WalletError } from "@obsidion/front-core/positions"
import type { WithdrawalRecord } from "@obsidion/front-core/positions"
import { VaultCapacityError } from "@obsidion/sdk"
import { erc20Abi, formatUnits, parseUnits } from "viem"
import type { Address, PublicClient } from "viem"
import { readSandboxVaults } from "../lib/sandboxVaults.js"
import type { SandboxVault } from "../lib/sandboxVaults.js"
import { createAccount, readStoredAccount, recoveryAddress } from "./account.js"
import { fundAccount, openPositionsSession, sandboxPositions } from "./session.js"
import type { Opened } from "./session.js"
import { vaultFeatureId, vaultRows } from "./vaultRows.js"

const DEFAULT_WAIT_S = 300

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "account": { type: "string", default: "default" },
    "to": { type: "string" },
    "from": { type: "string" },
    "position": { type: "string" },
    // The tag's flag before `--to`, `--from` and `--position`; dropped after one release.
    "vault": { type: "string" },
    "amount": { type: "string" },
    "id": { type: "string" },
    "to-l1": { type: "string" },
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

/** The position tag `--<flag>` names, or the `--vault` alias does. */
const tagFlag = (flag: "to" | "from" | "position") => values[flag] ?? values.vault
const requiredTag = (flag: "to" | "from" | "position") => required(tagFlag(flag), `--${flag}`)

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

interface Unit {
  symbol: string
  decimals: number
}

const MAIN: Unit = { symbol: "DAI", decimals: 18 }

const shown = (value: bigint, unit: Unit) => `${formatUnits(value, unit.decimals)} ${unit.symbol}`

async function token(l1: PublicClient, address: Address): Promise<Unit> {
  const read = <F extends "symbol" | "decimals">(functionName: F) =>
    l1.readContract({ address, abi: erc20Abi, functionName })
  const [symbol, decimals] = await Promise.all([read("symbol"), read("decimals")])
  return { symbol, decimals }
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

async function withPositions(run: (opened: Opened) => Promise<void>): Promise<void> {
  readStoredAccount(alias)
  const opened = await openPositionsSession(alias)
  try {
    await run(opened)
  } finally {
    await opened.close()
  }
}

/** The feature of the position `tag` names. */
const featureOf = (opened: Opened, tag: string) => vaultFeatureId(opened.deployment, tag)

/**
 * What a position's amounts print in: `position` is its token as the row presents it, `asset` what
 * a vault's shares are worth in.
 */
async function unitsOf(opened: Opened, balance: PositionBalance) {
  const row = readSandboxVaults().find((v) => featureOf(opened, v.tag) === balance.featureId)
  const [read, asset] = await Promise.all([
    token(opened.session.l1, balance.token),
    token(opened.session.l1, balance.asset),
  ])
  return { position: { ...read, symbol: row?.symbol ?? read.symbol }, asset }
}

/** A position no longer ready to move prints its amounts in base units. */
const BASE_UNITS: Unit = { symbol: "base units", decimals: 0 }

async function moveUnits(opened: Opened, featureId: string) {
  const ready = opened.positions
    .list()
    .some((p) => p.featureId === featureId && p.availability === "ready")
  if (!ready) return { position: BASE_UNITS, asset: BASE_UNITS }
  return unitsOf(opened, await opened.positions.balance(featureId))
}

async function printBalances(opened: Opened, tags: readonly string[]): Promise<void> {
  const { positions, session } = opened
  const main = await (await session.tokenService(opened.main)).getBalance()
  log(`account ${alias} ${session.account.getAddress()}`)
  log(`  ${MAIN.symbol}      ${formatUnits(main, MAIN.decimals)}`)
  for (const tag of tags) {
    const b = await positions.balance(featureOf(opened, tag))
    const { position, asset } = await unitsOf(opened, b)
    const value = b.kind === "vault" ? ` = ${shown(b.value, asset)}` : ""
    log(`  ${tag}: ${shown(b.amount, position)}${value}`)
  }
}

/** The tags of the positions ready to move. */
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
    printBalances(opened, tagFlag("position") ? [tagFlag("position")!] : readyNames(opened)),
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
  const amount = parseUnits(required(values.amount, "--amount"), 18)
  await withPositions(async (opened) => {
    log(`depositing ${formatUnits(amount, 18)} DAI to ${opened.session.account.getAddress()}...`)
    await fundAccount(opened, amount)
    await printBalances(opened, [])
  })
}

function withdrawalOf(opened: Opened, id: string): WithdrawalRecord | undefined {
  return opened.positions.withdrawals.get().records.find((r) => r.localId === id)
}

async function printMove(opened: Opened, move: PositionMoveRecord): Promise<void> {
  const withdrawal = withdrawalOf(opened, move.id)
  const state = withdrawal ? selectPositionMoveState(move, withdrawal, Date.now()) : undefined
  const { quote } = move
  const { position, asset } = await moveUnits(opened, move.featureId)
  const into = move.direction === "in"
  const [source, routedOut, arrives] = into ? [MAIN, position, position] : [position, asset, MAIN]
  log(`move ${move.direction} ${move.featureId}`)
  log(`  id            ${move.id}`)
  log(`  amount        ${shown(move.amount, source)}`)
  if (quote) {
    log(`  relayer tip   ${shown(quote.relayerTip, source)}`)
    log(`  routed        ${shown(quote.routed, source)}`)
    log(`  expected out  ${shown(quote.expectedOut, routedOut)}`)
    log(`  min out       ${shown(quote.minOut, routedOut)}`)
  }
  if (move.replayedFrom) log(`  replayed from ${move.replayedFrom}`)
  log(`  route         ${move.route.steps.join(" -> ")}`)
  log(`  payload       ${move.route.payloadBytes} bytes`)
  if (withdrawal?.l2TxHash) {
    log(`  L2 burn       ${withdrawal.l2TxHash} (block ${withdrawal.blockNumber ?? "?"})`)
  }
  if (move.l1?.releaseTx) log(`  L1 release    ${move.l1.releaseTx}`)
  if (move.deposit) log(`  deposit       ${shown(move.deposit.amount, arrives)}`)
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
  const name = requiredTag(direction === "in" ? "to" : "from")
  const amountArg = required(values.amount, "--amount")
  if (values["to-l1"]) throw new Error("--to-l1 is recover's: a move settles on L2")
  await withPositions(async (opened) => {
    const { positions } = opened
    const featureId = featureOf(opened, name)
    const held = await positions.balance(featureId)
    const amount =
      direction === "out"
        ? amountArg === "all"
          ? held.amount
          : parseUnits(amountArg, (await token(opened.session.l1, held.token)).decimals)
        : parseUnits(amountArg, MAIN.decimals)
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

async function moves(): Promise<void> {
  await withPositions(async (opened) => {
    await opened.settle()
    const records = opened.positions.moves.get().records.filter((m) => {
      const tag = tagFlag("position")
      return !tag || m.featureId === featureOf(opened, tag)
    })
    if (!records.length) log(`account ${alias} has no moves`)
    for (const move of records) await printMove(opened, move)
  })
}

async function recover(): Promise<void> {
  if (values.to) throw new Error("recover takes the L1 recipient as --to-l1")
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
    log(`${name} already has its share bridge: ${row.summary.featureId}`)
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
