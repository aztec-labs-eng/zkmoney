/**
 * The keep-open notice follows the operation that binds the tab: up from its start, through its proof
 * and hand-off, over any open sheet, then sent for a moment once the hash is saved. A failure leaves
 * the report to the bell.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WalletError, type OperationEvent } from "@obsidion/front-core"
import { activeNamespace, switchSession } from "../../../src/session/session"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { KeepOpenNotice } from "../../../src/ui/operations/KeepOpenNotice/KeepOpenNotice"
import { AttentionProvider } from "../../../src/ui/parts/AttentionProvider/AttentionProvider"
import { Modal } from "../../../src/ui/parts/Modal"
import copy from "@obsidion/wallet-features/operations/KeepOpenNotice.copy"
import { flowCopy } from "@obsidion/wallet-features/operations/operationCopy"
import {
  runOperation,
  SAFE_SHOWN_MS,
  type OperationFlow,
  type OperationHandle,
  type OperationInput,
} from "@obsidion/wallet-features/operations/operations"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { fundingSummary } from "@obsidion/wallet-features/flows/backupPasskey/fundingFigures"
import { withdrawingCopy } from "@obsidion/wallet-features/cutover/cutoverCopy"
import refundCopy from "@obsidion/wallet-features/deposit/recovery/FrozenDepositRefundModal.copy"
import upgradeCopy from "@obsidion/wallet-features/migration/MigrationDetectionMount/MigrationDetectionMount.copy"
import { migrationSummary } from "@obsidion/wallet-features/migration/upgradeCopy"
import { cashOutSummary } from "@obsidion/wallet-features/flows/paylink/paylinkExit"
import { requestLinkSummary } from "@obsidion/wallet-features/flows/requests/shortRequest"
import { moveSummary } from "@obsidion/wallet-features/flows/savings/moveSummary"
import { fmt } from "../../../src/lib/fmt"
import { tokenFigure, usdBalance } from "../../../src/ui/parts/format"
import { testCore, testPage, closeTestSession, pageRoot } from "../../support/page"
import { testSession } from "../../support/operations"

let container: HTMLDivElement
let root: Root
/** The running flow: its handle, how it ends, and what `runOperation` returns. */
let flow: { op: OperationHandle; end: (err?: Error) => void; done: Promise<void> } | undefined

beforeEach(async () => {
  localStorage.clear()
  switchSession(activeNamespace(testCore().device), pageSessionDeps(testPage()))
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
  await act(async () => root.render(<KeepOpenNotice />))
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await act(async () => flow?.end())
  flow = undefined
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
})

const notice = () => container.querySelector<HTMLElement>("[data-testid=keep-open-notice]")
const line = () => notice()?.getAttribute("data-line") ?? null

/**
 * An operation, a send by default, that runs until `flow.end`. Its proof has started, as it does
 * once the passkey signed, unless `proving` is false.
 */
async function start(
  operationId: string,
  named: Pick<OperationInput, "flow" | "summary"> = { flow: "send", summary: "$25" },
  proving = true,
) {
  let op: OperationHandle | undefined
  let end!: (err?: Error) => void
  const done = runOperation(
    testSession(),
    flowCancelled(testSession().page.platform),
    { operationId, ...named },
    (h) => {
      op = h
      return new Promise<void>((resolve, reject) => {
        end = (err) => (err ? reject(err) : resolve())
      })
    },
  )
  await act(async () => {
    while (!op) await new Promise((r) => setTimeout(r, 0))
  })
  flow = { op: op!, end, done }
  if (proving) await apply({ type: "proving", at: Date.now() })
}

const apply = (event: OperationEvent) =>
  act(async () => void (await testSession().operations.apply(flow!.op.operationId, event)))

const sent = () => act(async () => flow!.op.sent(`0x${"ab".repeat(32)}`))

