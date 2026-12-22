// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { InvestLineFigures } from "@obsidion/front-core/headless"
import { EXECUTOR_UNWRAP_BRIDGE } from "@obsidion/sdk"
import {
  selectInvestDestinations,
  selectInvestSources,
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
/** A second investing asset on wrapped ether's exit. */
const SECOND = line("eth2", EXECUTOR_UNWRAP_BRIDGE, 10n ** 18n)

describe("selectInvestSources", () => {
  it.each([
    ["held wrapped ether", [ETH, OTHER], OPEN, ["eth"]],
    ["every held asset with an exit", [ETH, OTHER, SECOND], OPEN, ["eth", "eth2"]],
    ["wrapped ether with nothing held", [EMPTY_ETH], OPEN, []],
    ["units not read yet", [UNREAD_ETH], OPEN, []],
    ["an asset with no exit", [OTHER], OPEN, []],
    ["a donation", [ETH], { donation: true, etherfiCash: false }, []],
    ["an ether.fi Cash address", [ETH], { donation: false, etherfiCash: true }, []],
  ])("offers for %s", (_name, lines, payee, offered) => {
    expect(selectInvestSources(lines, payee).map((l) => l.asset.id)).toEqual(offered)
  })
})

describe("selectWithdrawSource", () => {
  it.each([
    ["nothing picked", [ETH], undefined, OPEN, "wallet"],
    ["held wrapped ether picked", [ETH], "eth", OPEN, "eth"],
    // A withdrawal on its way empties the balance: its steps stay up.
    ["picked wrapped ether once emptied", [EMPTY_ETH], "eth", OPEN, "eth"],
    ["a picked asset no longer read", [OTHER], "eth", OPEN, "wallet"],
    ["a picked asset with no exit", [OTHER], "btc", OPEN, "wallet"],
    ["a second picked asset with an exit", [ETH, SECOND], "eth2", OPEN, "eth2"],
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
})

describe("withdrawSourceDestination", () => {
  it.each([
    ["locks wrapped ether to ETH on Ethereum", "eth", { chainId: L1, coin: "ETH" }],
    ["locks a second asset to its exit's coin on Ethereum", "eth2", { chainId: L1, coin: "ETH" }],
    ["leaves Wallet's route to the picker", undefined, undefined],
  ])("%s", (_name, picked, destination) => {
    const source = selectWithdrawSource([ETH, SECOND], picked, OPEN)
    expect(withdrawSourceDestination(source, L1)).toEqual(destination)
  })
})

describe("selectInvestDestinations", () => {
  const chain = (chainId: number, ethOut?: true) => ({
    chainId,
    name: `Chain ${chainId}`,
    etaMinutes: 2,
    ...(ethOut && { ethOut }),
  })
  const ETHEREUM = { chainId: 1, name: "Ethereum" }

  it("offers Ethereum, then each Across chain the profile marks that Across pays ether on", () => {
    const config = {
      features: {
        across: {
          apiUrl: "https://across.test",
          // Base takes ether; Optimism is not marked; 999 is marked, but Across pays no ether there.
          chains: [chain(8453, true), chain(10), chain(999, true)],
        },
      },
    }
    expect(selectInvestDestinations(config, ETHEREUM)).toEqual([ETHEREUM, chain(8453)])
  })

  it("offers Ethereum alone without Across", () => {
    expect(selectInvestDestinations({ features: {} }, ETHEREUM)).toEqual([ETHEREUM])
  })
})
