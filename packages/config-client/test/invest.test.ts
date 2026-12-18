import { describe, expect, it } from "vitest"
import { configProfileSchema, parseConfigProfile } from "../src/schema.js"
import { investDoc } from "./fixture.js"

describe("invest", () => {
  const at = (...path: (string | number)[]) => ["versions", "0.0.2", ...path]
  const edited = (edit: (version: any) => void) => {
    const doc = investDoc()
    edit(doc.versions["0.0.2"])
    return doc
  }
  const issues = (doc: unknown) => {
    const parsed = configProfileSchema.safeParse(doc)
    expect(parsed.success).toBe(false)
    return parsed.error!.issues
  }

  it("carries each investing asset, its list and its words, under kinds a later build may add", () => {
    const doc = edited((version) => {
      version.portals.invest[1] = {
        ...version.portals.invest[1],
        conversion: "UniswapV4",
        price: { kind: "uniswapV4Pool", poolId: "0x01", quote: "eth" },
      }
    })
    const version = doc.versions["0.0.2"]
    expect(parseConfigProfile(doc).versions["0.0.2"]).toMatchObject({
      portals: version.portals,
      invest: version.invest,
      investCopy: version.investCopy,
    })
  })

  it("carries a paragraph about an asset", () => {
    const description = "d".repeat(600)
    const doc = edited((version) => {
      version.investCopy.weth = { ...version.investCopy.weth, description }
    })
    expect(parseConfigProfile(doc).versions["0.0.2"]).toMatchObject({
      investCopy: { weth: { description } },
    })
  })

  it("carries the pool an asset trades on", () => {
    const pool = "0x5BDF8F913023afE0B248582C247f90406dF3463a"
    const doc = edited((version) => {
      version.portals.invest[0] = { ...version.portals.invest[0], conversion: "Curve", pool }
    })
    expect(parseConfigProfile(doc).versions["0.0.2"]).toMatchObject({
      portals: {
        invest: [
          expect.objectContaining({ id: "weth", conversion: "Curve", pool }),
          expect.anything(),
        ],
      },
    })
  })

  it("carries an asset that is only deposited and withdrawn, priced by a source of its own", () => {
    const direct = {
      id: "weth",
      portal: "0x5E6142c98D83c8D14b09668d90583E940A646458",
      price: { kind: "defillama", coin: "ethereum:0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" },
    }
    const doc = edited((version) => (version.portals.invest[0] = direct))
    expect(parseConfigProfile(doc).versions["0.0.2"]).toMatchObject({
      portals: { invest: [direct, doc.versions["0.0.2"].portals.invest[1]] },
    })
  })

  it.each<[string, (v: any) => void, (string | number)[], RegExp?]>([
    [
      "a swap path with no base",
      (v: any) => {
        delete v.portals.invest[1].base
        delete v.portals.invest[1].conversion
      },
      at("portals", "invest", 1, "path"),
      /a path and no base/,
    ],
    [
      "a conversion with no base",
      (v: any) => delete v.portals.invest[0].base,
      at("portals", "invest", 0, "conversion"),
      /a conversion and no base/,
    ],
    [
      "a pool with no base",
      (v: any) => {
        delete v.portals.invest[1].base
        delete v.portals.invest[1].conversion
        delete v.portals.invest[1].path
        v.portals.invest[1].pool = "0x5BDF8F913023afE0B248582C247f90406dF3463a"
      },
      at("portals", "invest", 1, "pool"),
      /a pool and no base/,
    ],
    [
      "a pool that is no address",
      (v: any) => (v.portals.invest[0].pool = "curve"),
      at("portals", "invest", 0, "pool"),
    ],
    [
      "a base with no conversion",
      (v: any) => delete v.portals.invest[0].conversion,
      at("portals", "invest", 0, "conversion"),
      /a base with no conversion/,
    ],
    [
      "an Invest id twice",
      (v: any) => (v.portals.invest[1].id = "weth"),
      at("portals", "invest", 1, "id"),
      /two Invest portals weth/,
    ],
    [
      "a listed asset twice",
      (v: any) => (v.invest = ["weth", "wbtc", "weth"]),
      at("invest", 2),
      /weth twice/,
    ],
    [
      "an Invest id that is a savings id",
      (v: any) => (v.portals.invest[0].id = "steakusdc"),
      at("portals", "invest", 0, "id"),
      /as savings and as Invest/,
    ],
    [
      "an Invest portal over itself",
      (v: any) => (v.portals.invest[0].base = v.portals.invest[0].portal),
      at("portals", "invest", 0, "base"),
      /over itself/,
    ],
    [
      "an Invest portal that is a Main portal",
      (v: any) => (v.portals.invest[0].portal = v.oxide.portal.toLowerCase()),
      at("portals", "invest", 0, "portal"),
      /as Main and as Invest/,
    ],
    [
      "an Invest portal that is a savings portal",
      (v: any) => (v.portals.invest[0].portal = v.portals.savings[0].portal),
      at("portals", "invest", 0, "portal"),
      /as savings and as Invest/,
    ],
    [
      "an Invest portal that another Invest asset has",
      (v: any) => (v.portals.invest[1].portal = v.portals.invest[0].portal.toLowerCase()),
      at("portals", "invest", 1, "portal"),
      /as two Invest assets/,
    ],
    [
      "a base that is not a Main portal",
      (v: any) => (v.portals.invest[1].base = v.portals.savings[0].portal),
      at("portals", "invest", 1, "base"),
      /portals\.main does not name/,
    ],
    [
      "an Invest id among the holdings",
      (v: any) => (v.holdings = ["steakusdc", "wbtc"]),
      at("holdings", 1),
      /Invest asset wbtc as a holding/,
    ],
    [
      "a listed asset that portals.invest does not name",
      (v: any) => (v.invest = ["weth", "aztec"]),
      at("invest", 1),
      /aztec, which portals\.invest does not name/,
    ],
    [
      "a listed asset without words",
      (v: any) => delete v.investCopy.wbtc,
      at("investCopy"),
      /wbtc with no words/,
    ],
    [
      "a list without portals.invest",
      (v: any) => delete v.portals.invest,
      at("invest"),
      /no portals\.invest/,
    ],
    [
      "a list without portals",
      (v: any) => {
        delete v.portals
        delete v.holdings
      },
      at("invest"),
      /no portals\.invest/,
    ],
    [
      "an empty path",
      (v: any) => (v.portals.invest[0].path = []),
      at("portals", "invest", 0, "path"),
    ],
    [
      "a path of five hops",
      (v: any) => (v.portals.invest[0].path = Array(5).fill(v.portals.invest[0].path[0])),
      at("portals", "invest", 0, "path"),
    ],
    [
      "a fee tier of 0",
      (v: any) => (v.portals.invest[0].path[0].fee = 0),
      at("portals", "invest", 0, "path", 0, "fee"),
    ],
    [
      "a fee tier of 100%",
      (v: any) => (v.portals.invest[0].pairs[0].fee = 1_000_000),
      at("portals", "invest", 0, "pairs", 0, "fee"),
    ],
    [
      "a slippage above 10%",
      (v: any) => (v.portals.invest[0].maxSlippageBps = 1001),
      at("portals", "invest", 0, "maxSlippageBps"),
    ],
    [
      "five direct pairs",
      (v: any) => (v.portals.invest[0].pairs = Array(5).fill(v.portals.invest[0].pairs[0])),
      at("portals", "invest", 0, "pairs"),
    ],
    [
      "a direct pair that is no address",
      (v: any) => (v.portals.invest[0].pairs[0].token = "wbtc"),
      at("portals", "invest", 0, "pairs", 0, "token"),
    ],
    [
      "an empty provider",
      (v: any) => (v.investCopy.wbtc.provider = ""),
      at("investCopy", "wbtc", "provider"),
    ],
    [
      "an empty terms list",
      (v: any) => (v.investCopy.weth.terms = []),
      at("investCopy", "weth", "terms"),
    ],
    [
      "an about over 80 characters",
      (v: any) => (v.investCopy.weth.about = "a".repeat(81)),
      at("investCopy", "weth", "about"),
    ],
    [
      "a description over 600 characters",
      (v: any) => (v.investCopy.weth.description = "d".repeat(601)),
      at("investCopy", "weth", "description"),
    ],
    [
      "a price without a kind",
      (v: any) => (v.portals.invest[0].price = { feed: "0x01" }),
      at("portals", "invest", 0, "price", "kind"),
    ],
    [
      "a symbol that is not a token symbol",
      (v: any) => (v.investCopy.weth.symbol = "Ξ"),
      at("investCopy", "weth", "symbol"),
    ],
  ])("refuses %s", (_, edit, path, message) => {
    const expected = message ? { path, message: expect.stringMatching(message) } : { path }
    expect(issues(edited(edit))).toContainEqual(expect.objectContaining(expected))
  })
})
