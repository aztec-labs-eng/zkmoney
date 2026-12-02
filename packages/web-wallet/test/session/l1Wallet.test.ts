import { onReported, testErrors } from "../support/errors"
import type { ErrorModalPayload } from "../../src/errors/errorModal"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { getAddress, http, type Hex } from "viem"
import { foundry } from "viem/chains"
import { createConfig, mock, type Config } from "wagmi"
import { connect, disconnect } from "wagmi/actions"
import {
  l1Account,
  l1WalletTransition,
  openL1Wallet,
  type L1WalletOwn,
} from "../../src/session/l1Wallet"
import type { L1Wallet } from "@obsidion/front-core"

const A = getAddress(`0x${"a1".repeat(20)}`)
const B = getAddress(`0x${"b2".repeat(20)}`)
const C = getAddress(`0x${"c3".repeat(20)}`)

let wagmi: Config
let l1: L1Wallet
let unwatch: () => void

const connector = () => wagmi.connectors[0]!
const walletSwitched = (accounts: Hex[]) => connector().emitter.emit("change", { accounts })

beforeEach(async () => {
  wagmi = createConfig({
    chains: [foundry],
    connectors: [mock({ accounts: [A, B, C] })],
    multiInjectedProviderDiscovery: false,
    transports: { [foundry.id]: http() },
    storage: null,
  })
  l1 = openL1Wallet({ wagmi, report: testErrors().report })
  unwatch = l1.view.subscribe(() => {})
  await connect(wagmi, { connector: connector() })
})

afterEach(() => unwatch())

describe("openL1Wallet: the picked account", () => {
  it("follows the wallet's first account until the app picks another", () => {
    expect(l1.view.get()).toMatchObject({ account: A, accounts: [A, B, C], chainId: foundry.id })
    l1.selectAccount(B)
    expect(l1.view.get().account).toBe(B)
  })

  it("keeps the pick while the wallet's active account stays", () => {
    l1.selectAccount(B)
    walletSwitched([A, B])
    expect(l1.view.get().account).toBe(B)
  })

  it("drops the pick for good once the wallet switches its active account", () => {
    l1.selectAccount(B)
    walletSwitched([C, A, B])
    expect(l1.view.get().account).toBe(C)
    walletSwitched([A, B, C])
    expect(l1.view.get().account).toBe(A)
  })

  it("drops the pick on disconnect", () => {
    l1.selectAccount(B)
    l1.disconnect()
    expect(l1.view.get()).toMatchObject({ account: null, accounts: [] })
  })
})

