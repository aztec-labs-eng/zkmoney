import { describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { App, type AppDeps } from "../App"

const TOKEN = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"
const DEPOSIT = "0x2222222222222222222222222222222222222222"

const config: AppDeps["config"] = {
  gatewayUrl: "https://ens.dev.zk.money",
  baseDomain: "dev.zk.money",
  network: "testnet",
  chainId: 11155111,
  tokenAddress: TOKEN,
}

function deps(over: Partial<AppDeps> = {}): AppDeps {
  return {
    config,
    hostname: "alice.dev.zk.money",
    resolve: vi.fn().mockResolvedValue({ kind: "ok", depositAddress: DEPOSIT }),
    ...over,
  }
}

describe("App state machine", () => {
  it("loading -> success renders the ReceiveCard; QR token+chainId come from config", async () => {
    render(<App deps={deps()} />)
    expect(await screen.findByTestId("stealth-qr")).toBeInTheDocument()
    expect(screen.getByTestId("stealth-address")).toHaveTextContent(DEPOSIT)
    expect(screen.getByTestId("stealth-qr")).toHaveAttribute(
      "aria-label",
      `ethereum:${TOKEN}@11155111/transfer?address=${DEPOSIT}`,
    )
  })

  it("shows the handle during loading, before resolve settles (R11a)", async () => {
    let release: (v: unknown) => void = () => {}
    const pending = new Promise((res) => (release = res))
    render(<App deps={deps({ resolve: vi.fn().mockReturnValue(pending) as never })} />)
    expect(screen.getAllByText(/@alice\.zk\.money/).length).toBeGreaterThan(0)
    expect(screen.queryByTestId("stealth-qr")).toBeNull()
    release({ kind: "ok", depositAddress: DEPOSIT })
    expect(await screen.findByTestId("stealth-qr")).toBeInTheDocument()
  })

  it("404 -> not-found state with the Download CTA", async () => {
    render(<App deps={deps({ resolve: vi.fn().mockResolvedValue({ kind: "not_found" }) as never })} />)
    expect(await screen.findByText(/not receiving/i)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: /obsidion|app store/i })).toBeInTheDocument()
  })

  it("error -> retriable error state with a Try again button", async () => {
    render(
      <App deps={deps({ resolve: vi.fn().mockResolvedValue({ kind: "error", reason: "http_500" }) as never })} />,
    )
    expect(await screen.findByRole("button", { name: /try again/i })).toBeInTheDocument()
  })

  it("apex (no name) -> not-found without calling the gateway", async () => {
    const resolve = vi.fn()
    render(<App deps={deps({ hostname: "dev.zk.money", resolve: resolve as never })} />)
    expect(await screen.findByText(/not receiving/i)).toBeInTheDocument()
    expect(resolve).not.toHaveBeenCalled()
  })

  it("invalid subdomain (too short) -> not-found without calling the gateway", async () => {
    const resolve = vi.fn()
    render(<App deps={deps({ hostname: "ab.dev.zk.money", resolve: resolve as never })} />)
    expect(await screen.findByText(/not receiving/i)).toBeInTheDocument()
    expect(resolve).not.toHaveBeenCalled()
  })

  it("never renders an XMTP/app-connect surface in success (R10)", async () => {
    const { container } = render(<App deps={deps()} />)
    await screen.findByTestId("stealth-qr")
    expect(container.textContent ?? "").not.toMatch(/xmtp|app[- ]?connection|connect to/i)
  })
})
