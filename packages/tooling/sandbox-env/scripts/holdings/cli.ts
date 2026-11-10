/**
 * `pnpm holdings <command>`: moves the sandbox account's funds between Main and the holdings the
 * sandbox serves, through the wallet's moves engine. This file parses arguments and prints.
 */
import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import type { Holding } from "@obsidion/core/oxide"
import { formatUnits, type Address } from "viem"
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
} from "./commands.js"
import { readServed } from "./served.js"
import { openSession, type HoldingsSession, type TokenFacts } from "./session.js"
import { HOLDINGS_STATE_DIR } from "../sandboxPaths.js"

const PROFILE_URL = process.env.CONFIG_PROFILE_URL ?? "http://localhost:8083/profiles/sandbox.json"

const USAGE = `holdings <command> [--account <alias>]
  list                                          the holdings the account sees
  balance [--holding <id>]                      Main's balance and each holding's
  in  --holding <id> --amount <n> [--no-wait]   move funds from Main into a holding
  out --holding <id> --amount <n> [--no-wait]   move a holding's shares back to Main
  moves                                         every move and where it stands
  recover --id <id> [--to <address>]            send a stalled move's funds back on L1
  account create [--replace]                    make and save the sandbox account
  account fund --amount <n>                     mint Main's L1 token and deposit it`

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

async function printBalances(session: HoldingsSession, holdingId?: string) {
  const { main, holdings } = await readBalances(session, holdingId)
  out(`Main: ${show(main, await session.token(session.served.main.underlying as Address))}`)
  for (const { line, shares, value } of holdings) {
    const { base, held } = await tokensOf(session, line)
    out(`${line.id}: ${show(shares, held)}, worth ${show(value, base)}`)
  }
}

async function move(session: HoldingsSession, command: Command & { name: "in" | "out" }) {
  const { name: direction, holding } = command
  const { base, held } = await tokensOf(session, holdingOf(session, holding))
  const amount = baseUnits(command.amount, direction === "in" ? base : held)
  await printBalances(session, holding)
  const quote = await session.quote(holding, direction, amount).read()
  // As the wallet's sheet reads a quote: the cost is the value moved less what the route nets.
  const value = direction === "in" ? amount : quote.expectedOut
  const lands = direction === "in" ? show(quote.expectedOut, held) : show(quote.conversionOut, base)
  const fee = show(quote.withdrawalFee, base)
  out(`quote: lands ${lands}`)
  out(`  costs ${show(value - quote.conversionOut, base)}, withdrawal fee ${fee} of it`)
  const { id } = await startMove(session, direction, holding, amount, quote)
  const state = moveState(session, id)
  const printState = () => out(`move ${id}: ${state.get() ?? "unsaved"}`)
  printState()
  if (!command.wait) return
  const off = state.subscribe(printState)
  await settledMove(session, id).finally(off)
  if (state.get() !== "done") process.exitCode = 1
  await printBalances(session, holding)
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
    case "moves":
      for (const { move: m, state } of await listMoves(session)) {
        // A move of a holding the deployment no longer names keeps its base units.
        const known = session.served.holdings.holdings.find((h) => h.id === m.holdingId)
        const tokens = known && (await tokensOf(session, known))
        const source = m.direction === "in" ? tokens?.base : tokens?.held
        const amount = source ? show(m.amount, source) : `${m.amount} base units`
        const started = new Date(m.startTime).toISOString()
        out(`${m.id}: ${m.direction} ${m.holdingId}, ${amount}, ${state.kind}, ${started}`)
      }
      return
    case "recover":
      return out(`recovered in ${await recoverMove(session, command.id, command.to)}`)
    default:
      return command satisfies never
  }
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
  const env: AccountEnv = { stateDir: HOLDINGS_STATE_DIR, served: await readServed(PROFILE_URL) }
  if (command.name === "account create") {
    const { address } = await createAccount(env, command.alias, command.replace)
    return out(`account ${command.alias}: ${address}`)
  }
  if (command.name === "account fund") {
    const opened = await openAccount(env, command.alias)
    try {
      const { main } = env.served
      const token = await (await opened.tokenService(main)).fetchTokenInformation()
      await fundAccount(opened, main, baseUnits(command.amount, token))
      return out(`funded ${command.amount} ${token.symbol}`)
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
