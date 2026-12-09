// @vitest-environment node
/** Where the messaging banner says messaging stands, read from the client Service's state. */
import { describe, expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { ServiceState } from "@obsidion/front-core/headless"
import { messagingState, type MessagingState } from "../../src/contacts/messaging"

const failed = (error: unknown): ServiceState<unknown> => ({ status: "failed", error })

describe("messagingState", () => {
  it.each<{ name: string; client: ServiceState<unknown>; state: MessagingState }>([
    { name: "a client not built yet", client: { status: "pending" }, state: "starting" },
    { name: "a built client", client: { status: "ready", value: {} }, state: "ready" },
    {
      name: "a browser that cannot run the client",
      client: failed(new WalletError("messaging.unsupported", "no OPFS")),
      state: "unsupported",
    },
    {
      name: "a failed build",
      client: failed(new WalletError("messaging.failed", "network")),
      state: "failed",
    },
    {
      name: "a build that failed with no code",
      client: failed(new Error("boom")),
      state: "failed",
    },
  ])("reads $name as $state", ({ client, state }) => {
    expect(messagingState(client)).toBe(state)
  })
})
