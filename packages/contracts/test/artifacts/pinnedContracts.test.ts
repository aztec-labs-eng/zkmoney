import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { basename } from "node:path"
import { describe, expect, it } from "vitest"

import { compilablePackages } from "../../scripts/noir-source.mjs"
import { check, readPins, validatePinMode, verify } from "../../scripts/pinned-contracts.mjs"

// The pinned artifacts are what CI, deploys and bootstrap ship. This checks them from the committed
// bytes alone: each package's source still matches its pin, and each contract artifact still
// derives the class id pins.json records.
describe("pinned contracts", () => {
  const retained = () => structuredClone(readPins().oxide_token_contract)

  it("keeps the legacy Noir snapshot at its recorded source bytes", () => {
    const snapshot = new URL("../../contracts/libs/oxide-legacy/", import.meta.url)
    const provenance = JSON.parse(readFileSync(new URL("provenance.json", snapshot), "utf8"))
    expect(provenance.commit).toBe("63b9267e8a2db69407cbbb310cceeafa4daf8495")
    expect(provenance.repository).toBe("https://github.com/aztec-labs-eng/oxide")
    const pins = readPins()
    expect(Object.keys(pins).filter((name) => pins[name].retainedFrom)).toEqual([
      "oxide_token_contract",
    ])
    expect(pins.oxide_token_contract.retainedFrom.commit).toBe(provenance.commit)
    for (const [file, hash] of Object.entries(provenance.files)) {
      const bytes = readFileSync(new URL(file, snapshot))
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash)
    }
  })

  it("refuses to replace the retained token through pin:contracts", () => {
    const script = new URL("../../scripts/pinned-contracts.mjs", import.meta.url)
    const result = spawnSync(process.execPath, [script.pathname, "pin", "oxide_token_contract"], {
      encoding: "utf8",
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("oxide_token_contract: retained artifacts cannot be re-pinned")
  })

  it("retains the deployed token without accepting invalid provenance or conflicting modes", () => {
    const pin = retained()
    expect(pin.artifacts["oxide_token_contract-OxideToken.json"].classId).toBe(
      "0x0965d791252cb7ccd03c94f8641beac364fdc81cd2326371463b65e4fd9717fe",
    )
    expect(() => check({ oxide_token_contract: pin })).not.toThrow()
    for (const change of [
      { retainedFrom: null },
      { retainedFrom: { ...pin.retainedFrom, commit: "short" } },
      { retainedFrom: { ...pin.retainedFrom, repo: "../oxide" } },
      { retainedFrom: { ...pin.retainedFrom, package: "../oxide_token_contract" } },
      { upstream: "oxide_token_contract" },
      { source: "source-digest" },
    ]) {
      expect(() => validatePinMode("oxide_token_contract", { ...pin, ...change })).toThrow()
    }
  })

  it("checks the retained token's bytes and derived class", async () => {
    const pin = retained()
    const file = "oxide_token_contract-OxideToken.json"
    pin.artifacts[file].sha256 = "0".repeat(64)
    expect(() => check({ oxide_token_contract: pin })).toThrow("bytes differ")
    pin.artifacts[file] = { ...retained().artifacts[file], classId: `0x${"0".repeat(64)}` }
    await expect(verify({ oxide_token_contract: pin })).rejects.toThrow("pins.json says")
  })

  it("pins every Noir package the wallet builds", () => {
    expect(Object.keys(readPins()).sort()).toEqual(
      compilablePackages()
        .map((p: string) => basename(p))
        .sort(),
    )
  })

  it("matches its sources, bytes and class ids", async () => {
    await expect(verify()).resolves.toBeUndefined()
  }, 120_000)
})
