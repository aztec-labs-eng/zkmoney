import { describe, expect, it } from "vitest"
import { githubEnvironment } from "../scripts/aws-profile"
import {
  assertBuiltFor,
  cacheControl,
  contentType,
  planPublish,
  previewKeyPrefix,
} from "../scripts/lib/frontend-publish"

describe("github environment names", () => {
  it("maps the prod slot to the environment GitHub calls production", () => {
    expect(githubEnvironment("dev")).toBe("launch-campaign-dev")
    expect(githubEnvironment("staging")).toBe("launch-campaign-staging")
    expect(githubEnvironment("prod")).toBe("launch-campaign-production")
  })
})

describe("frontend publish plan", () => {
  it("types what S3 would otherwise leave as octet-stream", () => {
    expect(contentType("index.html")).toBe("text/html; charset=utf-8")
    expect(contentType("assets/index-abc.js")).toBe("text/javascript; charset=utf-8")
    expect(contentType("assets/acvm_js_bg-xyz.wasm")).toBe("application/wasm")
    expect(contentType("og.png")).toBe("image/png")
    expect(contentType("assets/Inter.woff2")).toBe("font/woff2")
    expect(contentType("mystery.bin")).toBe("application/octet-stream")
  })

  it("caches hashed assets forever and the unhashed root never", () => {
    expect(cacheControl("assets/index-abc.js")).toBe("public, max-age=31536000, immutable")
    expect(cacheControl("assets/acvm_js_bg-xyz.wasm")).toBe("public, max-age=31536000, immutable")
    expect(cacheControl("index.html")).toBe("no-cache, no-store, must-revalidate")
    expect(cacheControl("push-sw.js")).toBe("no-cache, must-revalidate")
    expect(cacheControl("og.png")).toBe("no-cache, must-revalidate")
  })

  it("maps only staging PR handles into the preview prefix", () => {
    expect(previewKeyPrefix(undefined, "staging")).toBe("")
    expect(previewKeyPrefix("pr-1482", "staging")).toBe("previews/pr-1482/")
    expect(() => previewKeyPrefix("pr-1482", "prod")).toThrow(/staging-only/)
    expect(() => previewKeyPrefix("../../root", "staging")).toThrow(/pr-<number>/)
  })

  it("uploads assets, then the root, then index.html alone, and invalidates only the root", () => {
    const plan = planPublish(["index.html", "push-sw.js", "assets/b.js", "og.png", "assets/a.wasm"])
    expect(plan.phases).toEqual([
      ["assets/a.wasm", "assets/b.js"],
      ["og.png", "push-sw.js"],
      ["index.html"],
    ])
    expect(plan.invalidations).toEqual(["/", "/index.html", "/og.png", "/push-sw.js"])
  })

  it("refuses a bundle without index.html", () => {
    expect(() => planPublish(["assets/a.js"])).toThrow(/index\.html/)
  })

  it("refuses an index.html built for another origin", () => {
    const local = '<meta property="og:url" content="http://localhost:3000/" />'
    const staging = '<meta property="og:url" content="https://launch.staging.zk.money/" />'
    expect(() => assertBuiltFor(local, "https://launch.staging.zk.money", "staging")).toThrow(
      /build:frontend staging/,
    )
    expect(() =>
      assertBuiltFor(staging, "https://launch.staging.zk.money/", "staging"),
    ).not.toThrow()
    expect(() => assertBuiltFor(local, undefined, "staging")).not.toThrow()
  })
})
