import { describe, expect, it } from "vitest"
import type { GenerationManifestEntry } from "@obsidion/core/types"
import { detectGenerations, generationStorePrefix } from "../../src/index.js"

const MANIFEST: readonly GenerationManifestEntry[] = [
  {
    version: 4,
    status: "frozen",
    nodeUrl: "http://localhost:8080",
    portalAddress: "0x1111111111111111111111111111111111111111",
    erc20Address: "0x2222222222222222222222222222222222222222",
    bundleAsset: "exit-v4",
  },
  { version: 5, status: "canonical" },
]

const opts = (overrides: {
  onChain: number
  hasState?: (g: GenerationManifestEntry) => Promise<boolean>
}) => ({
  nodeUrl: "http://node.test",
  generations: MANIFEST,
  getRollupVersion: async () => overrides.onChain,
  hasLocalState: overrides.hasState ?? (async () => false),
})

describe("detectGenerations", () => {
  it("pre-cutover: node reports v4 → v4 canonical, v5 dormant (not migratable)", async () => {
    const d = await detectGenerations(opts({ onChain: 4 }))
    expect(d.canonical?.version).toBe(4)
    expect(d.unsupported).toBe(false)
    // v5 is frozen-relative-to-detection but holds no local state → not migratable
    expect(d.migratable).toEqual([])
  })

  it("post-cutover: node reports v5 → v5 canonical; v4 migratable iff its store holds notes", async () => {
    const withNotes = await detectGenerations(
      opts({ onChain: 5, hasState: async (g) => g.version === 4 }),
    )
    expect(withNotes.canonical?.version).toBe(5)
    expect(withNotes.migratable.map((g) => g.version)).toEqual([4])

    const withoutNotes = await detectGenerations(opts({ onChain: 5 }))
    expect(withoutNotes.migratable).toEqual([])
  })

  it("canonicity is chain-derived, not the manifest's static status", async () => {
    // manifest says v4=frozen/v5=canonical, but the chain still reports 4:
    // detection must say v4 is canonical NOW (pre-cutover binary).
    const d = await detectGenerations(opts({ onChain: 4 }))
    expect(d.canonical?.status).toBe("frozen") // static hint disagrees — chain wins
    expect(d.canonical?.version).toBe(4)
  })

  it("unknown on-chain version → unsupported, not a crash", async () => {
    const d = await detectGenerations(opts({ onChain: 6 }))
    expect(d.canonical).toBeNull()
    expect(d.unsupported).toBe(true)
    // both embedded generations are frozen relative to an unknown canonical
    expect(d.migratable).toEqual([])
  })

  it("a failing store probe means unknown, never migratable", async () => {
    const d = await detectGenerations(
      opts({
        onChain: 5,
        hasState: async () => {
          throw new Error("store locked")
        },
      }),
    )
    expect(d.migratable).toEqual([])
  })
})

describe("generationStorePrefix", () => {
  it("keys stores by generation×network", () => {
    expect(generationStorePrefix(4, "testnet")).toBe("v4_testnet")
    expect(generationStorePrefix(5, "sandbox")).toBe("v5_sandbox")
  })
})
