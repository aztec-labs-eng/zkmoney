import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { JSDOM } from "jsdom"
import { afterEach, describe, expect, it, vi } from "vitest"
import { fillCopy } from "../src/fillCopy"
import { balance, mountSavings } from "../src/home/savings/savings"
import { RATE_WINDOW_BLOCKS, yearlyRate } from "@obsidion/core/savingsRate"
import { readSavingsRate, vaultYearlyRate } from "../src/home/savings/savingsRate"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const html = fillCopy(readFileSync(join(root, "index.html"), "utf-8"))

describe("savings", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("keeps a ten-year result without year controls", () => {
    const { window } = new JSDOM(html)
    vi.stubGlobal("window", window)
    vi.stubGlobal("cancelAnimationFrame", () => {})
    vi.stubGlobal("requestAnimationFrame", () => 0)
    const document = window.document
    const section = document.querySelector<HTMLElement>("#savings")!
    const input = section.querySelector<HTMLInputElement>("[data-savings-monthly]")!
    const total = section.querySelector<HTMLElement>("[data-savings-total]")!
    expect(input.readOnly).toBe(true)
    mountSavings(section, true, () => new Promise(() => {}))
    expect(input.readOnly).toBe(false)

    expect(section.querySelector("[data-savings-years]")).toBeNull()
    expect(section.querySelector(".savings__year")).toBeNull()
    expect(section.querySelectorAll(".savings__ticks li")).toHaveLength(
      section.querySelectorAll(".savings__bar").length,
    )
    expect(total.textContent).toBe("$12,000.00")
    expect(balance(100, 120)).toBe(12000)
    expect(balance(200, 120)).toBe(24000)
  })

  it("starts with no rate, no earnings and no stale percentage", () => {
    const { window } = new JSDOM(html)
    vi.stubGlobal("window", window)
    vi.stubGlobal("cancelAnimationFrame", () => {})
    vi.stubGlobal("requestAnimationFrame", () => 0)
    const section = window.document.querySelector<HTMLElement>("#savings")!
    mountSavings(section, true, () => new Promise(() => {}))
    const rate = section.querySelector<HTMLElement>("[data-savings-rate-group]")!
    const growth = section.querySelector<HTMLElement>("[data-savings-growth]")!
    const earnKey = section.querySelector<HTMLElement>("[data-savings-earn-key]")!
    expect(rate.hidden).toBe(true)
    expect(growth.hidden).toBe(true)
    expect(earnKey.hidden).toBe(true)
    expect(section.querySelector("[data-savings-total]")?.textContent).toBe("$12,000.00")
    expect(section.textContent).not.toContain("3.8%")
    expect(section.textContent).not.toContain("$14,521")
    expect(section.textContent).not.toContain("$2,521")
  })

  it("shows the loaded rate and a live projection", async () => {
    const { window } = new JSDOM(html)
    vi.stubGlobal("window", window)
    vi.stubGlobal("cancelAnimationFrame", () => {})
    vi.stubGlobal("requestAnimationFrame", () => 0)
    const section = window.document.querySelector<HTMLElement>("#savings")!
    const rate = 38n * 10n ** 15n
    mountSavings(section, true, async () => rate)
    await Promise.resolve()
    await Promise.resolve()
    expect(section.querySelector<HTMLElement>("[data-savings-rate-group]")?.hidden).toBe(false)
    expect(section.querySelector("[data-savings-rate]")?.textContent).toBe("3.8%")
    expect(section.querySelector<HTMLElement>("[data-savings-growth]")?.hidden).toBe(false)
    expect(section.querySelector<HTMLElement>("[data-savings-earn-key]")?.hidden).toBe(false)
    expect(section.querySelector("[data-savings-total]")?.textContent).toBe("$14,521.35")
    expect(section.querySelector("[data-savings-earned]")?.textContent).toBe("+$2,521.35")
  })

  it("hides the rate and earnings again when the read fails", async () => {
    const { window } = new JSDOM(html)
    vi.stubGlobal("window", window)
    vi.stubGlobal("cancelAnimationFrame", () => {})
    vi.stubGlobal("requestAnimationFrame", () => 0)
    const section = window.document.querySelector<HTMLElement>("#savings")!
    mountSavings(section, true, async () => Promise.reject(new Error("offline")))
    await Promise.resolve()
    await Promise.resolve()
    expect(section.querySelector<HTMLElement>("[data-savings-rate-group]")?.hidden).toBe(true)
    expect(section.querySelector<HTMLElement>("[data-savings-growth]")?.hidden).toBe(true)
    expect(section.querySelector("[data-savings-total]")?.textContent).toBe("$12,000.00")
    expect(section.querySelector("[data-savings-earned]")?.textContent).toBe("+$0.00")
  })
})

