/**
 * The request pay flow's address step shows the per-deposit limits beside the address and in its QR sheet. A
 * fixed request over a limit keeps its amount and its address on screen, but offers neither to
 * copy nor to scan, and never suggests a second transfer to the same address.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits } from "viem"
import type { RequestInlinePacket } from "@obsidion/front-core"
import { shortL1Addr } from "../../../src/ui/format"
import type { LinkDeployment } from "../../../src/features/requests/accountlessRequest"
import {
  MAINNET_DAI,
  MAINNET_USDC,
  mainnetTokens,
  mockLoadDepositFacts,
  ROW_USDC,
  singleToken,
  twoRowTokens,
} from "../../support/depositTokens"
import * as copy from "../../../src/features/limits/limitsCopy"
import { LIMIT, LIMIT_USD, grouped, typed } from "../../support/publicLimit"

const SIPA = `0x${"aa".repeat(20)}`
const L1_TOKEN = `0x${"22".repeat(20)}` as const
const FEE = parseUnits("0.25", 18)

const capacity = vi.hoisted(() => ({
  availableAtomic: 40_000n * 10n ** 18n,
  readFails: false,
  globalLimitAtomic: undefined as bigint | undefined,
  epoch: 0,
  keys: [] as string[],
  rowTokens: [] as (string | undefined)[],
  twoRows: false,
  mainnet: false,
}))
vi.mock("../../../src/features/deposit/capacityStore", async () =>
  (await import("../../support/fakeCapacity")).fakeCapacityStore(capacity),
)
vi.mock("../../../src/features/token/useTxAmountCap", () => ({
  useTxAmountCap: () => 5166n * 10n ** 18n,
  useRowTxAmountCap: () => 5166n * 10n ** 18n,
}))
vi.mock("../../../src/config/env", () => ({
  getConfig: () => ({ network: "sandbox", l1ChainId: 31337 }),
}))
// About limits reads the manifest for its policy section. The allowance hook is NOT mocked: the request page has no
// AccountProvider, so the sheet must not reach useSponsoredAllowance here.
vi.mock("../../../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({ token: L1_TOKEN }),
}))
// The sandbox's one-row table.
vi.mock("../../../src/features/sipa/loadDepositFacts", (importOriginal) =>
  mockLoadDepositFacts(importOriginal, () =>
    capacity.mainnet
      ? mainnetTokens()
      : capacity.twoRows
      ? twoRowTokens()
      : singleToken(L1_TOKEN, "TEST"),
  ),
)
vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
    testId,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
    testId?: string
  }) => (
    <button type="button" onClick={onClick} disabled={isDisabled} data-testid={testId}>
      {title}
    </button>
  ),
  ComingSoonPill: () => null,
  RowChevron: () => null,
  Spinner: () => null,
  TopNavIconButton: () => null,
}))

const l1 = vi.hoisted(() => ({
  account: null as string | null,
  pickerOpen: false,
  connect: undefined as unknown as () => Promise<void>,
}))
vi.mock("../../../src/session/l1Wallet", () => ({ useL1Wallet: () => l1 }))
const walletSend = vi.hoisted(() => ({ props: undefined as Record<string, any> | undefined }))
vi.mock("../../../src/features/deposit/DepositFromWalletModal/DepositFromWalletModal", () => ({
  DepositFromWalletModal: (props: Record<string, any>) => {
    walletSend.props = props
    return <div data-testid="wallet-send" />
  },
}))

const bridgeSend = vi.hoisted(() => ({ props: undefined as Record<string, any> | undefined }))
vi.mock("../../../src/features/deposit/bridgeChains", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/features/deposit/bridgeChains")>()
  const bridge = {
    provider: "across",
    apiUrl: "https://across.example/api",
    chains: [
      {
        chainId: 8453,
        name: "Base",
        etaMinutes: 7,
        rpcUrl: "",
        in: [{ symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }],
        out: [],
      },
    ],
  }
  return { ...actual, profileBridge: () => bridge, bridgeInProvider: () => ({}) }
})
vi.mock("../../../src/features/deposit/BridgeInModal", () => ({
  BridgeInModal: (props: Record<string, any>) => {
    bridgeSend.props = props
    return <div data-testid="bridge-send" />
  },
}))

const { ExternalWalletPayModal } = await import(
  "../../../src/features/requests/ExternalWalletPayModal"
)
const { depositCapacityStore } = await import("../../../src/features/deposit/capacityStore")
const { FAKE_ACTIVE_KEY } = await import("../../support/fakeCapacity")
const { closeSession } = await import("../../../src/session/session")
const { openTestSession } = await import("../../support/session")
beforeEach(() => void openTestSession())
afterEach(closeSession)

/** A new read of the active bucket, as the store's poll or Check again would make. */
const reread = async () => {
  await act(async () => {
    await depositCapacityStore(FAKE_ACTIVE_KEY).retry()
  })
  for (let i = 0; i < 3; i++) await act(async () => {})
}

