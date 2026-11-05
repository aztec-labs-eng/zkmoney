/**
 * Receive shows the code its read resolved, even when the account's saved codes cannot be listed.
 */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ContractService } from "@obsidion/sdk"
import {
  ContractServiceProvider,
  fixed,
  memoryStore,
  type ReceiveCode,
  type ReceiveCodes,
} from "@obsidion/front-core"
import { useReceiveCode } from "../../../src/features/receive/useReceiveCode"
import { closeSession } from "../../../src/session/session"
import { setIdentity } from "../../support/identity"
import { openTestSession } from "../../support/session"

// A sandbox service: no manifest to gate on.
const contractService = fixed("contractService", {
  getOxideClient: () => null,
} as unknown as ContractService)

const ACCOUNT = `0x${"1d".repeat(32)}`

/** Minted for the signed-in account, so Receive keeps it. */
const SAVED: ReceiveCode = {
  requestId: "0xr1",
  url: "https://wallet.zk.money/pay/river#saved",
  amount: 0,
  expiresAt: Date.now() + 86_400_000,
  requester: ACCOUNT,
}

/** Codes whose list failed to load, while a read by id still answers. */
const unlistedCodes = (): ReceiveCodes => ({
  view: memoryStore({ records: [], loaded: false, failed: true }).readonly,
  get: async (id) => (id === "0xnet.river" ? SAVED : null),
  put: async () => {},
})

const roots: ReturnType<typeof createRoot>[] = []
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((root) => root.unmount()))
  closeSession()
})

describe("useReceiveCode", () => {
  it("shows the code its read resolved when the saved codes cannot be listed", async () => {
    openTestSession({
      wallet: { networkId: "0xnet" },
      token: {},
      sipaAddresses: { readyAddress: async () => null },
      receiveCodes: unlistedCodes(),
    })
    await setIdentity({ handle: "river", address: ACCOUNT })
    let seen: ReturnType<typeof useReceiveCode> | undefined
    const Probe = () => {
      seen = useReceiveCode(true)
      return null
    }
    const root = createRoot(document.createElement("div"))
    roots.push(root)
    await act(async () =>
      root.render(
        <ContractServiceProvider contractService={contractService}>
          <Probe />
        </ContractServiceProvider>,
      ),
    )
    await vi.waitFor(() => expect(seen?.code).toEqual(SAVED))
  })
})
