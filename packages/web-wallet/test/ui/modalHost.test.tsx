/** Guards: the page's sheet overlay is one dialog that outlives the sequences hosted on it. */
import { act } from "react"
import { afterEach, expect, it } from "vitest"
import { HostedFrame, Modal, ModalHost, ModalSteps } from "../../src/ui/parts/Modal"
import { uiRoot } from "../support/uiRoot"

const host = document.createElement("div")
document.body.append(host)
const root = uiRoot(host)
const overlays = () => [...document.querySelectorAll("dialog.ww-modal-overlay")]
const shown = (id: string) => overlays()[0]?.querySelector(`[data-testid="${id}"]`) != null

afterEach(() => act(() => root.render(null)))

function Page({ on, asked }: { on: "signup" | "deposit" | "none"; asked: boolean }) {
  return (
    <ModalHost
      label="Sheet"
      pending={
        asked && (
          <Modal variant="bare" step="pending">
            <i data-testid="pending" />
          </Modal>
        )
      }
    >
      {on === "signup" && (
        <HostedFrame>
          <div className="ww-modal" data-testid="signup" />
        </HostedFrame>
      )}
      {on === "deposit" && (
        <ModalSteps hosted label="Deposit">
          <Modal variant="bare" step="coin">
            <i data-testid="deposit" />
          </Modal>
        </ModalSteps>
      )}
    </ModalHost>
  )
}

it("keeps one overlay from a signup's sheet through the wait to the deposit's", async () => {
  await act(async () => root.render(<Page on="signup" asked={false} />))
  expect(overlays()).toHaveLength(1)
  const overlay = overlays()[0]
  expect(shown("signup")).toBe(true)

  await act(async () => root.render(<Page on="none" asked />))
  expect(overlays()).toEqual([overlay])
  expect(shown("pending")).toBe(true)

  await act(async () => root.render(<Page on="deposit" asked />))
  expect(overlays()).toEqual([overlay])
  expect(shown("deposit")).toBe(true)
  expect(shown("pending")).toBe(false)

  await act(async () => root.render(<Page on="none" asked={false} />))
  expect(overlays()).toHaveLength(0)
})

it("opens again on a first card once its overlay closed", async () => {
  await act(async () => root.render(<Page on="signup" asked={false} />))
  await act(async () => root.render(<Page on="none" asked={false} />))
  await act(async () => root.render(<Page on="deposit" asked />))
  expect(overlays()).toHaveLength(1)
  expect(overlays()[0].querySelectorAll(".ww-modal")).toHaveLength(1)
})

it("gives a sequence its own overlay where the page has no host", async () => {
  await act(async () =>
    root.render(
      <HostedFrame>
        <div className="ww-modal" data-testid="signup" />
      </HostedFrame>,
    ),
  )
  expect(overlays()).toHaveLength(1)
  expect(shown("signup")).toBe(true)
})

it("names the overlay after the sequence it shows, and after itself while it waits", async () => {
  const label = () => overlays()[0]?.getAttribute("aria-label")
  await act(async () => root.render(<Page on="none" asked />))
  expect(label()).toBe("Sheet")
  await act(async () => root.render(<Page on="deposit" asked />))
  expect(label()).toBe("Deposit")
  await act(async () => root.render(<Page on="signup" asked />))
  expect(label()).toBe("Sheet")
})
