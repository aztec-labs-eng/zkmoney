import { describe, it, expect, vi, afterEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import { ReceiveCard } from "../ReceiveCard"

const props = {
  handle: "alice",
  depositAddress: "0x2222222222222222222222222222222222222222" as const,
  token: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as const,
  chainId: 11155111,
}

function setClipboard(writeText: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
}

afterEach(() => vi.restoreAllMocks())

describe("ReceiveCard", () => {
  it("renders the handle, address, and the EIP-681 QR", () => {
    render(<ReceiveCard {...props} />)
    expect(screen.getByText("@alice.zk.money")).toBeInTheDocument()
    expect(screen.getByTestId("stealth-address")).toHaveTextContent(props.depositAddress)
    expect(screen.getByTestId("stealth-qr")).toHaveAttribute(
      "aria-label",
      `ethereum:${props.token}@11155111/transfer?address=${props.depositAddress}`,
    )
  })

  it("never renders an L2/XMTP/app-connect surface (R10)", () => {
    const { container } = render(<ReceiveCard {...props} />)
    expect(container.textContent ?? "").not.toMatch(/xmtp|aztec|connect/i)
  })

  it("copies the address and shows a success state", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard(writeText)
    render(<ReceiveCard {...props} />)
    fireEvent.click(screen.getByRole("button", { name: /copy address/i }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(props.depositAddress))
    expect(await screen.findByRole("button", { name: /copied/i })).toBeInTheDocument()
  })

  it("shows a manual-copy fallback when the clipboard is denied", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"))
    setClipboard(writeText)
    render(<ReceiveCard {...props} />)
    fireEvent.click(screen.getByRole("button", { name: /copy address/i }))
    expect(await screen.findByRole("alert")).toHaveTextContent(/manually/i)
  })
})