/** `embedded`: the link carries the payee's address; otherwise it was resolved from the active deployment. */
function packet(amount: string, embedded = true): RequestInlinePacket {
  return {
    requestId: `0x${"0a".repeat(32)}`,
    requesterTag: "alice",
    amountAtomic: parseUnits(amount, 18),
    tokenAddress: `0x${"1b".repeat(32)}`,
    tokenDecimals: 18,
    tokenSymbol: "DAI",
    networkId: "0xrollup",
    ...(embedded ? { sipaAddress: SIPA } : {}),
  } as RequestInlinePacket
}

function result(p: RequestInlinePacket, deployment?: LinkDeployment) {
  return {
    deployment: deployment ?? (p.sipaAddress ? "unproven" : "active"),
    sipaAddress: SIPA,
    token: L1_TOKEN,
    decimals: 18,
    feeAtomic: FEE,
    grossAtomic: p.amountAtomic > 0n ? p.amountAtomic + FEE : 0n,
    paymentUri: `ethereum:${L1_TOKEN}@31337/transfer?address=${SIPA}`,
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  localStorage.clear()
  l1.account = null
  l1.pickerOpen = false
  l1.connect = vi.fn(async () => {})
  walletSend.props = undefined
  bridgeSend.props = undefined
  capacity.availableAtomic = 40_000n * 10n ** 18n
  capacity.readFails = false
  capacity.globalLimitAtomic = undefined
  capacity.epoch += 1
  capacity.keys.length = 0
  capacity.rowTokens = []
  capacity.twoRows = false
  capacity.mainnet = false
  Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const buttonNamed = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text))
const click = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
const settle = async () => {
  // The capacity key, then the bucket's first read.
  for (let i = 0; i < 5; i++) await act(async () => {})
}

/** The flow's first step on (the L1 and the request's token), then the method. */
const toMethod = () => click(document.querySelector("[data-testid='deposit-select-continue']")!)
/** The method step's "Payment address": the payee's address. */
const toAddress = async () => {
  await toMethod()
  await click(buttonNamed("Payment address")!)
}
const connectWallet = () => buttonNamed("Connect wallet")

const mount = async (p: RequestInlinePacket, r = result(p)) => {
  await act(async () => {
    root.render(
      <ExternalWalletPayModal packet={p} result={r} onClose={() => {}} onFeeChanged={() => {}} />,
    )
  })
  await settle()
}
/** `at`: the step the flow is left on. */
const render = async (
  p: RequestInlinePacket,
  deployment?: LinkDeployment,
  at: "select" | "method" | "address" = "address",
) => {
  await mount(p, result(p, deployment))
  if (at === "method") await toMethod()
  if (at === "address") await toAddress()
}
const addressButton = () => document.querySelector<HTMLButtonElement>(`button[title="${SIPA}"]`)
const gotIt = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("Got it!"),
  )!
