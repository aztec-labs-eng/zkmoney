// Link recovery waits for a new link's create before it runs, and shows a refused one under its code
// alone, never by its text.
import { act } from "react"
import { WalletError } from "@obsidion/core/errors"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Root } from "react-dom/client"
import { asOperation } from "../../support/handOff"
import { pageRoot } from "../../support/page"
import { onReported } from "../../support/errors"
import type { ErrorModalPayload } from "../../../src/errors/errorModal"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"
import copy from "@obsidion/wallet-features/paylink/LinkRecoverModal/LinkRecoverModal.copy"

const h = vi.hoisted(() => ({
  recoverSponsoredLink: vi.fn(),
}))

vi.mock("../../../../wallet-features/src/flows/paylink/sponsoredPaylink", () => ({
  recoverSponsoredLink: (...args: unknown[]) =>
    asOperation(h.recoverSponsoredLink, "paylink-reclaim")(...args),
}))

const { LinkRecoverModal } = await import("../../../src/ui/paylink/LinkRecoverModal")

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const DEPS = {} as never
const CREATED_MS = Date.UTC(2026, 4, 1, 12, 0)

describe("LinkRecoverModal", () => {
  let container: HTMLDivElement
  let root: Root

  const button = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title)

  const onClose = vi.fn()
  const render = (action: "reclaim" | "cancel", deps: unknown = DEPS, previous = false) =>
    // `deps` is passed through as-is; pass null (not undefined) for the still-loading case, or the
    // default parameter takes over.
    act(async () => {
      root.render(
        <LinkRecoverModal
          action={action}
          deps={deps as never}
          fragment="frag"
          amount="30 DAI"
          createdMs={CREATED_MS}
          untilClaimableSec={Math.floor(CREATED_MS / 1000) + 86_400}
          previous={previous}
          onClose={onClose}
        />,
      )
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    h.recoverSponsoredLink.mockResolvedValue(undefined)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  it("waits out a new link's create without reading as this link", async () => {
    let finish!: () => void
    const creating = asOperation(
      () => new Promise<void>((resolve) => (finish = resolve)),
      "paylink-create",
    )()
    await render("cancel")
    const waiting = button("Waiting for your new paylink to be created")
    expect(waiting?.disabled).toBe(true)
    await act(async () => {
      finish()
      await creating
    })
    expect(button("Cancel link")?.disabled).toBe(false)
  })

  it.each([
    [
      "cancel",
      "a spent nullifier",
      "Assertion failed: nullifier already exists",
      "paylink.alreadySpent",
    ],
    ["reclaim", "a closed window", "Invalid expiration timestamp", "paylink.windowClosed"],
  ] as const)("shows a %s refused by %s under its code", async (action, _, text, code) => {
    h.recoverSponsoredLink.mockRejectedValueOnce(
      new WalletError(code, undefined, { cause: new Error(text) }),
    )
    const shown: ErrorModalPayload[] = []
    const off = onReported((p) => void shown.push(p))
    await render(action)
    await act(async () => button(copy.actions[action].cta)?.click())
    await vi.waitFor(() => expect(shown).toHaveLength(1))
    off()
    expect(shown).toMatchObject([
      {
        title: errorCatalog[code].title,
        message: errorCatalog[code].words,
        context: `paylink:${action}`,
      },
    ])
    expect(shown[0]?.showReport).toBeUndefined()
  })

  it("shows a refusal its send left uncoded as an unknown failure, whatever its text", async () => {
    h.recoverSponsoredLink.mockRejectedValueOnce(
      new Error("Assertion failed: nullifier already exists"),
    )
    const shown: ErrorModalPayload[] = []
    const off = onReported((p) => void shown.push(p))
    await render("cancel")
    await act(async () => button(copy.actions.cancel.cta)?.click())
    await vi.waitFor(() => expect(shown).toHaveLength(1))
    off()
    expect(shown).toMatchObject([
      { message: errorCatalog.unknown.words, context: "paylink:cancel", showReport: true },
    ])
  })

  it.each(["cancel", "reclaim"] as const)(
    "says a %s of a link the earlier address made refunds there, in place of the balance",
    async (action) => {
      await render(action, DEPS, true)
      expect(container.textContent).toContain(copy.actions[action].previous)
      expect(container.textContent).not.toContain(copy.actions[action].explainer)
    },
  )
})
