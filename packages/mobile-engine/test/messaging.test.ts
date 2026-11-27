// The page's messaging before and without an XMTP client. Node has no Worker or OPFS, as a web view
// that cannot run the client.
import { memoryStore, type Session } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { pageMessaging } from "../src/app/messaging"

const messaging = () => pageMessaging({ visible: memoryStore(true).readonly, env: "dev" })

/** An account's Session as far as opening its messaging reads it. */
const session = {
  contacts: {},
  xmtpCursors: {},
  xmtpInbox: {},
} as unknown as Session

describe("the page's messaging", () => {
  it("has no sender, and says it is starting, before an account opens", () => {
    const page = messaging()
    expect(page.broadcaster()).toBeNull()
    expect(page.unavailableCode()).toBe("messaging.starting")
  })

  it("says messaging is unsupported where the client cannot run, until the account closes", () => {
    const page = messaging()
    const close = page.open(session, "0xrollup")
    expect(page.broadcaster()).toBeNull()
    expect(page.unavailableCode()).toBe("messaging.unsupported")
    close()
    expect(page.unavailableCode()).toBe("messaging.starting")
  })

  it("refuses a Session without an account", () => {
    expect(() => messaging().open({ ...session, xmtpInbox: null } as Session, "0xrollup")).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
  })
})