const capacityWarning = () => document.querySelector("[data-testid='address-capacity-warning']")
const panel = () => document.querySelector("[data-testid='funding-capacity-panel']")
const aboutLimits = () => document.querySelector(`dialog[aria-label="${copy.SHEET_TITLE}"]`)
/** Opens the limit's details from `scope` and returns them. */
const openLimit = async (scope: ParentNode = document) => {
  await click(
    scope.querySelector("[data-testid='address-limits'] [data-testid='about-limits-link']")!,
  )
  for (let i = 0; i < 3; i++) await act(async () => {})
  return aboutLimits()!
}
const maxSend = (scope: ParentNode) =>
  scope.querySelector("[data-testid='address-limits-max-send']")?.textContent
const maxCredit = (scope: ParentNode) =>
  scope.querySelector("[data-testid='address-limits-max-credit']")?.textContent

describe("ExternalWalletPayModal on a two-row table", () => {
  it("prices a USDC request's fee in USDC, on the USDC row's bucket, and names no DAI", async () => {
    capacity.twoRows = true
    const p = {
      ...packet("0", false),
      tokenSymbol: "USDC",
      tokenDecimals: 6,
    } as RequestInlinePacket
    await mount(p, {
      ...result(p, "active"),
      token: ROW_USDC,
      decimals: 6,
      feeAtomic: 100_000n,
      grossAtomic: 0n,
    })
    await toAddress()

    expect(document.body.textContent).toContain("Send more than 0.10 USDC.")
    expect(document.body.textContent).not.toContain("DAI")
    expect(capacity.rowTokens).toEqual([ROW_USDC])
  })
})

describe("ExternalWalletPayModal for a swapped token", () => {
  it("reads the bucket of the row the request's token swaps into", async () => {
    capacity.mainnet = true
    const p = {
      ...packet("0", false),
      tokenSymbol: "USDC",
      tokenDecimals: 6,
    } as RequestInlinePacket
    await mount(p, {
      ...result(p, "active"),
      token: MAINNET_USDC,
      decimals: 6,
      feeAtomic: 100_000n,
      grossAtomic: 0n,
    })

    const asked = capacity.rowTokens.map((t) => t?.toLowerCase())
    expect(asked).toContain(MAINNET_DAI.toLowerCase())
    expect(asked).not.toContain(MAINNET_USDC.toLowerCase())
  })
})

