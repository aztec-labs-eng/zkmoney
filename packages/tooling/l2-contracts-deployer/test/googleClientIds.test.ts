/**
 * The parsed list becomes the OidcKeyRegistry's aud allowlist, so both failure directions cost
 * real money: dropping an id locks out every claim from that surface, and admitting a blank one
 * allowlists the hash of the empty string — an aud any forged token could carry.
 */
import { describe, expect, it } from "vitest"
import { parseGoogleClientIds } from "../src/googleClientIds.js"

const IOS = "1034085538051-hlu3dd6l0gguos52pjjkns2h0rjothqi.apps.googleusercontent.com"
const WEB = "1034085538051-webclientidgoeshere.apps.googleusercontent.com"

describe("parseGoogleClientIds", () => {
  it("keeps a lone id, so a single-client deploy is unchanged", () => {
    expect(parseGoogleClientIds(IOS)).toEqual([IOS])
  })

  it("splits mobile and web clients into separate auds", () => {
    expect(parseGoogleClientIds(`${IOS},${WEB}`)).toEqual([IOS, WEB])
  })

  it("trims whitespace around ids", () => {
    expect(parseGoogleClientIds(` ${IOS} , ${WEB} `)).toEqual([IOS, WEB])
  })

  it("drops blanks so a trailing comma cannot allowlist the empty aud", () => {
    expect(parseGoogleClientIds(`${IOS},`)).toEqual([IOS])
    expect(parseGoogleClientIds(",,")).toEqual([])
  })

  it("dedupes, keeping the batch one call per distinct aud", () => {
    expect(parseGoogleClientIds(`${IOS},${IOS}`)).toEqual([IOS])
  })

  it("returns empty for unset or empty, which the deploy treats as unconfigured", () => {
    expect(parseGoogleClientIds(undefined)).toEqual([])
    expect(parseGoogleClientIds("")).toEqual([])
  })
})
