import { describe, expect, it } from "vitest"

import { loadConfig } from "../src/config.js"

const base = { INVOICE_PROVER_AUTH_TOKEN: "token" } satisfies NodeJS.ProcessEnv

describe("loadConfig", () => {
  it("runs with nothing but a token, and with no circuit", () => {
    const config = loadConfig({ ...base })
    expect(config.port).toBe(8066)
    expect(config.circuitArtifactPath).toBeNull()
    expect(config.IS_TEST_MODE).toBe(false)
    expect(config.maxConcurrentProofs).toBeGreaterThan(0)
  })

  it("demands a token, because proving is somebody's CPU", () => {
    expect(() => loadConfig({})).toThrow(/INVOICE_PROVER_AUTH_TOKEN is required/)
  })

  it("resolves the artifact path so a relative one does not depend on the working directory", () => {
    const config = loadConfig({ ...base, INVOICE_PROVER_CIRCUIT_ARTIFACT: "target/zkEmail.json" })
    expect(config.circuitArtifactPath?.startsWith("/")).toBe(true)
    expect(config.circuitArtifactPath?.endsWith("target/zkEmail.json")).toBe(true)
  })

  it("refuses a non-numeric bound rather than falling back to a default", () => {
    expect(() => loadConfig({ ...base, INVOICE_PROVER_MAX_CONCURRENT_PROOFS: "lots" })).toThrow(
      /positive integer/,
    )
    expect(() => loadConfig({ ...base, INVOICE_PROVER_RATE_MAX: "0" })).toThrow(/positive integer/)
  })

  it("refuses test mode on a deployed tier", () => {
    expect(() => loadConfig({ IS_TEST_MODE: "true", OBSIDION_TIER: "alpha" })).toThrow(
      /refusing IS_TEST_MODE/,
    )
    expect(() => loadConfig({ IS_TEST_MODE: "true", NODE_ENV: "production" })).toThrow(
      /refusing IS_TEST_MODE/,
    )
    expect(
      loadConfig({ IS_TEST_MODE: "true", OBSIDION_TIER: "alpha", ALLOW_TEST_MODE: "true" })
        .IS_TEST_MODE,
    ).toBe(true)
  })

  it("lets test mode run locally with no token at all", () => {
    const config = loadConfig({ IS_TEST_MODE: "true" })
    expect(config.IS_TEST_MODE).toBe(true)
    expect(config.authToken).toBe("")
  })
})
