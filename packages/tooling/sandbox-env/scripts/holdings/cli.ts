/**
 * `pnpm holdings <command>`: moves the sandbox account's funds between Main and the holdings the
 * sandbox serves, through the wallet's moves engine. This file parses arguments and prints.
 */
import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import type { Holding, OxideBridge } from "@obsidion/core/oxide"
import { erc4626Abi, formatUnits, type Address } from "viem"
import { createAccount, fundAccount, openAccount, type AccountEnv } from "./account.js"
import { baseUnits, parseCommand, type Command } from "./args.js"
import {
  holdingOf,
  listHoldings,
  listMoves,
  moveState,
  readBalances,
  recoverMove,
  settledMove,
  startMove,
  startVaultSwap,
} from "./commands.js"
import { readServed, servedProfileUrl, type Served } from "./served.js"
import { openSession, type HoldingsSession, type TokenFacts } from "./session.js"
import { isDeploymentWeth } from "../lib/sandboxWeth.js"
import { bridgeId } from "../sandboxManifest.js"
import { HOLDINGS_STATE_DIR } from "../sandboxPaths.js"

const USAGE = `holdings <command> [--account <alias>]
  list                                          the holdings the account sees
  balance [--holding <id>]                      Main's balance and each holding's
  in  --holding <id> --amount <n> [--no-wait]   move funds from Main into a holding
  out --holding <id> --amount <n> [--no-wait]   move a holding's shares back to Main
  swap --from <id> --into <id> --amount <n> [--no-wait]
                                                move a holding's shares into another holding
  moves                                         every move and where it stands
  recover --id <id> [--to <address>]            send a stalled move's funds back on L1
  account create [--replace]                    make and save the sandbox account
  account fund --amount <n> [--bridge <row>]    mint Main's L1 token, or the row's, and deposit it
  account balance [--bridge <row>]              the account's private balance on Main's bridge, or the row's`

const out = (line: string) => console.log(line)
const show = (amount: bigint, token: TokenFacts) =>
  `${formatUnits(amount, token.decimals)} ${token.symbol}`

async function tokensOf(session: HoldingsSession, holding: Pick<Holding, "base" | "held">) {
  const [base, held] = await Promise.all([
    session.token(holding.base.underlying as Address),
    session.token(holding.held.underlying as Address),
  ])
  return { base, held }
}

/** The token a vault's shares redeem for: the base's, or the one a conversion turns it into. */
const assetOf = (session: HoldingsSession, vault: string) =>
  session.l1.readContract({ address: vault as Address, abi: erc4626Abi, functionName: "asset" })

async function printBalances(session: HoldingsSession, holdingId?: string) {
  const { main, holdings } = await readBalances(session, holdingId)
  out(`Main: ${show(main, await session.token(session.served.main.underlying as Address))}`)
  for (const { line, shares, value } of holdings) {
    const { held } = await tokensOf(session, line)
    const asset = await session.token(await assetOf(session, line.held.underlying))
    out(`${line.id}: ${show(shares, held)}, worth ${show(value, asset)}`)
  }
}

async function move(session: HoldingsSession, command: Command & { name: "in" | "out" }) {
  const { name: direction, holding } = command
  const target = holdingOf(session, holding)
  const { base, held } = await tokensOf(session, target)
  const amount = baseUnits(command.amount, direction === "in" ? base : held)
  await printBalances(session, holding)
  const quote = await session.quote(holding, direction, amount).read()
  // As the wallet's sheet reads a quote: the cost is the value moved less what the route nets.
  const value = direction === "in" ? amount : quote.expectedOut
  const lands = direction === "in" ? show(quote.expectedOut, held) : show(quote.conversionOut, base)
  const fee = show(quote.withdrawalFee, base)
  out(`quote: lands ${lands}`)
  // Across a conversion to a token of other decimals, such as Psm's USDC, the value and what the
  // route nets are in different units.
  const asset = await session.token(await assetOf(session, target.held.underlying))
  if (asset.decimals === base.decimals)
    out(`  costs ${show(value - quote.conversionOut, base)}, withdrawal fee ${fee} of it`)
  const { id } = await startMove(session, direction, holding, amount, quote)
  await follow(session, id, command.wait)
  if (command.wait) await printBalances(session, holding)
}

/** Prints where move `id` stands, and with `wait` each change until it settles. */
async function follow(session: HoldingsSession, id: string, wait: boolean) {
  const state = moveState(session, id)
  const printState = () => out(`move ${id}: ${state.get() ?? "unsaved"}`)
  printState()
  if (!wait) return
  const off = state.subscribe(printState)
  await settledMove(session, id).finally(off)
  if (state.get() !== "done") process.exitCode = 1
}

