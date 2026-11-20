// A rotated account rides only a note it holds itself.
import { RegistrationPendingError } from "@obsidion/front-core/headless"
import type { ClaimSponsorContext } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { ownNoteOnly } from "../src/app/rotatedAccount"

const HELD = { railId: 1 } as unknown as ClaimSponsorContext
const SUBSCRIBES = {
  railId: 1,
  subscribe: { gate: { kind: "registration" } },
} as unknown as ClaimSponsorContext

describe("a rotated account's batch", () => {
  it("rides a note the account holds itself", async () => {
    await expect(ownNoteOnly(Promise.resolve(HELD))).resolves.toBe(HELD)
  })

  it.each([
    { name: "would subscribe", picked: () => Promise.resolve(SUBSCRIBES) },
    {
      name: "waits on a registration",
      picked: () => Promise.reject(new RegistrationPendingError({ pending: "message" })),
    },
  ])("is refused where it $name, before anything is signed", async ({ picked }) => {
    await expect(ownNoteOnly(picked())).rejects.toMatchObject({ code: "account.rotated" })
  })

  it("keeps any other failure as it was", async () => {
    const failed = new Error("node unreachable")
    await expect(ownNoteOnly(Promise.reject(failed))).rejects.toBe(failed)
  })
})
