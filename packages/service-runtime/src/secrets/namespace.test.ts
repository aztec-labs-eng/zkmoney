import { describe, expect, it } from "vitest"
import { pathPrefix } from "./index.js"

describe("installation secret namespaces", () => {
  it("keeps legacy paths and scopes named dev workloads", () => {
    expect(pathPrefix({ environment: "dev", service: "account-service" })).toBe(
      "/obsidion/dev/account-service/",
    )
    expect(
      pathPrefix({
        environment: "dev",
        service: "account-service",
        namespace: "/obsidion/dev/deployments/migration-a",
      }),
    ).toBe("/obsidion/dev/deployments/migration-a/account-service/")
  })
  it("rejects another tier, a parent namespace, and traversal", () => {
    for (const namespace of [
      "/obsidion/prod",
      "/obsidion/dev/deployments/a/../b",
      "/obsidion/dev/deployments",
      "/obsidion/dev/deployments/a/common",
    ]) {
      expect(() =>
        pathPrefix({ environment: "dev", service: "account-service", namespace }),
      ).toThrow()
    }
    expect(() =>
      pathPrefix({
        environment: "prod",
        service: "account-service",
        namespace: "/obsidion/dev/deployments/a",
      }),
    ).toThrow()
    expect(() => pathPrefix({ environment: "dev", service: "../common" })).toThrow()
  })
})
