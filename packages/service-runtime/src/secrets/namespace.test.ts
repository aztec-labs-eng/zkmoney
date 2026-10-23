import { describe, expect, it } from "vitest"
import { pathPrefix } from "./index.js"

describe("installation secret namespaces", () => {
  it("keeps legacy paths and scopes playground workloads", () => {
    expect(pathPrefix({ environment: "dev", service: "account-service" })).toBe(
      "/obsidion/dev/account-service/",
    )
    expect(
      pathPrefix({
        environment: "playground",
        service: "account-service",
        namespace: "/obsidion/playground/deployments/migration-a",
      }),
    ).toBe("/obsidion/playground/deployments/migration-a/account-service/")
  })
  it("rejects another tier, a parent namespace, and traversal", () => {
    for (const namespace of [
      "/obsidion/prod",
      "/obsidion/playground/deployments/a/../b",
      "/obsidion/playground/deployments",
      "/obsidion/playground/deployments/a/common",
    ]) {
      expect(() =>
        pathPrefix({ environment: "playground", service: "account-service", namespace }),
      ).toThrow()
    }
    expect(() =>
      pathPrefix({
        environment: "prod",
        service: "account-service",
        namespace: "/obsidion/playground/deployments/a",
      }),
    ).toThrow()
    expect(() => pathPrefix({ environment: "dev", service: "../common" })).toThrow()
  })
})
