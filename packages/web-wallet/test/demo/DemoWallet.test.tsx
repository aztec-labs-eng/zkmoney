// @vitest-environment-options {"url":"http://localhost/?=demo"}
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { createPace } from "@obsidion/core/cadence"
import { expect, it, vi } from "vitest"
import { resolveBootConfig } from "../../src/config/env"
import { demoBootInput } from "../../src/app/practice/demoProfile"
import { seedPracticeWallet } from "../../src/app/practice/seedPracticeWallet"
import { ContactPayScreen } from "../../src/features/contacts/ContactPayScreen/ContactPayScreen"
import { recordPracticeMove } from "../../src/app/practice/recordPracticeMove"
import { closeWalletStore } from "../../src/platform/storage/walletStorage"
import { closeSession, openedSession } from "../../src/session/session"

vi.hoisted(() => vi.stubEnv("VITE_SIGNUP_DEMO", "true"))

it("records only confirmed demo payments and requests, and starts a fresh visit at $100", async () => {
  const boot = await resolveBootConfig(demoBootInput({}))
  const visit = async () => {
    closeSession()
    await closeWalletStore()
    await seedPracticeWallet(boot, createPace())
    return openedSession.get()!
  }
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  let count = 0
  const form = async (mode: "send" | "request") => {
    await act(() =>
      root.render(
        <MemoryRouter key={++count} initialEntries={["/contacts/mira-demo/" + mode]}>
          <Routes>
            <Route path="/contacts/:idOrTag/:mode" element={<ContactPayScreen mode={mode} />} />
            <Route path="*" element={null} />
          </Routes>
        </MemoryRouter>,
      ),
    )
  }
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((el) => el.textContent === label)!
  const enter = async (mode: "send" | "request") => {
    await form(mode)
    const input = host.querySelector("input")!
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "5")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(() => button(mode === "send" ? "Send funds" : "Request funds").click())
  }
  try {
    const session = await visit()
    const balance = () => session.balances.view.get().main?.atomic
    const before = await session.transfers.all()
    await enter("send")
    await act(() => host.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click())
    expect(balance()).toBe(100n * 10n ** 18n)
    expect(await session.transfers.all()).toEqual(before)
    await enter("send")
    await act(async () => {
      const confirm = button("Confirm practice send")
      confirm.click()
      confirm.click()
    })
    expect(balance()).toBe(95n * 10n ** 18n)
    const rows = await session.transfers.all()
    expect(rows).toHaveLength(before.length + 1)
    expect(rows).toContainEqual(
      expect.objectContaining({ toTag: "mira-demo", amountAtomic: 5n * 10n ** 18n }),
    )
    await enter("request")
    await act(async () => button("Create practice request").click())
    expect(await session.requests.all()).toContainEqual(
      expect.objectContaining({
        amount: 5,
        contactTag: "mira-demo",
        direction: "outgoing",
        status: "pending",
      }),
    )
    expect(balance()).toBe(95n * 10n ** 18n)
    const next = await visit()
    expect(next.balances.view.get().main?.atomic).toBe(100n * 10n ** 18n)
    expect((await next.transfers.all()).some((t) => t.id.startsWith("practice-"))).toBe(false)
    expect((await next.requests.all()).some((r) => r.id.startsWith("practice-"))).toBe(false)
    const holding = next.savingsLine.get().lines[0]!
    await recordPracticeMove(next, holding, "in", 10n * 10n ** 18n)
    await recordPracticeMove(next, holding, "out", 4n * 10n ** 18n)
    expect(next.balances.view.get().main?.atomic).toBe(94n * 10n ** 18n)
    expect(next.savingsLine.get().lines[0]?.shares).toBe(31n * 10n ** 18n)
    expect(next.moves.view.get().records.map((r) => [r.direction, r.phase])).toEqual(
      expect.arrayContaining([
        ["in", "claimed"],
        ["out", "claimed"],
      ]),
    )
  } finally {
    await act(() => root.unmount())
    host.remove()
    closeSession()
    await closeWalletStore()
  }
}, 30000)
