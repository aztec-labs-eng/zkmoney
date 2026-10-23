import { afterEach, expect, it, vi } from "vitest"
import { deploymentSlotSeed } from "../src/installationScope.js"

afterEach(() => vi.unstubAllEnvs())

it("keeps legacy salts and separates installation salts independently of generation", () => {
  vi.stubEnv("TARGET_INSTALLATION", "")
  expect(deploymentSlotSeed("0.1.0")).toBe("obsidion-deploy-slot:0.1.0")
  vi.stubEnv("TARGET_INSTALLATION", "migration-a")
  vi.stubEnv("TARGET_PROFILE_PREFIX", "playground-migration-a")
  const a5 = deploymentSlotSeed("0.1.0")
  vi.stubEnv("MANIFEST_AZTEC_VERSION", "v6")
  expect(deploymentSlotSeed("0.1.0")).toBe(a5)
  vi.stubEnv("TARGET_INSTALLATION", "migration-b")
  expect(() => deploymentSlotSeed("0.1.0")).toThrow(/namespace/)
  vi.stubEnv("TARGET_PROFILE_PREFIX", "playground-migration-b")
  expect(deploymentSlotSeed("0.1.0")).not.toBe(a5)
})
