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
        namespace: "/obsidion/plyg/deployments/migr-a",
      }),
    ).toBe("/obsidion/plyg/deployments/migr-a/account-service/")
  })
  it("accepts the maximum installation name and rejects names beyond the limit", () => {
    const opts = { environment: "playground" as const, service: "account-service" }
    expect(pathPrefix({ ...opts, namespace: "/obsidion/plyg/deployments/abcdefgh" })).toBe(
      "/obsidion/plyg/deployments/abcdefgh/account-service/",
    )
    for (const name of ["abcdefghi", "abcdefghijklmnopqrst", "a-"]) {
      expect(() =>
        pathPrefix({ ...opts, namespace: `/obsidion/plyg/deployments/${name}` }),
      ).toThrow()
    }
  })

  it("rejects another tier, a parent namespace, and traversal", () => {
    for (const namespace of [
      "/obsidion/prod",
      "/obsidion/plyg/deployments/a/../b",
      "/obsidion/plyg/deployments",
      "/obsidion/plyg/deployments/a/common",
    ]) {
      expect(() =>
        pathPrefix({ environment: "playground", service: "account-service", namespace }),
      ).toThrow()
    }
    expect(() =>
      pathPrefix({
        environment: "prod",
        service: "account-service",
        namespace: "/obsidion/plyg/deployments/a",
      }),
    ).toThrow()
    expect(() => pathPrefix({ environment: "dev", service: "../common" })).toThrow()
  })
})
