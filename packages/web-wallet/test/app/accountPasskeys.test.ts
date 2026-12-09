// The account passkeys Home lists, read from this browser's identity map.
import { bytesToBase64Url, encodeUserHandle, UNKNOWN_PROVENANCE } from "@obsidion/passkey-web"
import { describe, expect, it } from "vitest"
import { selectAccountPasskeys } from "../../src/app/signupBackup"
import type { DeviceState } from "../../src/platform/storage/deviceKeys"

const RP = "zk.money"
const ADDRESS = `0x${"ab".repeat(32)}`

/**
 * A device whose session passkey is a two-key account's root, beside a security-key backup named
 * `named`.
 */
function device(named: string | undefined): Pick<DeviceState, "credentialId" | "passkeyMap"> {
  const entry = { rpId: RP, createdAt: 1, l2Address: ADDRESS, passkeySet: ["01", "02"] }
  return {
    credentialId: "root",
    passkeyMap: JSON.stringify({
      version: 1,
      entries: {
        root: { ...entry, credentialId: "root", pubkey: "01", isMskRoot: true },
        AQ: {
          ...entry,
          credentialId: "AQ",
          pubkey: "02",
          isMskRoot: false,
          securityKey: true,
          backup: { account: "0x01", envelope: "0x02" },
          ...(named && {
            userHandle: bytesToBase64Url(encodeUserHandle(named, UNKNOWN_PROVENANCE)),
          }),
        },
      },
    }),
  }
}

describe("the account's passkeys on Home", () => {
  it.each([
    ["the claimed tag", "kept", undefined],
    ["a tag the account no longer claims", "refused", "refused"],
    ["no name", undefined, undefined],
  ])("name no stale backup unless it was made for another tag: %s", (_, named, staleFor) => {
    const passkeys = selectAccountPasskeys(device(named) as DeviceState, RP, "kept")
    expect(passkeys.backup?.securityKey).toBe(true)
    expect(passkeys.staleFor).toBe(staleFor)
  })

  it("list the sign-up passkey first when the backup signed in", () => {
    const signedIn = { ...device(undefined), credentialId: "AQ" } as DeviceState
    const { root, backup } = selectAccountPasskeys(signedIn, RP, "kept")
    expect(root?.securityKey).toBe(false)
    expect(backup?.securityKey).toBe(true)
  })
})
