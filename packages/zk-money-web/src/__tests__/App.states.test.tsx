import { describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { App, type AppDeps } from "../App"

const config: AppDeps["config"] = {
  gatewayUrl: "https://ens.dev.zk.money",
  baseDomain: "dev.zk.money",
  network: "testnet",
  chainId: 11155111,
  signerAddress: "0x1111111111111111111111111111111111111111",
}

const okData = {
  depositAddress: "0x2222222222222222222222222222222222222222" as const,
  token: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as const,
  chainId: 11155111,
}

function deps(over: Partial<AppDeps> = {}): AppDeps {
  return {
    config,
    hostname: "alice.dev.zk.money",
    resolve: vi.fn().mockResolvedValue({ kind: "ok", data: okData }),
    ...over,
  }
}

describe("App state machine", () => {
  it("loading -> success renders the ReceiveCard", async () => {
    render(<App deps={deps()} />)
    expect(await screen.findByTestId("stealth-qr")).toBeInTheDocument()
    expect(screen.getByTestId("stealth-address")).toHaveTextContent(okData.depositAddress)
  })

  it("shows the handle during loading, before resolve settles (R11a)", async () => {
    let release: (v: unknown) => void = () => {}
    const pending = new Promise((res) => (release = res))
    render(<App deps={deps({ resolve: vi.fn().mockReturnValue(pending) as never })} />)
    expect(screen.getAllByText(/@alice\.zk\.money/).length).toBeGreaterThan(0)
    expect(screen.queryByTestId("stealth-qr")).toBeNull()
    release({ kind: "ok", data: okData })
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

  it("a signed chainId that disagrees with config -> error (not rendered)", async () => {
    render(
      <App deps={deps({ resolve: vi.fn().mockResolvedValue({ kind: "ok", data: { ...okData, chainId: 1 } }) as never })} />,
    )
    expect(await screen.findByRole("button", { name: /try again/i })).toBeInTheDocument()
    expect(screen.queryByTestId("stealth-qr")).toBeNull()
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
