/** The pot card: a pot's public numbers from its link alone, and who controls it. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const SHARE = 10n ** 18n
const h = vi.hoisted(() => ({
  scans: [] as { arrivals: { leafIndex: bigint; amount: bigint }[]; scanFrom: bigint }[],
  fromBlocks: [] as bigint[],
  sharePrice: 10n ** 18n,
}))

vi.mock("../src/config/env", () => ({ getConfig: () => ({ l1ChainId: 1, network: "sandbox" }) }))
vi.mock("../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({}),
  getAssetTuple: () => Promise.resolve({ deployedAtBlock: "100" }),
}))
vi.mock("@obsidion/contracts", () => ({
  DEFAULT_CONTRACTS: { paylinkSplit: "paylinkSplit" },
  getHardcodedArtifact: async () => ({}),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  PaylinkService: {
    splitArrivalView: async () => ({ pot: "0xpot", commitments: ["0xc0", "0xc1"] }),
  },
}))
vi.mock("@obsidion/core/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/core/constants")>()),
  tokenDecimalsForNetwork: () => 18,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  readSavingsVault: async () => "0xvault",
  readSavingsPrice: async () => ({ sharePrice: h.sharePrice, apy: 0.045 }),
  scanPotArrivals: async (_: unknown, args: { fromBlock: bigint }) => {
    h.fromBlocks.push(args.fromBlock)
    return h.scans.shift() ?? { arrivals: [], scanFrom: args.fromBlock }
  },
}))
vi.mock("../src/features/paylink/potLedgerReader", () => ({
  openPotLedgerReader: async () => async () => ({ raised: 5n * SHARE, contributions: 1 }),
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientInitialAvatar: ({ name }: { name: string }) => <i data-avatar={name} />,
}))

const { createPotCardReader, usePotCard } = await import("../src/features/paylink/potCard")
const { PotCardView } = await import("../src/features/paylink/PotCardView")
const { chipIn } = await import("../src/potCardBoot")

const params = {
  paylinkType: "paylinkSplit",
  name: "Community garden",
  members: [{}, {}, {}],
  memberTags: ["citygarden", "ana", "ben"],
  potMode: "multisig",
  potThreshold: 2,
  potGoal: 10_000n * SHARE,
  potArrivalPortal: { toString: () => "0xportal" },
  potOpen: true,
} as never

beforeEach(() => {
  h.scans = []
  h.fromBlocks = []
  h.sharePrice = SHARE
})

describe("createPotCardReader", () => {
  it("catches up from the savings deployment, counts each deposit once, at today's share price", async () => {
    h.scans = [
      { arrivals: [{ leafIndex: 1n, amount: 30n * SHARE }], scanFrom: 600n },
      // Past the last final block, the tail is scanned again.
      {
        arrivals: [
          { leafIndex: 1n, amount: 30n * SHARE },
          { leafIndex: 2n, amount: 20n * SHARE },
        ],
        scanFrom: 600n,
      },
    ]
    h.sharePrice = (SHARE * 11n) / 10n
    const read = createPotCardReader(params)
    const first = await read()
    expect(h.fromBlocks.slice(0, 2)).toEqual([100n, 600n])
    expect(first).toEqual({ raised: 55n * SHARE, contributions: 2, apy: 0.045 })
    h.scans = [{ arrivals: [{ leafIndex: 3n, amount: 10n * SHARE }], scanFrom: 600n }]
    expect((await read()).contributions).toBe(3)
  })
})

describe("PotCardView", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("shows the title, who it raises for, the raised amount toward the goal, and the owners", () => {
    act(() =>
      root.render(
        <PotCardView
          params={params}
          numbers={{ raised: 2_500n * SHARE, contributions: 12, apy: 0.045 }}
        />,
      ),
    )
    const text = host.textContent ?? ""
    expect(text).toContain("Community garden")
    expect(text).toContain("Raising for @citygarden")
    expect(host.querySelector('[data-testid="pot-card-raised"]')!.textContent).toBe("$2,500")
    expect(text).toContain("$2,500 of $10,000 goal")
    expect(text).toContain("12 contributions")
    expect(text).toContain("Earning 4.5% a year in savings")
    expect(text).toContain("Owners · 2 of 3 approve payouts")
    expect(
      [...host.querySelectorAll("[data-avatar]")].map((a) => a.getAttribute("data-avatar")),
    ).toEqual(["citygarden", "ana", "ben"])
    act(() => root.render(<PotCardView params={params} compact />))
    expect(host.textContent).toContain("@citygarden, @ana, @ben")
    act(() =>
      root.render(
        <PotCardView params={params} numbers={{ raised: 2_500n * SHARE, contributions: 12 }} />,
      ),
    )
    expect(host.querySelector('[role="progressbar"]')!.getAttribute("aria-valuenow")).toBe("25")
  })
})

describe("usePotCard", () => {
  it("reads a DAI pot's total and count from its ledger", async () => {
    const dai = { ...(params as object), potArrivalPortal: undefined } as never
    function Card() {
      const { numbers } = usePotCard(dai)
      return <PotCardView params={dai} numbers={numbers} />
    }
    const host = document.createElement("div")
    const root = createRoot(host)
    await act(async () => root.render(<Card />))
    await act(async () => {})
    expect(host.querySelector('[data-testid="pot-card-raised"]')!.textContent).toBe("$5")
    expect(host.textContent).toContain("1 contribution · Donations are private")
    act(() => root.unmount())
  })
})

describe("chipIn", () => {
  it("opens the pot page in a new tab, and falls back to a link when popups are blocked", () => {
    const opened = { opener: {} as unknown }
    const open = vi.spyOn(window, "open").mockReturnValueOnce(opened as Window)
    chipIn("https://wallet.test/link#frag")
    expect(open).toHaveBeenCalledWith("https://wallet.test/link#frag", "_blank")
    expect(opened.opener).toBeNull()
    open.mockReturnValueOnce(null)
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.target).toBe("_blank")
        expect(this.href).toBe("https://wallet.test/link#frag")
      })
    chipIn("https://wallet.test/link#frag")
    expect(click).toHaveBeenCalledOnce()
    vi.restoreAllMocks()
  })
})
