/** The Tor section of the desktop launcher's settings page, and what a save sends for it. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import type { DesktopSettingsState } from "../../src/desktopSettings/state"

import { DesktopSettingsScreen } from "../../src/desktopSettings/DesktopSettingsScreen"
import copy from "../../src/desktopSettings/TorSetting/TorSetting.copy"

const OFF = { saved: false, proxy: "127.0.0.1:9150", running: false, state: null }
const ON = { saved: true, proxy: "127.0.0.1:9150", running: true, state: "connected" as const }

let calls: { path: string; body: Record<string, unknown> }[]
let relaunchStatus: string
let reachable: boolean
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
const save = () => act(async () => (byId("dsettings-save") as HTMLElement).click())
const toggle = () => act(() => torSwitch().click())
const proxyField = () => container.querySelector<HTMLInputElement>("#tor-proxy")!

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  localStorage.clear()
  calls = []
  relaunchStatus = "accepted"
  reachable = true
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      calls.push({ path, body: JSON.parse(String(init.body)) })
      const answer = { ok: true, status: relaunchStatus, reachable }
      return new Response(JSON.stringify(answer), { status: 200 })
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

  it("turning it on saves it and restarts the launcher", async () => {
    relaunchStatus = "restarting"
    await mount(state())
    toggle()
    await save()
    expect(calls.map((c) => c.path)).toEqual([
      "/desktop-settings/save",
      "/desktop-settings/relaunch",
    ])
    expect(calls[0].body.torEnabled).toBe(true)
  })

  it("an unchanged box sends no Tor value, so the launcher keeps the file's", async () => {
    await mount(state({ tor: ON }))
    expect(torSwitch().checked).toBe(true)
    const url = container.querySelector<HTMLInputElement>("#config-profile-url")!
    type(url, "https://cdn.example/profiles/v5/current.json")
    await save()
    expect(calls[0].path).toBe("/desktop-settings/save")
    expect(calls[0].body).not.toHaveProperty("torEnabled")
    expect(calls[0].body).not.toHaveProperty("torProxy")
  })

  it("saves a changed proxy address and says the app restarts with it", async () => {
    await mount(state({ tor: ON }))
    expect(proxyField().value).toBe("127.0.0.1:9150")
    type(proxyField(), "127.0.0.1:9050")
    expect(byId("dsettings-tor-state")!.textContent).toContain(copy.pendingProxy)
    await save()
    expect(calls[0].body.torProxy).toBe("127.0.0.1:9050")
    expect(calls[0].body).not.toHaveProperty("torEnabled")
  })

  it("tests the typed address and reports whether the proxy answered", async () => {
    await mount(state())
    type(proxyField(), "127.0.0.1:9050")
    const test = () => act(async () => (byId("dsettings-tor-test") as HTMLElement).click())
    await test()
    expect(calls).toEqual([
      { path: "/desktop-settings/test-tor", body: { token: "tok", torProxy: "127.0.0.1:9050" } },
    ])
    expect(byId("dsettings-tor-test-result")!.textContent).toBe(copy.reachable)
    reachable = false
    await test()
    expect(byId("dsettings-tor-test-result")!.textContent).toBe(copy.unreachable)
  })

  // A page opened with Tor off still sends off: another window may have saved on since.
  it.each([
    ["on", ON],
    ["off", OFF],
  ])("a reset turns it off on a page opened with it %s", async (_, tor) => {
    await mount(state({ tor }))
    act(() => (byId("dsettings-reset") as HTMLElement).click())
    expect(torSwitch().checked).toBe(false)
    await save()
    expect(calls[0].body.torEnabled).toBe(false)
    expect(calls[0].body.torProxy).toBe("")
  })

  it("is locked under an environment override", async () => {
    await mount(state({ tor: ON, sources: { torEnabled: "env" } }))
    expect(torSwitch().disabled).toBe(true)
  })
})