describe("ExternalWalletPayModal limits", () => {
  it("shows the limits beside the address and in the QR sheet of a fixed request", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await render(packet("100"))
    expect(document.querySelector("[data-testid='address-limits']")?.textContent).toBe(
      `Deposit limit: ${LIMIT_USD} incl. fees`,
    )
    const details = await openLimit()
    expect(maxSend(details)).toBe(`${grouped(LIMIT)} TEST`)
    // The credit at the maximum send, net of the current deposit fee.
    expect(maxCredit(details)).toBe(`${grouped(LIMIT - 0.25)} TEST`)
    expect(details.textContent).toContain(copy.LIMIT_NOTE)
    await act(async () => {
      details.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    await click(buttonNamed("Show")!)
    // The link's address has no proven portal, so its capacity is unconfirmed.
    await click(gotIt())
    const qr = document.querySelector("dialog[aria-label='Payment address']")!
    expect(qr.querySelector("[data-testid='address-limits']")?.textContent).toBe(
      `Deposit limit: ${LIMIT_USD} incl. fees`,
    )
    expect(maxSend(await openLimit(qr))).toBe(`${grouped(LIMIT)} TEST`)
    vi.restoreAllMocks()
  })

  it(`offers a request whose send is exactly ${LIMIT_USD}, fee included`, async () => {
    await render(packet(typed(LIMIT - 0.25)))
    expect(addressButton()?.disabled).toBe(false)
    expect(buttonNamed("Show")?.disabled).toBe(false)
    expect(buttonNamed("Copy")?.disabled).toBe(false)
    expect(document.querySelector("[data-testid='request-over-limit']")).toBeNull()
    expect(document.querySelector(".ww-paylink-summary__amount")?.textContent).toBe(
      `$${grouped(LIMIT, true)}`,
    )
    expect(document.querySelector("[data-testid='request-fee']")?.textContent).toBe(
      "Includes a 0.25 TEST deposit fee",
    )
  })

  it("holds copy and scan for a request over the limit, and keeps its address and amount", async () => {
    await render(packet(String(LIMIT)))
    expect(addressButton()?.disabled).toBe(true)
    expect(addressButton()?.textContent).toContain(shortL1Addr(SIPA))
    expect(buttonNamed("Show")?.disabled).toBe(true)
    expect(buttonNamed("Copy")?.disabled).toBe(true)
    const notice = document.querySelector("[data-testid='request-over-limit']")?.textContent ?? ""
    expect(notice).toContain(`Over the ${LIMIT_USD} limit`)
    expect(notice).toContain("Ask the requester for a new request")
    expect(notice).not.toMatch(
      /send (it )?again|separate|another transfer|one transfer|split|more than one/i,
    )
    // The amount is shown as asked plus the fee, never reduced to fit.
    expect(document.querySelector(".ww-paylink-summary__amount")?.textContent).toBe(
      `$${grouped(LIMIT + 0.25, true)}`,
    )
  })

  describe("link deployment", () => {
    it("says an expired link has expired and offers nothing to pay it", async () => {
      await render(packet("100"), "expired", "select")
      expect(document.querySelector("[data-testid='request-expired']")?.textContent).toContain(
        "@alice",
      )
      expect(addressButton()).toBeNull()
      expect(buttonNamed("Show")).toBeUndefined()
      expect(buttonNamed("Copy")).toBeUndefined()
      expect(document.querySelector("[data-testid='deposit-select-continue']")).toBeNull()
      expect(document.body.textContent).not.toContain(SIPA)
      expect(capacity.keys).toEqual([])
    })
  })

  describe("pay with wallet", () => {
    const sendOpen = () => document.querySelector("[data-testid='wallet-send']")

    it("sends a fixed request from the connected wallet to the payee's address", async () => {
      l1.account = `0x${"ee".repeat(20)}`
      await render(packet("100"), undefined, "method")
      await click(connectWallet()!)
      expect(walletSend.props).toMatchObject({
        deposit: { address: SIPA },
        payee: "alice",
        fixedAmount: "100",
        fee: "0.25",
      })
      // The modal saves the hold before the wallet's prompt, then reports the send.
      await act(async () => walletSend.props!.onApproving("browser:1"))
      await act(async () =>
        walletSend.props!.onSent({
          address: SIPA,
          txHash: `0x${"ab".repeat(32)}`,
          amount: "100.25",
          tokenSymbol: "USDC",
        }),
      )
      expect(sendOpen()).toBeNull()
      expect(document.querySelector("[data-testid='request-sent']")?.textContent).toContain(
        "@alice",
      )
      expect(document.querySelector("[data-testid='deposit-select-continue']")).toBeNull()
      // Reopened before the transfer settles: no second payment until the payer asks for one.
      await act(async () => root.render(<></>))
      await render(packet("100"), undefined, "select")
      expect(document.querySelector("[data-testid='request-unresolved']")).not.toBeNull()
      expect(document.querySelector("[data-testid='deposit-select-continue']")).toBeNull()
      await click(buttonNamed("Pay again")!)
      await toMethod()
      expect(connectWallet()?.disabled).toBe(false)
    })

    it("leaves an open request's amount to the payer", async () => {
      l1.account = `0x${"ee".repeat(20)}`
      await render(packet("0"), undefined, "method")
      await click(connectWallet()!)
      expect(walletSend.props?.fixedAmount).toBeUndefined()
    })

    it("connects a wallet first, then opens the send", async () => {
      l1.connect = vi.fn(async () => {
        l1.pickerOpen = true
      })
      await render(packet("100"), undefined, "method")
      await click(connectWallet()!)
      expect(l1.connect).toHaveBeenCalledOnce()
      expect(sendOpen()).toBeNull()
      l1.account = `0x${"ee".repeat(20)}`
      await mount(packet("100"))
      expect(sendOpen()).not.toBeNull()
    })

    it("is held with Copy and Show when the request is over the limit", async () => {
      l1.account = `0x${"ee".repeat(20)}`
      await render(packet(String(LIMIT)), undefined, "method")
      expect(connectWallet()?.disabled).toBe(true)
      await click(connectWallet()!)
      expect(sendOpen()).toBeNull()
    })
  })

  describe("pay from another chain", () => {
    /** The closed picker slides out before the step under it shows. */
    const pickerLeaves = () => act(() => new Promise((done) => setTimeout(done, 150)))
    /** The picker's Base chip, then its USDC. */
    const pickBase = async () => {
      await click(document.querySelector("[data-testid='deposit-coin-select']")!)
      await click(document.querySelector("[data-testid='deposit-chain-8453']")!)
      await click(document.querySelector("[data-testid='picker-USDC']")!)
      await pickerLeaves()
    }

    it("offers only the request's token on Ethereum, and bridges a fixed amount from Base", async () => {
      l1.account = `0x${"ee".repeat(20)}`
      await render(packet("100"), undefined, "select")
      await click(document.querySelector("[data-testid='deposit-coin-select']")!)
      const coins = [...document.querySelectorAll("[data-testid^='picker-']")]
      expect(coins.map((c) => c.getAttribute("data-testid"))).toEqual(["picker-TEST"])
      await click(document.querySelector("[data-testid='deposit-chain-8453']")!)
      await click(document.querySelector("[data-testid='picker-USDC']")!)
      await pickerLeaves()
      // The method step: the address is Ethereum only.
      expect(buttonNamed("Payment address")?.disabled).toBe(true)
      await click(connectWallet()!)
      expect(bridgeSend.props).toMatchObject({
        toLabel: "alice",
        fixedAmount: "100.25",
        origin: { chainId: 8453, symbol: "USDC" },
      })
      expect(await bridgeSend.props!.recipient()).toBe(SIPA)
    })

    it("holds the bridge for a request over the limit", async () => {
      l1.account = `0x${"ee".repeat(20)}`
      await render(packet(String(LIMIT)), undefined, "select")
      await pickBase()
      expect(connectWallet()?.disabled).toBe(true)
      await click(connectWallet()!)
      expect(bridgeSend.props).toBeUndefined()
    })
  })

  it("goes from the method straight to the address, with no privacy step", async () => {
    await render(packet("100"))
    expect(document.querySelector("[data-testid='deposit-privacy-continue']")).toBeNull()
    expect(addressButton()).not.toBeNull()
  })

  describe("shared capacity", () => {
    it("opens About limits as unavailable for a link's own address, with no active read or Retry", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {})
      await render(packet("100"))
      await click(panel()!.querySelector("[data-testid='about-limits-link']")!)
      const sheet = document.querySelector(`dialog[aria-label="${copy.SHEET_TITLE}"]`)!
      expect(
        sheet
          .querySelector("[data-testid='about-limits-capacity-toggle']")!
          .getAttribute("aria-expanded"),
      ).toBe("true")
      const section = sheet.querySelector<HTMLElement>("[data-testid='about-limits-capacity']")!
      expect(section.dataset.state).toBe("unavailable")
      expect(sheet.querySelector("[data-testid='about-limits-capacity-retry']")).toBeNull()
      expect(capacity.keys).toEqual([])
      // No account context on the request page: the allowance section says so instead of reading one.
      const sponsorship = sheet.querySelector<HTMLElement>(
        "[data-testid='about-limits-sponsorship']",
      )!
      expect(sponsorship.dataset.state).toBe("no-account")
      vi.restoreAllMocks()
    })

    it("checks an address resolved from the active deployment against its bucket", async () => {
      await render(packet("100", false))
      expect(capacity.keys.length).toBeGreaterThan(0)
      // A fitting payment adds nothing; a fit is not a promise.
      expect(panel()?.className).toContain("ww-capacity--quiet")
      await click(buttonNamed("Copy")!)
      expect(capacityWarning()).toBeNull()
      expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1)
    })

    it("warns before sharing an open request's address while capacity is zero", async () => {
      capacity.availableAtomic = 0n
      await render(packet("0", false))
      await click(buttonNamed("Show")!)
      expect(capacityWarning()?.textContent).toContain("No network capacity is available right now")
    })

    it("names the most that fits current capacity for an open request", async () => {
      capacity.availableAtomic = 500n * 10n ** 18n
      await render(packet("0", false))
      expect(document.querySelector("[data-testid='address-capacity-detail']")?.textContent).toBe(
        "To fit current capacity, send at most 500.25 TEST.",
      )
    })

    it("closes the QR and holds copy when a fixed payment stops fitting while it is open", async () => {
      await render(packet("100", false))
      await click(buttonNamed("Show")!)
      expect(document.querySelector("dialog[aria-label='Payment address']")).not.toBeNull()
      capacity.availableAtomic = 50n * 10n ** 18n
      await reread()
      expect(document.querySelector("dialog[aria-label='Payment address']")).toBeNull()
      expect(buttonNamed("Copy")?.disabled).toBe(true)
      expect(buttonNamed("Show")?.disabled).toBe(true)
      expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
      expect(document.body.textContent).toContain("$100.25")
    })

    it("asks again on each copy inside the QR while capacity is unconfirmed", async () => {
      await render(packet("100"))
      await click(buttonNamed("Show")!)
      await click(gotIt())
      const qrCopy = () => document.querySelector(".ww-qr-card__label")!
      for (let i = 1; i <= 2; i++) {
        await click(qrCopy())
        expect(capacityWarning()).not.toBeNull()
        expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(i - 1)
        await click(gotIt())
        expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(i)
      }
    })

    it("does not act on a warning once the fixed payment is known not to fit", async () => {
      capacity.readFails = true
      await render(packet("100", false))
      await click(buttonNamed("Copy")!)
      expect(capacityWarning()).not.toBeNull()
      capacity.readFails = false
      capacity.availableAtomic = 50n * 10n ** 18n
      await reread()
      // Acknowledging whatever is still open must not copy the held address.
      const ack = document.querySelector("dialog[aria-label='Network capacity']")
      if (ack) await click(gotIt())
      expect(document.querySelector("dialog[aria-label='Network capacity']")).toBeNull()
      expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
      expect(buttonNamed("Copy")?.disabled).toBe(true)
    })

    it("says a fixed payment above the bucket's ceiling can never fit, with no wait", async () => {
      capacity.globalLimitAtomic = 50n * 10n ** 18n
      capacity.availableAtomic = 50n * 10n ** 18n
      await render(packet("100", false))
      expect(panel()?.textContent).toContain(
        "can't fit the network's deposit capacity, even when it is full",
      )
      expect(panel()?.querySelector("[data-testid='funding-capacity-retry']")).toBeNull()
      const notice = document.querySelector("[data-testid='request-over-limit']")?.textContent
      expect(notice).toBe("Ask the requester for a new request with a smaller amount.")
      expect(notice).not.toContain("Check again later")
      expect(buttonNamed("Copy")?.disabled).toBe(true)
    })

    it("keeps the warning's words if the reading improves while it is open", async () => {
      capacity.readFails = true
      await render(packet("100", false))
      await click(buttonNamed("Copy")!)
      capacity.readFails = false
      await reread()
      expect(capacityWarning()?.textContent).toContain("isn't confirmed")
      await click(gotIt())
      expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1)
    })
  })
})