/** Every operation that binds the tab, as its caller names it. */
const TAB_BOUND: ReadonlyArray<[string, OperationFlow, string]> = [
  ["a send", "send", "$24 to @ada"],
  ["a withdrawal", "withdraw", "$25 to Ethereum"],
  [
    "an old version's withdrawal",
    "old-version-withdraw",
    withdrawingCopy.summary(usdBalance("1280")),
  ],
  [
    "a v5 deposit's refund",
    "deposit-refund",
    fmt(refundCopy.operationSummary, { amount: tokenFigure("1250", "USDC") }),
  ],
  ["a backup passkey's funding", "withdraw", fundingSummary(2n * 10n ** 18n)],
  ["a move to Savings", "savings", moveSummary("in", 5n * 10n ** 18n)],
  ["a paylink", "paylink-create", "$25 paylink"],
  ["a paylink's claim", "paylink-claim", "$25 paylink"],
  ["a paylink's recovery", "paylink-reclaim", "$25 paylink"],
  ["a paylink's cash-out", "paylink-claim-l1", cashOutSummary()],
  [
    "a request link",
    "request-link",
    requestLinkSummary({ atomic: 1500n * 10n ** 18n, decimals: 18 }),
  ],
  [
    "a request link for any amount",
    "request-link",
    requestLinkSummary({ atomic: 0n, decimals: 18 }),
  ],
  ["an upgrade", "migration", migrationSummary("1240")],
  [
    "an upgrade that moves only the account",
    "migration",
    fmt(upgradeCopy.summary, { handle: "ada" }),
  ],
]

/** The words of a line by their first five letters, so "Upgrading" and "Upgrade" match. */
const stems = (text: string) =>
  (text.toLowerCase().match(/[a-z]{4,}/g) ?? []).map((w) => w.slice(0, 5))

/** Ends the flow with `err`, which `runOperation` throws on. */
const fail = (err: Error) =>
  act(async () => {
    flow!.end(err)
    await expect(flow!.done).rejects.toThrow()
  })

