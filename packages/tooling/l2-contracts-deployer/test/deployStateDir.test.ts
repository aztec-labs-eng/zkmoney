/**
 * The state-dir migration guards bridge-claim resume records: each resume file is the only witness
 * of a claim between "bridged on L1" and "claimed on L2", so a legacy file must carry over exactly
 * once and an ambiguous double-home must refuse rather than guess.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { resolveDeployStateDir } from "../src/deployStateDir.js"

describe("resolveDeployStateDir", () => {
  let root: string
  let stateRoot: string
  let legacyRoot: string
  let olderRoot: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "deploy-state-"))
    stateRoot = join(root, ".deploy-state")
    legacyRoot = join(root, "backend/.deploy-state")
    olderRoot = join(root, "backend/address-registry/.deploy-state")
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it("returns the per-network dir when no state exists anywhere", () => {
    const dir = resolveDeployStateDir("testnet", stateRoot, [legacyRoot, olderRoot])
    expect(dir).toBe(join(stateRoot, "testnet"))
    expect(existsSync(join(dir, "state.json"))).toBe(false)
  })

  it("leaves state already in the new home untouched", () => {
    mkdirSync(join(stateRoot, "testnet"), { recursive: true })
    writeFileSync(join(stateRoot, "testnet/state.json"), '{"claim":"live"}')
    const dir = resolveDeployStateDir("testnet", stateRoot, [legacyRoot, olderRoot])
    expect(readFileSync(join(dir, "state.json"), "utf8")).toBe('{"claim":"live"}')
  })

  it("renames legacy state into the new home", () => {
    mkdirSync(join(legacyRoot, "testnet"), { recursive: true })
    writeFileSync(join(legacyRoot, "testnet/state.json"), '{"claim":"legacy"}')
    const dir = resolveDeployStateDir("testnet", stateRoot, [legacyRoot, olderRoot])
    expect(readFileSync(join(dir, "state.json"), "utf8")).toBe('{"claim":"legacy"}')
    expect(existsSync(join(legacyRoot, "testnet/state.json"))).toBe(false)
  })

  it("refuses when state exists in both homes", () => {
    mkdirSync(join(legacyRoot, "testnet"), { recursive: true })
    writeFileSync(join(legacyRoot, "testnet/state.json"), '{"claim":"legacy"}')
    mkdirSync(join(stateRoot, "testnet"), { recursive: true })
    writeFileSync(join(stateRoot, "testnet/state.json"), '{"claim":"new"}')
    expect(() => resolveDeployStateDir("testnet", stateRoot, [legacyRoot, olderRoot])).toThrow(
      /exists at .* and /,
    )
    expect(readFileSync(join(legacyRoot, "testnet/state.json"), "utf8")).toBe('{"claim":"legacy"}')
    expect(readFileSync(join(stateRoot, "testnet/state.json"), "utf8")).toBe('{"claim":"new"}')
  })

  it("carries the PasswordFPC bootstrap record with the graph state", () => {
    mkdirSync(join(legacyRoot, "testnet"), { recursive: true })
    writeFileSync(join(legacyRoot, "testnet/passwordFpcBootstrap.json"), '{"claim":"bootstrap"}')
    const dir = resolveDeployStateDir("testnet", stateRoot, [legacyRoot, olderRoot])
    expect(readFileSync(join(dir, "passwordFpcBootstrap.json"), "utf8")).toBe(
      '{"claim":"bootstrap"}',
    )
  })

  it("renames state from the older home", () => {
    mkdirSync(join(olderRoot, "testnet"), { recursive: true })
    writeFileSync(join(olderRoot, "testnet/state.json"), '{"claim":"older"}')
    const dir = resolveDeployStateDir("testnet", stateRoot, [legacyRoot, olderRoot])
    expect(readFileSync(join(dir, "state.json"), "utf8")).toBe('{"claim":"older"}')
  })

  it("refuses when two legacy homes hold the same file", () => {
    for (const home of [legacyRoot, olderRoot]) {
      mkdirSync(join(home, "testnet"), { recursive: true })
      writeFileSync(join(home, "testnet/state.json"), '{"claim":"legacy"}')
    }
    expect(() => resolveDeployStateDir("testnet", stateRoot, [legacyRoot, olderRoot])).toThrow(
      /exists at .* and /,
    )
  })

  it("migrates networks independently", () => {
    mkdirSync(join(legacyRoot, "mainnet"), { recursive: true })
    writeFileSync(join(legacyRoot, "mainnet/state.json"), '{"claim":"mainnet"}')
    resolveDeployStateDir("testnet", stateRoot, [legacyRoot, olderRoot])
    expect(existsSync(join(stateRoot, "testnet/state.json"))).toBe(false)
    expect(existsSync(join(legacyRoot, "mainnet/state.json"))).toBe(true)
  })
})
