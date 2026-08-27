import { describe, expect, it } from "vitest"

import { requireManifestFactory } from "../src/accountFactory.js"

const FACTORY = "0xda4575ccdd5d8fac91fcca9c0e4d00a390bba1f4"

describe("requireManifestFactory", () => {
  it("returns a well-formed non-zero manifest factory", () => {
    expect(requireManifestFactory(FACTORY)).toBe(FACTORY)
  })

  it("rejects an absent factory naming the ownership gate", () => {
    expect(() => requireManifestFactory(undefined)).toThrow(/oxide owns the factory/)
  })

  it("rejects the zero placeholder mainnet ships today", () => {
    expect(() => requireManifestFactory("0x" + "0".repeat(40))).toThrow(/stays blocked/)
  })

  it("rejects a malformed address", () => {
    expect(() => requireManifestFactory("0x1234")).toThrow(/accountFactory/)
  })
})
