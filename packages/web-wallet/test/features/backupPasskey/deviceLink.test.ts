import { describe, expect, it } from "vitest"
import { base64UrlToBytes } from "@obsidion/passkey-web"
import {
  captureDeviceLink,
  decodePairing,
  dropDeviceLink,
  encodePairing,
  keyboardLinkUrl,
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

  it("sends the keys back on the keyboard's scheme", () => {
    const keys = {
      owner: "0x1",
      root: "ef".repeat(64),
      envelope: "01",
      credentialId: pairing.credentialId,
      address: "0x2",
      tag: "alice",
    }
    const url = keyboardLinkUrl(keys)
    expect(url.startsWith("zkmkeyboard://link#")).toBe(true)
    const body = new TextDecoder().decode(base64UrlToBytes(url.split("#")[1]!))
    expect(JSON.parse(body)).toEqual(keys)
  })
})
