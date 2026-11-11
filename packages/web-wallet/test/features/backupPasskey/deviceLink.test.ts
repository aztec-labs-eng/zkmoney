import { describe, expect, it } from "vitest"
import { base64UrlToBytes } from "@obsidion/passkey-web"
import {
  captureDeviceLink,
  decodePairing,
  dropDeviceLink,
  encodePairing,
  keyboardHandBack,
  keyboardLinkUrl,
  pairUrl,
  pendingDeviceLinkReply,
  stashDeviceLink,
  pairingBackupDriver,
  pendingDeviceLink,
  type DevicePairing,
} from "../../../src/features/backupPasskey/deviceLink"

const pairing: DevicePairing = {
  pubkey: "ab".repeat(64),
  prf: "cd".repeat(32),
  credentialId: "a2V5Ym9hcmQta2V5LWlk",
}

function memoryStash() {
  const values = new Map<string, string>()
  return {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => void values.set(key, value),
    remove: (key: string) => void values.delete(key),
  }
}

describe("device link", () => {
  it("round-trips a pairing through the fragment", () => {
    expect(decodePairing(encodePairing(pairing))).toEqual(pairing)
  })

  it("refuses a malformed pairing", () => {
    expect(decodePairing("")).toBeNull()
    expect(decodePairing("#not-base64-json")).toBeNull()
    expect(decodePairing(encodePairing({ ...pairing, prf: "cd" }))).toBeNull()
    expect(decodePairing(encodePairing({ ...pairing, pubkey: "zz".repeat(64) }))).toBeNull()
  })

  it("stashes only /link-device and keeps the pairing until dropped", () => {
    const stash = memoryStash()
    expect(captureDeviceLink({ pathname: "/settings", hash: encodePairing(pairing) }, stash)).toBe(
      false,
    )
    expect(pendingDeviceLink(stash)).toBeNull()
    expect(
      captureDeviceLink({ pathname: "/link-device", hash: encodePairing(pairing) }, stash),
    ).toBe(true)
    expect(pendingDeviceLink(stash)).toEqual(pairing)
    expect(pendingDeviceLink(stash)).toEqual(pairing)
    dropDeviceLink(stash)
    expect(pendingDeviceLink(stash)).toBeNull()
  })

  it("hands the keyboard's key to the add in place of a new passkey", async () => {
    const creation = await pairingBackupDriver(pairing)({} as never, {} as never)
    expect(Buffer.from(creation.created.pubkey).toString("hex")).toBe(pairing.pubkey)
    expect(Buffer.from(creation.prfOutput).toString("hex")).toBe(pairing.prf)
    expect(creation.created.credentialId).toBe(pairing.credentialId)
    expect(creation.slot).toBe("first")
  })

  it("sends the keys back on the keyboard's scheme once its key carries an envelope", () => {
    const root = { pubkeyHex: "ef".repeat(64), label: "Sign-up" }
    const added = { pubkeyHex: pairing.pubkey, label: "Backup" }
    expect(keyboardHandBack([root, added], "0x1", pairing, "0x2", "alice")).toBeNull()
    const keys = keyboardHandBack([root, { ...added, envelopeHex: "01" }], "0x1", pairing, "0x2", "alice")
    const url = keyboardLinkUrl(keys!)
    expect(url.startsWith("zkmkeyboard://link#")).toBe(true)
    const body = new TextDecoder().decode(base64UrlToBytes(url.split("#")[1]!))
    expect(JSON.parse(body)).toEqual({
      owner: "0x1",
      root: root.pubkeyHex,
      envelope: "01",
      credentialId: pairing.credentialId,
      address: "0x2",
      tag: "alice",
    })
  })

  it("keeps an XMTP pairing's reply with it until dropped", () => {
    const stash = memoryStash()
    const reply = { conversationId: "conv-1", code: "0f".repeat(16) }
    stashDeviceLink(pairing, reply, stash)
    expect(pendingDeviceLink(stash)).toEqual(pairing)
    expect(pendingDeviceLinkReply(stash)).toEqual(reply)
    dropDeviceLink(stash)
    expect(pendingDeviceLinkReply(stash)).toBeNull()
    captureDeviceLink({ pathname: "/link-device", hash: encodePairing(pairing) }, stash)
    expect(pendingDeviceLinkReply(stash)).toBeNull()
  })

  it("puts where to send the offer in the QR", () => {
    const url = pairUrl("0xabc", "0f".repeat(16), "dev")
    expect(url.startsWith("zkmkeyboard://pair#")).toBe(true)
    const body = new TextDecoder().decode(base64UrlToBytes(url.split("#")[1]!))
    expect(JSON.parse(body)).toEqual({ to: "0xabc", code: "0f".repeat(16), env: "dev" })
  })
})
