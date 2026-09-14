/** Direct Prove requests must authenticate MIME headers before any job is persisted. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { verifyMessage, type DkimVerification } from "@obsidion/mail-core"
import { getRawMessage } from "../src/gmail/client"
import { signedBodyFor } from "../src/background/prove"
import { attachedMessage, printedMessage } from "./e2e/message"

vi.mock("../src/gmail/client", () => ({ getRawMessage: vi.fn() }))
vi.mock("@obsidion/mail-core", async (original) => ({
  ...await original<typeof import("@obsidion/mail-core")>(),
  verifyMessage: vi.fn(),
}))

let verification: DkimVerification
beforeEach(async () => {
  vi.clearAllMocks()
  const actual = await vi.importActual<typeof import("@obsidion/mail-core")>("@obsidion/mail-core")
  const fixture = attachedMessage()
  verification = await actual.verifyMessage(fixture.raw, {
    lookupKey: fixture.lookupKey!, allowExpired: true,
  })
  expect(verification.outcome).toBe("verified-and-aligned")
  vi.mocked(getRawMessage).mockResolvedValue(fixture.raw)
  vi.mocked(verifyMessage).mockResolvedValue(verification)
})

describe("manual PDF proof admission", () => {
  it("accepts a matching authenticated outer MIME boundary", async () => {
    expect((await signedBodyFor("invoice")).bytes).toBeGreaterThan(0)
  })

  it.each(["absent", "unsigned", "duplicate", "different", "overlong", "trailing blank line"])(
    "refuses %s signed MIME metadata before returning work to the queue", async (kind) => {
      const header = verification.preimage!.header
      const signedHeader = kind === "unsigned" ? "from:billing@supplier.example" :
        kind === "duplicate" ? `${header}\r\ncontent-type:multipart/mixed; boundary=other` :
        kind === "overlong" ? `x-padding:${"a".repeat(800)}\r\n${header}` :
        kind === "trailing blank line" ? `${header}\r\n\r\n` :
        header.replace(/boundary="[^"]+"/, 'boundary="other"')
      vi.mocked(verifyMessage).mockResolvedValue({
        ...verification,
        preimage: kind === "absent" ? null : { ...verification.preimage!, header: signedHeader },
      })
      await expect(signedBodyFor("invoice")).rejects.toThrow(/MIME|header|Content-Type|boundary|signed/i)
    },
  )

  it("keeps text-only proof admission independent of MIME attachment headers", async () => {
    const fixture = printedMessage()
    const actual = await vi.importActual<typeof import("@obsidion/mail-core")>("@obsidion/mail-core")
    const text = await actual.verifyMessage(fixture.raw, {
      lookupKey: fixture.lookupKey!, allowExpired: true,
    })
    vi.mocked(getRawMessage).mockResolvedValue(fixture.raw)
    vi.mocked(verifyMessage).mockResolvedValue({ ...text, preimage: null })
    expect((await signedBodyFor("invoice")).bytes).toBeGreaterThan(0)
  })
})
