/** The `holdings` command line, parsed. Amounts stay as typed: the token's decimals scale them. */
import { parseArgs } from "node:util"
import { WalletError } from "@obsidion/core/errors"
import { isAddress, parseUnits, type Address } from "viem"

export type Command = { alias: string } & (
  | { name: "list" | "moves" }
  | { name: "balance"; holding?: string }
  | { name: "in" | "out"; holding: string; amount: string; wait: boolean }
  | { name: "swap"; from: string; into: string; amount: string; wait: boolean }
  | { name: "recover"; id: string; to?: Address }
  | { name: "account create"; replace: boolean }
  | { name: "account fund"; amount: string; bridge?: string }
  | { name: "account balance"; bridge?: string }
)

const refuse = (why: string): never => {
  throw new WalletError("config.invalid", why)
}

function flags(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        "account": { type: "string", default: "default" },
        "holding": { type: "string" },
        "from": { type: "string" },
        "into": { type: "string" },
        "amount": { type: "string" },
        "id": { type: "string" },
        "to": { type: "string" },
        "bridge": { type: "string" },
        "no-wait": { type: "boolean", default: false },
        "replace": { type: "boolean", default: false },
      },
    })
  } catch (cause) {
    throw new WalletError("config.invalid", "unknown or malformed option", { cause })
  }
}

export function parseCommand(argv: readonly string[]): Command {
  const { values, positionals } = flags(argv)
  const name = positionals.join(" ")
  const alias = values.account
  // The alias names files under the state dir.
  if (!/^[\w-]+$/.test(alias)) refuse(`--account ${alias} is not a name`)
  const need = (flag: "holding" | "from" | "into" | "amount" | "id") =>
    values[flag] ?? refuse(`${name} needs --${flag}`)
  const amount = () => {
    const typed = need("amount")
    return /^\d+(\.\d+)?$/.test(typed) ? typed : refuse(`--amount ${typed} is not an amount`)
  }
  // A forwarding-table row key, as a bridge's ID carries it.
  const bridge = () => {
    const row = values.bridge
    return row === undefined || /^[a-z0-9]+$/.test(row) ? row : refuse(`--bridge ${row} is no row`)
  }
  switch (name) {
    case "list":
    case "moves":
      return { alias, name }
    case "balance":
      return { alias, name, holding: values.holding }
    case "in":
    case "out":
      return { alias, name, holding: need("holding"), amount: amount(), wait: !values["no-wait"] }
    case "swap":
      return {
        alias,
        name,
        from: need("from"),
        into: need("into"),
        amount: amount(),
        wait: !values["no-wait"],
      }
    case "recover": {
      const { to } = values
      if (to !== undefined && !isAddress(to)) return refuse(`--to ${to} is not an L1 address`)
      return { alias, name, id: need("id"), to }
    }
    case "account create":
      return { alias, name, replace: values.replace }
    case "account fund":
      return { alias, name, amount: amount(), bridge: bridge() }
    case "account balance":
      return { alias, name, bridge: bridge() }
    default:
      return refuse(`unknown command: ${name || "(none)"}`)
  }
}

/** The typed amount in base units; refuses digits the token's decimals cannot hold, and zero. */
export function baseUnits(typed: string, token: { symbol: string; decimals: number }): bigint {
  const amount = parseUnits(typed, token.decimals)
  const fraction = (typed.split(".")[1] ?? "").replace(/0+$/, "")
  if (fraction.length > token.decimals || amount === 0n)
    return refuse(`${typed} is not an amount of ${token.symbol}`)
  return amount
}
