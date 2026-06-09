import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import { App, type AppDeps } from "../App"

const TOKEN = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"
const DEPOSIT = "0x2222222222222222222222222222222222222222"
const EMBEDDED = "0x3333333333333333333333333333333333333333"

const config: AppDeps["config"] = {
  gatewayUrl: "https://ens.dev.zk.money",
  paylinkStorageUrl: "https://paylink.dev.zk.money",
  baseDomain: "dev.zk.money",
  network: "testnet",
  chainId: 11155111,
  tokenAddress: TOKEN,
}

function deps(over: Partial<AppDeps> = {}): AppDeps {
  return {
    config,
    hostname: "alice.dev.zk.money",
    pathname: "/",
    hash: "",
    resolve: vi.fn().mockResolvedValue({ kind: "ok", depositAddress: DEPOSIT }),
    resolveConnect: vi.fn().mockResolvedValue({ kind: "download" }),
    ...over,
  }
}

describe("App state machine (subdomain → gateway path)", () => {
  it("loading -> success renders the ReceiveCard; QR token+chainId come from config", async () => {
    render(<App deps={deps()} />)
    expect(await screen.findByTestId("stealth-qr")).toBeInTheDocument()
    expect(screen.getByTestId("stealth-address")).toHaveTextContent(DEPOSIT)
    expect(screen.getByTestId("stealth-qr")).toHaveAttribute(
      "aria-label",
      `ethereum:${TOKEN}@11155111/transfer?address=${DEPOSIT}`,
    )
    // Gateway-resolved address: registry-verified, so no from-link hint.
    expect(screen.queryByTestId("from-link-hint")).toBeNull()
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

  it("regression: a plain subdomain visit never touches the connect resolver", async () => {
    const resolveConnect = vi.fn()
    render(<App deps={deps({ resolveConnect: resolveConnect as never })} />)
    await screen.findByTestId("stealth-qr")
    expect(resolveConnect).not.toHaveBeenCalled()
  })
})

describe("App state machine (/connect packet path)", () => {
  const connectLink = { pathname: "/connect", hash: "#h4ndle.k3y" }

  it("name-less /connect -> embedded success: handle-free render with the from-link hint", async () => {
    const resolveConnect = vi
      .fn()
      .mockResolvedValue({ kind: "embedded", stealthAddress: EMBEDDED })
    render(
      <App
        deps={deps({
          ...connectLink,
          hostname: "dev.zk.money",
          resolveConnect: resolveConnect as never,
        })}
      />,
    )
    expect(await screen.findByTestId("stealth-qr")).toBeInTheDocument()
    expect(screen.getByTestId("stealth-address")).toHaveTextContent(EMBEDDED)
    // Amount-less EIP-681 (the /request amount surface is deferred).
    expect(screen.getByTestId("stealth-qr")).toHaveAttribute(
      "aria-label",
      `ethereum:${TOKEN}@11155111/transfer?address=${EMBEDDED}`,
    )
    expect(screen.getByTestId("from-link-hint")).toHaveTextContent(/provided by this link/i)
    // R6: neither the paylink handle nor any zk.money identity is shown.
    expect(screen.queryByText(/h4ndle/)).toBeNull()
    expect(screen.queryByText(/@.*\.zk\.money/)).toBeNull()
    expect(resolveConnect).toHaveBeenCalledWith({
      paylinkUrl: config.paylinkStorageUrl,
      handle: "h4ndle",
      key: "k3y",
      hasName: false,
      isRequest: false,
      network: "testnet",
    })
  })

  it("strips the fragment (decryption key) from the URL after an embedded success", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState")
    render(
      <App
        deps={deps({
          ...connectLink,
          hostname: "dev.zk.money",
          resolveConnect: vi
            .fn()
            .mockResolvedValue({ kind: "embedded", stealthAddress: EMBEDDED }) as never,
        })}
      />,
    )
    await screen.findByTestId("stealth-qr")
    expect(replaceState).toHaveBeenCalled()
    replaceState.mockRestore()
  })

  it.each([
    ["named /connect (gateway mode)", { ...connectLink, hostname: "alice.dev.zk.money" }],
    ["/request (dormant)", { pathname: "/request", hash: "#h4ndle.k3y", hostname: "dev.zk.money" }],
  ])("strips the fragment on %s — every link-bearing mode, not just embedded success", async (_name, over) => {
    const replaceState = vi.spyOn(window.history, "replaceState")
    render(
      <App
        deps={deps({
          ...over,
          resolveConnect: vi.fn().mockResolvedValue({ kind: "download" }) as never,
        })}
      />,
    )
    await waitFor(() => expect(replaceState).toHaveBeenCalled())
    replaceState.mockRestore()
  })

  it("strips the fragment on a name-less download/used/error outcome too", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState")
    render(
      <App
        deps={deps({
          ...connectLink,
          hostname: "dev.zk.money",
          resolveConnect: vi.fn().mockResolvedValue({ kind: "error" }) as never,
        })}
      />,
    )
    await screen.findByRole("button", { name: /try again/i })
    expect(replaceState).toHaveBeenCalled()
    replaceState.mockRestore()
  })

  it("an invalid (too-short) subdomain with a valid /connect link is treated name-less", async () => {
    const resolve = vi.fn()
    const resolveConnect = vi
      .fn()
      .mockResolvedValue({ kind: "embedded", stealthAddress: EMBEDDED })
    render(
      <App
        deps={deps({
          ...connectLink,
          hostname: "ab.dev.zk.money",
          resolve: resolve as never,
          resolveConnect: resolveConnect as never,
        })}
      />,
    )
    await screen.findByTestId("stealth-qr")
    expect(resolve).not.toHaveBeenCalled()
    expect(resolveConnect).toHaveBeenCalledWith(expect.objectContaining({ hasName: false }))
  })

  it("retry on a connect error re-invokes resolveConnect (the stripped fragment doesn't break it)", async () => {
    const resolveConnect = vi
      .fn()
      .mockResolvedValueOnce({ kind: "error" })
      .mockResolvedValueOnce({ kind: "embedded", stealthAddress: EMBEDDED })
    render(
      <App
        deps={deps({
          ...connectLink,
          hostname: "dev.zk.money",
          resolveConnect: resolveConnect as never,
        })}
      />,
    )
    fireEvent.click(await screen.findByRole("button", { name: /try again/i }))
    expect(await screen.findByTestId("stealth-qr")).toBeInTheDocument()
    expect(resolveConnect).toHaveBeenCalledTimes(2)
    expect(resolveConnect).toHaveBeenLastCalledWith(
      expect.objectContaining({ handle: "h4ndle", key: "k3y" }),
    )
  })

  it("named /connect -> gateway for the name WITHOUT decrypting the packet (D2)", async () => {
    const resolve = vi.fn().mockResolvedValue({ kind: "ok", depositAddress: DEPOSIT })
    const resolveConnect = vi.fn()
    render(
      <App
        deps={deps({
          ...connectLink,
          hostname: "alice.dev.zk.money",
          resolve: resolve as never,
          resolveConnect: resolveConnect as never,
        })}
      />,
    )
    expect(await screen.findByTestId("stealth-qr")).toBeInTheDocument()
    expect(screen.getByTestId("stealth-address")).toHaveTextContent(DEPOSIT)
    expect(resolve).toHaveBeenCalledWith({ gatewayUrl: config.gatewayUrl, tag: "alice" })
    expect(resolveConnect).not.toHaveBeenCalled()
    // Gateway-resolved: no from-link hint.
    expect(screen.queryByTestId("from-link-hint")).toBeNull()
  })

  it("name-less /connect -> download: 'open in the app' state, gateway untouched", async () => {
    const resolve = vi.fn()
    render(
      <App
        deps={deps({
          ...connectLink,
          hostname: "dev.zk.money",
          resolve: resolve as never,
          resolveConnect: vi.fn().mockResolvedValue({ kind: "download" }) as never,
        })}
      />,
    )
    expect(await screen.findByText(/get the app to connect privately/i)).toBeInTheDocument()
    expect(screen.queryByTestId("stealth-qr")).toBeNull()
    expect(screen.getByRole("link", { name: /obsidion|app store/i })).toBeInTheDocument()
    expect(resolve).not.toHaveBeenCalled()
  })

  it("name-less /connect -> used: non-retriable 'used or expired' state", async () => {
    render(
      <App
        deps={deps({
          ...connectLink,
          hostname: "dev.zk.money",
          resolveConnect: vi.fn().mockResolvedValue({ kind: "used" }) as never,
        })}
      />,
    )
    expect(await screen.findByText(/used or expired/i)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull()
  })

  it("name-less /connect -> error: retriable error state", async () => {
    render(
      <App
        deps={deps({
          ...connectLink,
          hostname: "dev.zk.money",
          resolveConnect: vi.fn().mockResolvedValue({ kind: "error" }) as never,
        })}
      />,
    )
    expect(await screen.findByRole("button", { name: /try again/i })).toBeInTheDocument()
  })

  it("/request -> graceful 'opens in the app' state without fetching or decrypting (D7 dormant)", async () => {
    const resolve = vi.fn()
    const resolveConnect = vi.fn()
    render(
      <App
        deps={deps({
          pathname: "/request",
          hash: "#h4ndle.k3y",
          hostname: "alice.dev.zk.money",
          resolve: resolve as never,
          resolveConnect: resolveConnect as never,
        })}
      />,
    )
    expect(await screen.findByText(/payment request opens in the obsidion app/i)).toBeInTheDocument()
    expect(resolve).not.toHaveBeenCalled()
    expect(resolveConnect).not.toHaveBeenCalled()
  })

  it("a malformed connect fragment falls through to the subdomain path", async () => {
    const resolveConnect = vi.fn()
    render(
      <App
        deps={deps({
          pathname: "/connect",
          hash: "#no-dot-fragment",
          hostname: "alice.dev.zk.money",
          resolveConnect: resolveConnect as never,
        })}
      />,
    )
    expect(await screen.findByTestId("stealth-qr")).toBeInTheDocument()
    expect(resolveConnect).not.toHaveBeenCalled()
  })
})
