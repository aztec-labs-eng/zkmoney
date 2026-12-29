/** What the activity host does for the rows it serves when an action fails. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { Session } from "@obsidion/front-core"
import { errorMessage } from "../../../src/errors/catalog"
import type { ErrorModalPayload } from "../../../src/errors/errorModal"
import { onReported } from "../../support/errors"
import { closeTestSession, pageRoot } from "../../support/page"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { openTestSession } = await import("../../support/session")
const { ActivityDetailHost, useActivityHost } = await import(
  "../../../src/ui/activity/ActivityDetailHost/ActivityDetailHost"
)
type ActivityHost = ReturnType<typeof useActivityHost>

let root: Root
let container: HTMLDivElement
let session: Session
let host: ActivityHost
let sheets: ErrorModalPayload[]
let unsubscribe: () => void

function Row() {
  host = useActivityHost()
  return null
}

beforeEach(async () => {
  session = openTestSession({ wallet: { networkId: "0xnet" } })
  await session.registrations.ready
  sheets = []
  unsubscribe = onReported((sheet) => sheets.push(sheet))
  container = document.createElement("div")
  document.body.append(container)
  root = pageRoot(container)
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ActivityDetailHost>
          <Row />
        </ActivityDetailHost>
      </MemoryRouter>,
    ),
  )
})
afterEach(async () => {
  unsubscribe()
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
})

it("opens the error sheet with request.undeclined's words when a decline can't start", async () => {
  await session.requests.add({
    id: "r1",
    contactTag: "mina",
    amountAtomic: "42000000000000000000",
    tokenDecimals: 18,
    asset: "DAI",
    direction: "incoming",
    status: "pending",
    createdAt: Date.now() - 60_000,
    kind: "contact",
  })
  vi.spyOn(session.operations, "begin").mockRejectedValue(new Error("disk full"))
  await act(async () => host.decline("r1"))
  await vi.waitFor(() =>
    expect(sheets.map((s) => s.message)).toEqual([
      errorMessage(new WalletError("request.undeclined")),
    ]),
  )
})

describe("sharing a link", () => {
  const LINK = "https://zk.money/r/abc"
  let copied: string[]
  /** The browser's share sheet, its clipboard, and the legacy copy, which always refuses here. */
  const browser = (share: (() => Promise<void>) | undefined, clipboard: "works" | "refuses") => {
    copied = []
    if (share) Object.defineProperty(navigator, "share", { configurable: true, value: share })
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (clipboard === "refuses") throw new DOMException("refused", "NotAllowedError")
          copied.push(text)
        },
      },
    })
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => false })
  }
  afterEach(() => {
    Reflect.deleteProperty(navigator, "share")
    Reflect.deleteProperty(navigator, "clipboard")
    Reflect.deleteProperty(document, "execCommand")
  })
  /** Shares, and lets the share and any copy settle. */
  const share = async () => {
    await act(async () => host.shareLink(LINK, "Pay me"))
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  }

  it("copies the link when the share sheet refuses it", async () => {
    browser(() => Promise.reject(new DOMException("refused", "NotAllowedError")), "works")
    await share()
    expect(copied).toEqual([LINK])
    expect(sheets).toEqual([])
  })

  it("copies nothing when the person closes the share sheet", async () => {
    browser(() => Promise.reject(new DOMException("closed", "AbortError")), "works")
    await share()
    expect(copied).toEqual([])
    expect(sheets).toEqual([])
  })

  it("opens the error sheet with share.linkUncopied's words when the link can't be copied", async () => {
    browser(undefined, "refuses")
    await share()
    expect(sheets.map((s) => s.message)).toEqual([
      errorMessage(new WalletError("share.linkUncopied")),
    ])
  })
})
