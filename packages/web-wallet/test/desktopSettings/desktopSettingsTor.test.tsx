/** The Tor section of the desktop launcher's settings page, and what a save sends for it. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import type { DesktopSettingsState } from "../../src/desktopSettings/state"
import copy from "../../src/desktopSettings/TorSetting/TorSetting.copy"

vi.mock("@obsidion/web-ds", () => ({
  Icon: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick: () => void }) => (
    <button data-testid="dsettings-save" onClick={onClick}>
      {title}
    </button>
  ),
}))

const { DesktopSettingsScreen } = await import("../../src/desktopSettings/DesktopSettingsScreen")

const OFF = { saved: false, running: false, state: null }
const ON = { saved: true, running: true, state: "connected" as const }

let calls: { path: string; body: Record<string, unknown> }[]
let relaunchStatus: string
let root: Root
let container: HTMLDivElement

function state(overrides: Partial<DesktopSettingsState> = {}): DesktopSettingsState {
  return {
    token: "tok",
    values: {},
    sources: {},
    problems: [],
    profile: { url: null, overridden: false, baked: null },
    profileProbe: null,
    tor: OFF,
    ...overrides,
  }
}

async function mount(s: DesktopSettingsState) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root.render(<DesktopSettingsScreen state={s} network={Network.TESTNET} />))
}

const byId = (id: string) => container.querySelector(`[data-testid="${id}"]`)
const torSwitch = () => byId("dsettings-tor")!.querySelector<HTMLInputElement>("input")!
const torState = () => byId("dsettings-tor-state")?.textContent
const save = () => act(async () => (byId("dsettings-save") as HTMLButtonElement).click())
const toggle = () => act(() => torSwitch().click())

beforeEach(() => {
  localStorage.clear()
  calls = []
  relaunchStatus = "accepted"
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      calls.push({ path, body: JSON.parse(String(init.body)) })
      return new Response(JSON.stringify({ ok: true, status: relaunchStatus }), { status: 200 })
    }),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe("the Tor setting", () => {
  it("is absent from a launcher without it, and a save then carries no Tor value", async () => {
    await mount(state({ tor: null }))
    expect(byId("dsettings-tor")).toBeNull()
    await save()
    expect(calls.every((c) => !("torEnabled" in c.body))).toBe(true)
  })

  it("is off by default and says what it changes and what it leaves out", async () => {
    await mount(state())
    expect(torSwitch().checked).toBe(false)
    expect(torState()).toBe(copy.state.off)
    expect(byId("dsettings-tor")!.textContent).toContain(copy.intro)
    expect(byId("dsettings-tor-outside")!.textContent).toBe(copy.outside)
  })

  it("turning it on saves it and restarts the launcher", async () => {
    relaunchStatus = "restarting"
    await mount(state())
    toggle()
    expect(torState()).toBe(`${copy.state.off} ${copy.pendingOn}`)
    await save()
    expect(calls.map((c) => c.path)).toEqual([
      "/desktop-settings/save",
      "/desktop-settings/relaunch",
    ])
    expect(calls[0].body.torEnabled).toBe(true)
    expect(byId("dsettings-status")!.textContent).toContain("Restarting zk.money Desktop")
  })

  it("an unchanged box sends no Tor value, so the launcher keeps the file's", async () => {
    await mount(state({ tor: ON }))
    expect(torSwitch().checked).toBe(true)
    expect(torState()).toBe(copy.state.connected)
    const url = container.querySelector<HTMLInputElement>("#config-profile-url")!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        url,
        "https://cdn.example/profiles/v5/current.json",
      )
      url.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await save()
    expect(calls[0].path).toBe("/desktop-settings/save")
    expect(calls[0].body).not.toHaveProperty("torEnabled")
  })

  it("a reset turns it off", async () => {
    await mount(state({ tor: ON }))
    const reset = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Reset all to defaults",
    )!
    act(() => reset.click())
    expect(torSwitch().checked).toBe(false)
    await save()
    expect(calls[0].body.torEnabled).toBe(false)
  })

  it("under an environment override: named, locked, and promising no change", async () => {
    await mount(state({ tor: ON, sources: { torEnabled: "env" } }))
    expect(byId("dsettings-tor")!.textContent).toContain("OBSIDION_TOR_ENABLED")
    expect(torSwitch().disabled).toBe(true)
    expect(torState()).toBe(copy.state.connected)
  })
})
