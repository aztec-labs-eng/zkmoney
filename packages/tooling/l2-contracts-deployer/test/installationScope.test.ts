import { afterEach, expect, it, vi } from "vitest"
import { deploymentSlotSeed } from "../src/installationScope.js"

afterEach(() => vi.unstubAllEnvs())

it("keeps legacy salts and separates installation salts independently of generation", () => {
  vi.stubEnv("TARGET_INSTALLATION", "")
  expect(deploymentSlotSeed("0.1.0")).toBe("obsidion-deploy-slot:0.1.0")
  vi.stubEnv("TARGET_INSTALLATION", "migr-a")
  vi.stubEnv("TARGET_PROFILE_PREFIX", "plyg-migr-a")
  const a5 = deploymentSlotSeed("0.1.0")
  vi.stubEnv("MANIFEST_AZTEC_VERSION", "v6")
  expect(deploymentSlotSeed("0.1.0")).toBe(a5)
  vi.stubEnv("TARGET_INSTALLATION", "migr-b")
  expect(() => deploymentSlotSeed("0.1.0")).toThrow(/namespace/)
  vi.stubEnv("TARGET_PROFILE_PREFIX", "plyg-migr-b")
  expect(deploymentSlotSeed("0.1.0")).not.toBe(a5)
})

it("limits contract deployment names to eight characters", () => {
  vi.stubEnv("TARGET_INSTALLATION", "abcdefgh")
  vi.stubEnv("TARGET_PROFILE_PREFIX", "plyg-abcdefgh")
  expect(deploymentSlotSeed("0.1.0")).toBe("obsidion-deploy-slot:plyg-abcdefgh:0.1.0")
  for (const name of ["abcdefghi", "abcdefghijklmnopqrst", "a-"]) {
    vi.stubEnv("TARGET_INSTALLATION", name)
    vi.stubEnv("TARGET_PROFILE_PREFIX", `plyg-${name}`)
    expect(() => deploymentSlotSeed("0.1.0")).toThrow()
  }
})
