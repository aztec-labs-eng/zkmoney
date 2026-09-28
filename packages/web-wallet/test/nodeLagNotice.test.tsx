import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  nodeLag: undefined as { checkpoints: number } | undefined,
  source: "default" as "default" | "settings",
}))
vi.mock("../src/ui/PxeBoot", () => ({ usePxeBoot: () => ({ nodeLag: h.nodeLag }) }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({
    endpoints: { node: { source: h.source, isDefault: h.source === "default" } },
  }),
}))

import { NodeLagNotice } from "../src/ui/NodeLagNotice"
import { BakedProfileNotice } from "../src/ui/ConfigNotice"
import { NoticeStack } from "../src/ui/NoticeStack"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  h.nodeLag = undefined
  h.source = "default"
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const status = () => container.querySelector<HTMLElement>('[data-testid="node-lag-notice"]')

describe("NodeLagNotice", () => {
  it("renders nothing while the node is level, and the count while it is behind", async () => {
    await act(async () => root.render(<NodeLagNotice />))
    expect(status()).toBeNull()

    h.nodeLag = { checkpoints: 4 }
    await act(async () => root.render(<NodeLagNotice key="behind" />))
    expect(status()?.getAttribute("role")).toBe("status")
    expect(status()?.textContent).toContain("4 checkpoints behind")
    expect(status()?.textContent).toContain("may be stale")
    expect(status()?.textContent).not.toContain("Settings")
    expect(container.querySelector("button")).toBeNull()
  })

  it("names Settings when the node came from there", async () => {
    h.nodeLag = { checkpoints: 1 }
    h.source = "settings"
    await act(async () => root.render(<NodeLagNotice />))
    expect(status()?.textContent).toContain("1 checkpoint behind")
    expect(status()?.textContent).toContain("Settings → Advanced → Endpoints")
  })

  it("stacks beside the baked-profile notice", async () => {
    h.nodeLag = { checkpoints: 3 }
    await act(async () =>
      root.render(
        <NoticeStack>
          <BakedProfileNotice publishedAt="2026-08-12T00:00:00.000Z" reload={() => {}} />
          <NodeLagNotice />
        </NoticeStack>,
      ),
    )
    const strips = container.querySelectorAll('[role="status"]')
    expect(strips).toHaveLength(2)
    expect(strips[0]?.textContent).toContain("configuration service")
    expect(strips[1]?.textContent).toContain("behind the network")
  })
})
