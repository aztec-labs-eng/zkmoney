import { describe, expect, it } from "vitest"
import {
  ohttpKeyConfigBytes,
  parseConfigProfile,
  parseOhttpPin,
  selectOhttpRelay,
} from "../src/schema.js"
import { stagingDoc } from "./fixture.js"

const KEYS =
  "AEoBABAEaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZP40Li/hp/m47n60p8D54WK84zV2sxXs7LtkBoN79R9QAEAAEAAQ=="

const pin = () => ({
  gatewayOrigin: "https://gateway.example",
  keyConfigs: KEYS,
  relays: [
    { name: "vendor", url: "https://relay.vendor.example/gateway.example", independent: true },
    { name: "standin", url: "https://relay.zk.example/", independent: false },
  ],
})

describe("the OHTTP pin", () => {
  it("parses, and its key list decodes to the raw application/ohttp-keys bytes", () => {
    const parsed = parseOhttpPin(pin())

    const bytes = ohttpKeyConfigBytes(parsed)
    expect(bytes.length).toBe(76)
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0x00, 0x4a, 0x01])
  })

  it.each<[string, (p: ReturnType<typeof pin>) => void, RegExp]>([
    ["an http relay", (p) => (p.relays[0]!.url = "http://relay.example/"), /relays/],
    ["a relative relay", (p) => (p.relays[0]!.url = "/relay"), /relays/],
    ["a gateway with a path", (p) => (p.gatewayOrigin = "https://gateway.example/g"), /origin/],
    ["an http gateway", (p) => (p.gatewayOrigin = "http://gateway.example"), /gatewayOrigin/],
    ["a relay at the gateway", (p) => (p.relays[1]!.url = "https://gateway.example/r"), /gateway/],
    ["two relays of one name", (p) => (p.relays[1]!.name = "vendor"), /twice/],
    [
      "two relays at one origin",
      (p) => (p.relays[1]!.url = "https://relay.vendor.example/other"),
      /shares its origin/,
    ],
    ["no independent relay", (p) => (p.relays[0]!.independent = false), /exactly one/],
    ["two independent relays", (p) => (p.relays[1]!.independent = true), /exactly one/],
    ["no relay", (p) => (p.relays = []), /relays/],
    ["keys that are not base64", (p) => (p.keyConfigs = "00:4a"), /base64/],
    ["empty keys", (p) => (p.keyConfigs = ""), /keyConfigs/],
  ])("refuses %s", (_, edit, message) => {
    const p = pin()
    edit(p)
    expect(() => parseOhttpPin(p)).toThrow(message)
  })

  it("refuses a live pick in the committed pin", () => {
    expect(() => parseOhttpPin({ ...pin(), relay: "vendor" })).toThrow(/relay/)
  })

  it.each<[string, string | undefined, string, boolean]>([
    ["no pick", undefined, "vendor", false],
    ["a pick of the primary", "vendor", "vendor", false],
    ["a pick of the stand-in", "standin", "standin", false],
    ["a pick the pin lacks", "other", "vendor", true],
  ])("routes %s to its relay", (_, pick, name, refused) => {
    const selected = selectOhttpRelay(parseOhttpPin(pin()), pick)
    expect([selected.relay.name, selected.refused]).toEqual([name, refused])
  })
})

describe("a document's ohttp block", () => {
  it("is the pin plus a relay pick by name", () => {
    const doc = stagingDoc()
    doc.ohttp = { ...pin(), relay: "standin" }
    expect(parseConfigProfile(doc).ohttp?.relay).toBe("standin")

    doc.ohttp.relay = "Not A Name"
    expect(() => parseConfigProfile(doc)).toThrow(/relay name/)
  })
})
