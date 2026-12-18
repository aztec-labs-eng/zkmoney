// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { InvestLineFigures } from "@obsidion/front-core/headless"
import { EXECUTOR_UNWRAP_BRIDGE } from "@obsidion/sdk"
import {
  selectEthSources,
  selectWithdrawSource,
  withdrawSourceDestination,
} from "../../../src/flows/withdraw/withdrawSource"

const L1 = 11_155_111
const OPEN = { donation: false, etherfiCash: false }

const line = (id: string, bridgeKey: string | undefined, units: bigint | undefined) =>
  ({ asset: { id, held: { tuple: { bridgeKey } } }, units } as InvestLineFigures)

const ETH = line("eth", EXECUTOR_UNWRAP_BRIDGE, 5n * 10n ** 17n)
const EMPTY_ETH = line("eth", EXECUTOR_UNWRAP_BRIDGE, 0n)
const UNREAD_ETH = line("eth", EXECUTOR_UNWRAP_BRIDGE, undefined)
const OTHER = line("btc", "wbtc", 10n ** 8n)

describe("selectEthSources", () => {
  it.each([
    ["held wrapped ether", [ETH, OTHER], OPEN, ["eth"]],
    ["wrapped ether with nothing held", [EMPTY_ETH], OPEN, []],
    ["units not read yet", [UNREAD_ETH], OPEN, []],
    ["an asset that does not leave as ETH", [OTHER], OPEN, []],
    ["a donation", [ETH], { donation: true, etherfiCash: false }, []],
    ["an ether.fi Cash address", [ETH], { donation: false, etherfiCash: true }, []],
  ])("offers for %s", (_name, lines, payee, offered) => {
    expect(selectEthSources(lines, payee).map((l) => l.asset.id)).toEqual(offered)
  })
})

describe("selectWithdrawSource", () => {
  it.each([
    ["nothing picked", [ETH], undefined, OPEN, "wallet"],
    ["held wrapped ether picked", [ETH], "eth", OPEN, "eth"],
    // A withdrawal on its way empties the balance: its steps stay up.
    ["picked wrapped ether once emptied", [EMPTY_ETH], "eth", OPEN, "eth"],
    ["a picked asset no longer read", [OTHER], "eth", OPEN, "wallet"],
    ["a picked asset that does not leave as ETH", [OTHER], "btc", OPEN, "wallet"],
    [
      "a picked asset for a donation",
      [ETH],
      "eth",
      { donation: true, etherfiCash: false },
      "wallet",
    ],
    [
      "a picked asset for ether.fi Cash",
      [ETH],
      "eth",
      { donation: false, etherfiCash: true },
      "wallet",
    ],
  ])("draws on %s", (_name, lines, picked, payee, drawn) => {
    const source = selectWithdrawSource(lines, picked, payee)
    expect(source.kind === "invest" ? source.line.asset.id : source.kind).toBe(drawn)
  })

  it("draws on the picked line as it reads now", () => {
    const source = selectWithdrawSource([ETH], "eth", OPEN)
    expect(source.kind === "invest" && source.line.units).toBe(ETH.units)
  })
})

describe("withdrawSourceDestination", () => {
  it("locks an investing asset to ETH on Ethereum", () => {
    expect(withdrawSourceDestination({ kind: "invest", line: ETH }, L1)).toEqual({
      chainId: L1,
      coin: "ETH",
    })
  })

  it("leaves Wallet's route to the picker", () => {
    expect(withdrawSourceDestination({ kind: "wallet" }, L1)).toBeUndefined()
  })
})