describe("openL1Wallet: connectAnother", () => {
  /** What `next` settled with by the next task, or "pending". */
  const outcome = <T>(next: Promise<T>) =>
    Promise.race([next, new Promise<"pending">((resolve) => setTimeout(() => resolve("pending")))])

  it("drops the wallet and asks for the picker until it shows", () => {
    void l1.connectAnother()
    expect(l1.view.get()).toMatchObject({ account: null, pickerOpen: true })
    expect(l1.view.get().reopen).toBeDefined()
    // RainbowKit's picker reports closed before it opens for the ask.
    l1.pickerSeen(false)
    expect(l1.view.get()).toMatchObject({ pickerOpen: true })
    l1.pickerSeen(true)
    expect(l1.view.get()).toMatchObject({ pickerOpen: true, reopen: undefined })
  })

  it("resolves with the wallet the picker connects, which wagmi stores before the picker closes", async () => {
    const next = l1.connectAnother()
    l1.pickerSeen(true)
    await connect(wagmi, { connector: connector() })
    l1.pickerSeen(false)
    await expect(next).resolves.toEqual({
      account: A,
      chainId: foundry.id,
      walletName: connector().name,
    })
    expect(l1.view.get()).toMatchObject({ account: A, pickerOpen: false })
  })

  it("resolves undefined once the picker closes with no wallet, and a later wallet changes nothing", async () => {
    const next = l1.connectAnother()
    l1.pickerSeen(true)
    l1.pickerSeen(false)
    expect(await outcome(next)).toBeUndefined()
    await connect(wagmi, { connector: connector() })
    await expect(next).resolves.toBeUndefined()
  })

  it("keeps waiting through a close while a connect the picker started is out", async () => {
    // No earlier wallet's teardown lands while the connect is out.
    await disconnect(wagmi)
    const next = l1.connectAnother()
    l1.pickerSeen(true)
    wagmi.setState((s) => ({ ...s, status: "connecting" }))
    l1.pickerSeen(false)
    expect(await outcome(next)).toBe("pending")
    await connect(wagmi, { connector: connector() })
    await expect(next).resolves.toMatchObject({ account: A })
  })

  it("resolves undefined when a later connectAnother replaced it", async () => {
    const first = l1.connectAnother()
    const second = l1.connectAnother()
    await expect(first).resolves.toBeUndefined()
    l1.pickerSeen(true)
    await connect(wagmi, { connector: connector() })
    await expect(second).resolves.toMatchObject({ account: A })
  })

  it("resolves undefined when its signal aborts", async () => {
    const ended = new AbortController()
    const next = l1.connectAnother(ended.signal)
    ended.abort()
    await expect(next).resolves.toBeUndefined()
    expect(l1.view.get().pickerOpen).toBe(false)
  })
})

describe("openL1Wallet: a failed switch", () => {
  it("reports a switch to a chain the wallet lacks, and stays on its chain", async () => {
    const shown: ErrorModalPayload[] = []
    const off = onReported((p) => void shown.push(p))
    expect(await l1.switchNetwork(1)).toBe(false)
    off()
    expect(l1.view.get()).toMatchObject({ chainId: foundry.id, connecting: false })
    expect(shown).toMatchObject([
      {
        context: "l1-wallet:network-switch",
        showReport: true,
        error: { name: "SwitchChainError" },
      },
    ])
  })
})

describe("l1WalletTransition", () => {
  const idle: L1WalletOwn = { pin: null, shown: false, switching: 0 }

  it("holds an ask until the picker shows for it, and ends only its own", () => {
    const asked = l1WalletTransition(idle, { type: "asked", id: 1 })
    expect(asked.ask).toEqual({ id: 1, seen: false })
    expect(l1WalletTransition(asked, { type: "seen", open: false })).toBe(asked)
    const seen = l1WalletTransition(asked, { type: "seen", open: true })
    expect(seen).toMatchObject({ shown: true, ask: { id: 1, seen: true } })
    expect(l1WalletTransition(seen, { type: "ended", id: 2 })).toBe(seen)
    expect(l1WalletTransition(seen, { type: "ended", id: 1 }).ask).toBeUndefined()
  })

  it("takes a picker that already shows as the ask's", () => {
    const shown = l1WalletTransition(idle, { type: "seen", open: true })
    expect(l1WalletTransition(shown, { type: "asked", id: 1 }).ask).toEqual({ id: 1, seen: true })
  })

  it("counts switches that overlap", () => {
    const two = [{ type: "switching" }, { type: "switching" }, { type: "switched" }] as const
    expect(two.reduce(l1WalletTransition, idle).switching).toBe(1)
  })
})

describe("l1Account", () => {
  it("follows the wallet's connected account, not the app's pick, and holds through a chain switch", () => {
    const account = l1Account(l1)
    const seen: (Hex | undefined)[] = []
    const unwatchAccount = account.subscribe(() => seen.push(account.get()))
    expect(account.get()).toBe(A)
    l1.selectAccount(B)
    expect(account.get()).toBe(A)
    walletSwitched([B, A])
    connector().emitter.emit("change", { chainId: 1 })
    unwatchAccount()
    walletSwitched([C])
    expect(seen).toEqual([B])
  })
})
