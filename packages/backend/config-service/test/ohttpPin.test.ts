import { readFileSync } from "fs"
import { join } from "path"
import { describe, expect, it } from "vitest"
import { embedOhttpPinFile, ohttpBlock } from "../src/ohttpPin.ts"
import { PIN, STAGING_PROFILE_ID, ohttpDirs, stagingDoc, writeProfilesDir } from "./helpers.ts"

describe("ohttpBlock", () => {
  it.each<[string, unknown, string | undefined, unknown]>([
    ["the pin alone", PIN, undefined, PIN],
    ["the pin and a committed stand-in pick", PIN, "standin\n", { ...PIN, relay: "standin" }],
    ["nothing for a profile with no pin", undefined, undefined, undefined],
  ])("is %s", (_, pin, pick, block) => {
    expect(ohttpBlock(STAGING_PROFILE_ID, ohttpDirs(pin, pick))).toEqual(block)
  })

  it.each<[string, unknown, string | undefined, RegExp]>([
    ["a pick of the primary", PIN, "vendor", /not a stand-in/],
    ["a pick the pin lacks", PIN, "elsewhere", /not a stand-in/],
    ["a pick with no pin", undefined, "standin", /is not$/],
    ["an invalid pin", { ...PIN, relays: [] }, undefined, /staging-v5\.json: /],
  ])("refuses %s", (_, pin, pick, message) => {
    expect(() => ohttpBlock(STAGING_PROFILE_ID, ohttpDirs(pin, pick))).toThrow(message)
  })
})

describe("embedOhttpPinFile", () => {
  it("replaces only the file's ohttp key with the committed block", () => {
    const doc = { ...stagingDoc(), ohttp: { ...PIN, gatewayOrigin: "https://old.example" } }
    const path = join(writeProfilesDir([doc]), `${STAGING_PROFILE_ID}.json`)

    embedOhttpPinFile(path, ohttpDirs(PIN, "standin"))

    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      ...doc,
      ohttp: { ...PIN, relay: "standin" },
    })
  })
})
