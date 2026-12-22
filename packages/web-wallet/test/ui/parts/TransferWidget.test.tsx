/**
 * The amount field keeps its focus while its "≈" comes and goes, so typing in To never drops the
 * cursor.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { TransferSide } from "../../../src/ui/parts/TransferWidget/TransferWidget"

vi.mock("@obsidion/web-ds", () => ({ Icon: () => null }))

const { TransferWidget } = await import("../../../src/ui/parts/TransferWidget/TransferWidget")

const side = (label: string, approx: boolean): TransferSide => ({
  label,
  who: label,
  amount: <input data-testid={`${label}-field`} defaultValue="0.1" />,
  approx,
  asset: { icon: null, symbol: "ETH", detail: "Base" },
})

describe("TransferWidget", () => {
  let host: HTMLDivElement
  let root: Root
  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it.each([
    ["drops", true, false],
    ["gains", false, true],
  ])("keeps the same focused field when it %s its ≈", (_, before, after) => {
    const render = (approx: boolean) =>
      act(() => root.render(<TransferWidget from={side("From", false)} to={side("To", approx)} />))
    render(before)
    const field = host.querySelector<HTMLInputElement>('[data-testid="To-field"]')!
    field.focus()
    render(after)
    expect(host.querySelector('[data-testid="To-field"]')).toBe(field)
    expect(document.activeElement).toBe(field)
  })
})