describe("KeepOpenNotice", () => {
  it("shows nothing while nothing binds the tab", () => {
    expect(line()).toBeNull()
  })

  it("shows over an open sheet, since no sheet says to keep the tab open", async () => {
    const page = (sheet: boolean) => (
      <AttentionProvider>
        <KeepOpenNotice />
        {sheet && (
          <Modal title="Sheet" onClose={() => {}}>
            <p />
          </Modal>
        )}
      </AttentionProvider>
    )
    await act(async () => root.render(page(true)))
    await start("op-sheet")
    expect(line()).toBe("keep")
    expect(notice()?.getAttribute("popover")).toBe("manual")
    await act(async () => root.render(page(false)))
    expect(line()).toBe("keep")
    expect(notice()?.hasAttribute("popover")).toBe(false)
  })

  const dim = () => document.querySelector("[data-testid=keep-open-scrim]")
  /** The room a screen's top bar gives the notice. */
  const barSlot = () => container.appendChild(document.createElement("div"))

  it.each([
    ["a request link, whose hand-out shows no wait", "request-link", true],
    ["a send, whose sheet shows the wait", "send", false],
  ] as const)("dims the page as the notice first shows for %s: %s", async (_name, kind, dims) => {
    await act(async () => root.render(<KeepOpenNotice slot={barSlot()} />))
    await start(`op-${kind}-dim`, { flow: kind, summary: "$25" })
    expect(line()).toBe("keep")
    expect(dim() !== null).toBe(dims)
  })

  it.each([
    ["after it arrived", true],
    ["before it arrived", false],
  ])(
    "brings a request link's notice in once, so a screen opened %s draws it in place",
    async (_name, arrived) => {
      await act(async () => root.render(<KeepOpenNotice slot={barSlot()} />))
      await start(`op-link-${arrived}`, { flow: "request-link", summary: "$25 request link" })
      expect(dim()).not.toBeNull()
      if (arrived)
        await act(
          async () => void dim()!.dispatchEvent(new Event("animationend", { bubbles: true })),
        )
      await act(async () => root.render(<KeepOpenNotice slot={barSlot()} />))
      expect(line()).toBe("keep")
      expect(dim()).toBeNull()
    },
  )

  it("waits out the passkey, keeps the tab through the proof and the hand-off, and is safe once sent", async () => {
    const { signing } = testSession().page.prover
    await start("op-keep", undefined, false)
    await act(async () => signing.start())
    expect(line()).toBeNull()
    await act(async () => signing.end())
    expect(line()).toBeNull()
    await apply({ type: "proving", at: Date.now() })
    expect(line()).toBe("keep")
    await act(async () => signing.start())
    expect(line()).toBeNull()
    await act(async () => signing.end())
    expect(line()).toBe("keep")
    await apply({ type: "handedOff", at: Date.now() })
    expect(line()).toBe("keep")
    await act(async () => flow!.op.sent(`0x${"ab".repeat(32)}`))
    expect(line()).toBe("safe")
    await act(async () => {
      flow!.end()
      await flow!.done
    })
    expect(line()).toBe("safe")
  })

  it("fades out over the moment it shows once sent, then goes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await start("op-gone")
    await act(async () => flow!.op.sent(`0x${"ab".repeat(32)}`))
    expect(line()).toBe("safe")
    expect(notice()?.style.getPropertyValue("--shown")).toBe(`${SAFE_SHOWN_MS}ms`)
    await act(async () => void (await vi.advanceTimersByTimeAsync(SAFE_SHOWN_MS - 1_500)))
    expect(line()).toBe("safe")
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_500)))
    expect(line()).toBeNull()
  })

  it("says a failure for a moment, without a way to try again, then leaves it to the bell", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await start("op-fail", { flow: "send", summary: "$24 to @ada" })
    const lines: (string | null)[] = []
    const watch = new MutationObserver(() => lines.push(line()))
    watch.observe(container, { subtree: true, childList: true, attributes: true })
    await fail(new WalletError("unknown", "proof failed"))
    watch.disconnect()
    // It never leaves between its two lines, so nothing under it moves.
    expect(lines).not.toContain(null)
    expect(line()).toBe("failed")
    const said = notice()!.querySelector("strong")!
    expect(said.textContent).toBe(flowCopy("send").failed)
    expect(said.nextElementSibling?.textContent).toBe(copy.failed.send)
    expect(notice()!.querySelector("button")).toBeNull()
    await act(async () => void (await vi.advanceTimersByTimeAsync(SAFE_SHOWN_MS + 1_000)))
    expect(line()).toBeNull()
  })

  it.each(TAB_BOUND)("names what a failed %s left behind", async (_name, kind, summary) => {
    await start(`op-${kind}-failed`, { flow: kind, summary })
    await fail(new WalletError("unknown", "proof failed"))
    expect(line()).toBe("failed")
    expect(notice()!.querySelector("strong")!.textContent).toBe(flowCopy(kind).failed)
    expect(copy.failed[kind]).toBeTruthy()
  })

  // ZKM-2173: the line is the flow's verb, then the operation's summary, so the verb is one word and
  // the summary names what moves, never the action again ("Upgrading Upgrade").
  it.each(
    TAB_BOUND.flatMap(([name, kind, summary]) =>
      (kind === "migration" ? ["keep"] : ["keep", "safe"]).map((phase) => ({
        name,
        kind,
        summary,
        phase,
      })),
    ),
  )(
    "says $phase for $name, naming the action once, in the notice and the tab title",
    async ({ kind, summary, phase }) => {
      const { live } = flowCopy(kind)
      await start(`op-${kind}-${phase}`, { flow: kind, summary })
      if (phase === "safe") await sent()
      expect(line()).toBe(phase)
      const said = notice()!.querySelector("strong")!
      if (phase === "keep") {
        expect(live).toMatch(/^\S+$/)
        expect(stems(summary).filter((s) => stems(live).includes(s))).toEqual([])
        expect(said.textContent).toBe(fmt(copy.doing, { live, summary }))
        expect(document.title).toBe(fmt(copy.tabTitle.keep, { live }))
        const until = copy.until[kind] ?? copy.untilSent
        expect(said.nextElementSibling?.textContent).toBe(fmt(copy.keep, { place: "page", until }))
      } else {
        expect(said.textContent).toBe(copy.done[kind] ?? copy.sent)
        expect(said.nextElementSibling?.textContent).toBe(fmt(copy.safe, { summary }))
        expect(document.title).toBe(copy.tabTitle.safe)
      }
    },
  )

  it("leaves a flow the user cancelled before anything was sent", async () => {
    await start("op-cancel")
    await apply({ type: "proving", at: Date.now() })
    await fail(new WalletError("aborted", "Cancelled"))
    expect(line()).toBeNull()
    expect(await testSession().operations.get("op-cancel")).toBeUndefined()
  })
})