describe("live rate math", () => {
  it("reads only a vault with a positive current and historical price", async () => {
    const calls: string[] = []
    const l1 = {
      async getBlockNumber() {
        return 100_000n
      },
      async readContract(args: { functionName: string; blockNumber?: bigint; address: string }) {
        calls.push(args.functionName)
        if (args.functionName === "decimals") return 18
        return args.blockNumber === undefined
          ? 1_100_000_000_000_000_000n
          : 1_000_000_000_000_000_000n
      },
    }
    const rate = await vaultYearlyRate(l1 as never, "0x0000000000000000000000000000000000000001")
    expect(rate).toBeGreaterThan(0n)
    expect(calls).toContain("convertToAssets")

    const none = await vaultYearlyRate(
      {
        ...l1,
        async readContract(args: { functionName: string }) {
          return args.functionName === "decimals" ? 18 : 0n
        },
      } as never,
      "0x0000000000000000000000000000000000000001",
    )
    expect(none).toBeUndefined()
  })
})

describe("readSavingsRate", () => {
  const MANIFEST_URL = "http://profile-oxide.test/sandbox.json"
  const PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334"
  const SKY_ID = "fea-sky-sandbox"
  const STEAK_ID = "fea-vault-steak"
  const SUSDS = `0x${"d2".repeat(20)}`
  const STEAK = `0x${"d4".repeat(20)}`
  const PRICE_NOW = 1_050_000_000_000_000_000n
  const STEAK_THEN = 1_045_000_000_000_000_000n
  const bridge = (key: string, token: string, portal: string, byte: string) => ({
    key,
    bridgeId: `brg-${key}-sandbox`,
    token,
    portal,
    l2Token: `0x${byte.repeat(32)}`,
    plainWithdrawalExecutor: `0x${byte.repeat(20)}`,
  })
  const profile = {
    profileId: "sandbox",
    network: "sandbox",
    publishedAt: "2026-08-12T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    shared: { l1ChainId: 31337, xmtpEnv: "local", rollupVersion: "1821665230" },
    current: "0.0.1",
    versions: {
      "0.0.1": {
        schemaVersion: "1",
        gitSha: "c".repeat(40),
        deployedAt: "2026-08-12T00:00:00.000Z",
        nodeUrl: "http://profile-node.test",
        l1RpcUrl: "http://profile-l1.test",
        accountServiceUrl: "http://profile-account.test",
        zkmoneyApiUrl: "http://profile-analytics.test",
        paylinkDomain: "http://profile-paylink.test",
        oxide: { manifestUrl: MANIFEST_URL, portal: PORTAL },
        holdings: [STEAK_ID],
        contracts: {
          accountFactory: { address: "0x2c5eabc1c0ff859900efbe47a55e8f171d6ac001" },
          obsidionAccountAlpha: { classId: `0x${"66".padStart(64, "0")}` },
          paylinkDirect: { classId: `0x${"6a".padStart(64, "0")}` },
        },
      },
    },
  }
  /** Sky on the pinned portal, and a vault the profile lists over it. */
  const manifest = {
    schemaVersion: "5",
    deployments: [
      {
        label: "sandbox",
        deployedAt: "2026-10-20T00:00:00.000Z",
        updatedAt: "2026-10-20T00:00:00.000Z",
        chainId: "31337",
        rollupVersion: "1821665230",
        enclaveUrl: "http://localhost:5071/rpc",
        features: {
          [SKY_ID]: {
            project: "sky",
            bridges: { sUsds: "brg-susds-sandbox", dai: "brg-dai-sandbox" },
            contracts: {
              skyWithdrawalExecutor: `0x${"e5".repeat(20)}`,
              skyEscrowFactory: `0x${"fa".repeat(20)}`,
            },
          },
          "fea-multistep-sandbox": {
            project: "multistep",
            bridges: {},
            contracts: {
              multiStepExecutor: `0x${"e8".repeat(20)}`,
              portalDepositAdapter: `0x${"e9".repeat(20)}`,
              erc4626Adapter: `0x${"ea".repeat(20)}`,
            },
          },
          [STEAK_ID]: {
            project: "position",
            bridges: { main: "brg-dai-sandbox", position: "brg-steak-sandbox" },
            contracts: {},
            variables: { conversion: "None" },
          },
        },
        bridges: [
          bridge("susds", SUSDS, `0x${"bb".repeat(20)}`, "b2"),
          bridge("dai", `0x${"d1".repeat(20)}`, PORTAL, "a1"),
          bridge("steak", STEAK, `0x${"c4".repeat(20)}`, "b4"),
        ],
      },
    ],
  }
  const fetchImpl = (async (url: string) => {
    if (String(url).includes("/features/")) return new Response(null, { status: 404 })
    if (url === MANIFEST_URL) return Response.json(manifest)
    if (String(url).endsWith("/profiles/v6/current.json")) return Response.json(profile)
    throw new Error(`unexpected fetch: ${url}`)
  }) as typeof fetch

  it("reads only the vaults the profile lists, as the wallet does", async () => {
    const read: string[] = []
    const l1 = {
      getBlockNumber: async () => 2n * RATE_WINDOW_BLOCKS,
      readContract: async ({ address, functionName, blockNumber }: Record<string, unknown>) => {
        read.push(String(address).toLowerCase())
        if (functionName === "decimals") return 18
        return blockNumber === undefined ? PRICE_NOW : STEAK_THEN
      },
    }
    const rate = await readSavingsRate("staging.zk.money", {
      fetchImpl,
      l1: () => l1 as never,
    })
    expect(rate).toBe(yearlyRate(PRICE_NOW, STEAK_THEN))
    expect(new Set(read)).toEqual(new Set([STEAK]))
  })
})