async function vaultSwapHoldings(session: HoldingsSession, command: Command & { name: "swap" }) {
  const { from, into } = command
  const [source, destination] = [holdingOf(session, from), holdingOf(session, into)]
  const [{ held }, lands] = await Promise.all([
    tokensOf(session, source),
    tokensOf(session, destination),
  ])
  const amount = baseUnits(command.amount, held)
  await printBalances(session)
  const { id, quote } = await startVaultSwap(session, from, into, amount)
  // The swap's quote is the one its burn was built on.
  if (quote) {
    const [expected, least] = [quote.expectedOut, quote.minOut].map((n) => show(n, lands.held))
    out(`quote: lands ${expected}, at least ${least}`)
  }
  await follow(session, id, command.wait)
  if (command.wait) await printBalances(session)
}

type SessionCommand = Exclude<Command, { name: `account ${string}` }>

async function run(session: HoldingsSession, command: SessionCommand) {
  switch (command.name) {
    case "list":
      for (const line of await listHoldings(session)) {
        const { base, held } = await tokensOf(session, line)
        const tokens = [
          `base ${base.symbol} ${line.base.underlying}`,
          `held ${held.symbol} ${line.held.underlying}`,
        ]
        const moves = line.exitOnly ? "closed" : "open"
        out(`${line.id}: rail ${line.rail}, ${tokens.join(", ")}, moves in ${moves}`)
      }
      return
    case "balance":
      return printBalances(session, command.holding)
    case "in":
    case "out":
      return move(session, command)
    case "swap":
      return vaultSwapHoldings(session, command)
    case "moves":
      for (const { move: m, state } of await listMoves(session)) {
        // A move of a holding the deployment no longer names keeps its base units.
        const known = session.served.holdings.holdings.find((h) => h.id === m.holdingId)
        const tokens = known && (await tokensOf(session, known))
        const source = m.direction === "in" ? tokens?.base : tokens?.held
        const amount = source ? show(m.amount, source) : `${m.amount} base units`
        const started = new Date(m.startTime).toISOString()
        const route = m.intoHoldingId ? `${m.holdingId} → ${m.intoHoldingId}` : m.holdingId
        out(`${m.id}: ${m.direction} ${route}, ${amount}, ${state.kind}, ${started}`)
      }
      return
    case "recover":
      return out(`recovered in ${await recoverMove(session, command.id, command.to)}`)
    default:
      return command satisfies never
  }
}

/** The pinned deployment's bridge whose row key is `row`, such as `weth`; Main's without one. */
function rowBridge(served: Served, row: string | undefined): OxideBridge {
  if (row === undefined) return served.main
  const id = bridgeId(row, served.deployment.label)
  const bridge = served.deployment.bridges.find((candidate) => candidate.id === id)
  if (!bridge)
    throw new WalletError("config.invalid", `--bridge ${row} names no bridge of the deployment`)
  return bridge
}

function parsed(argv: readonly string[]): Command {
  try {
    return parseCommand(argv)
  } catch (error) {
    console.error(USAGE)
    throw error
  }
}

async function main(argv: readonly string[]) {
  const command = parsed(argv)
  const env: AccountEnv = {
    stateDir: HOLDINGS_STATE_DIR,
    served: await readServed(servedProfileUrl()),
  }
  if (command.name === "account create") {
    const { address } = await createAccount(env, command.alias, command.replace)
    return out(`account ${command.alias}: ${address}`)
  }
  if (command.name === "account fund") {
    const opened = await openAccount(env, command.alias)
    try {
      const bridge = rowBridge(env.served, command.bridge)
      const token = await (await opened.tokenService(bridge)).fetchTokenInformation()
      // WETH has no mint: the depositor wraps ETH.
      const wrap = isDeploymentWeth(env.served.deployment, bridge.underlying)
      await fundAccount(opened, bridge, baseUnits(command.amount, token), { wrap })
      return out(`funded ${command.amount} ${token.symbol}`)
    } finally {
      await opened.close()
    }
  }
  if (command.name === "account balance") {
    const opened = await openAccount(env, command.alias)
    try {
      const service = await opened.tokenService(rowBridge(env.served, command.bridge))
      const token = await service.fetchTokenInformation()
      return out(`${command.bridge ?? "Main"}: ${show(await service.getBalance(), token)}`)
    } finally {
      await opened.close()
    }
  }
  const session = await openSession(env, command.alias, { now: Date.now, pace: createPace() })
  try {
    await run(session, command)
  } finally {
    await session.close()
  }
}

main(process.argv.slice(2)).then(
  () => process.exit(),
  (error: unknown) => {
    console.error(error instanceof WalletError ? `${error.code}: ${error.message}` : error)
    process.exit(1)
  },
)
