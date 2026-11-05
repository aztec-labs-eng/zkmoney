// An account's tasks run once their needs are ready, once per session.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fixed, startRuntime } from "@obsidion/front-core"
import type { ContactStorage } from "@obsidion/front-core"
import type { ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import { historicImports } from "../../src/features/migration/historicActivityImport"
import { namespaceOf } from "../../src/session/session"
import { testCore } from "../support/page"
import { withdrawalRescan } from "../../src/features/withdraw/withdrawGateway"
import { later, onceSteps, sessions, table } from "../../../front-core/test/engine/taskTable"

const WALLET = { node: "node" } as unknown as ObsidionWallet
const ACCOUNT = {} as ObsidionAccount
const TOKEN = { symbol: "DAI" } as unknown as TokenService
const ends: (() => void)[] = []
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  for (const end of ends.splice(0)) end()
  vi.useRealTimers()
})

/** Sessions whose milestones are reached when `stage` resolves. */
function harness(stage: () => Promise<boolean> = async () => true) {
  const after = vi.fn<(after: unknown, signal?: AbortSignal) => Promise<boolean>>(stage)
  const h = sessions(startRuntime, { after, reached: () => false })
  ends.push(h.end)
  return { ...h, after }
}

describe("the account's one-shot rescans and imports", () => {
  it("rescans Main's withdrawals once per session, once the token is ready", async () => {
    const h = harness()
    const token = later<TokenService>("token")
    const rescan = vi.fn(async () => [])
    h.tasks.push(
      withdrawalRescan(
        {
          wallet: fixed("wallet", WALLET),
          account: fixed("account", ACCOUNT),
          token: token.resource,
        },
        rescan,
      ),
    )
    await table(
      onceSteps(h, () => token.ready(TOKEN)),
      () => rescan.mock.calls.length,
    )
    expect(rescan).toHaveBeenLastCalledWith(WALLET, ACCOUNT, [{ tokenService: TOKEN }])
  })

  it("imports the account's retired activity and contacts once per session, once the wallet is ready", async () => {
    const h = harness()
    const wallet = later<ObsidionWallet>("wallet")
    const activity = vi.fn(async () => null)
    const contacts = vi.fn<(storageId: string, contacts: unknown) => Promise<number>>(async () => 0)
    const account = { storageId: "acct", contacts: {} as ContactStorage }
    const own = { ...testCore(), namespace: namespaceOf("acct") }
    h.tasks.push(...historicImports(wallet.resource, account, own, { activity, contacts }))
    await table(
      onceSteps(h, () => wallet.ready(WALLET)),
      () => activity.mock.calls.length,
    )
    expect(contacts).toHaveBeenCalledTimes(2)
    expect(contacts).toHaveBeenLastCalledWith("acct", account.contacts)
    expect(activity).toHaveBeenLastCalledWith("acct")
  })
})
