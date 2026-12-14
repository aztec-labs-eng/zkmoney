import { describe, expect, it } from "vitest"
import { docsHostRootPath, rootRedirectPath } from "../src/docsHostRoot"

describe("docsHostRootPath", () => {
  it("names the docs index at the root of every environment's docs host", () => {
    expect(docsHostRootPath("docs.zk.money", "/")).toBe("/docs")
    expect(docsHostRootPath("docs.staging.zk.money", "/")).toBe("/docs")
  })

  it("leaves the root of every other host to the redirect page", () => {
    for (const host of [
      "download.zk.money",
      "download.staging.zk.money",
      "localhost",
      "d111111abcdef8.cloudfront.net",
    ]) {
      expect(docsHostRootPath(host, "/")).toBeNull()
    }
  })

  it("leaves every other path alone", () => {
    expect(docsHostRootPath("docs.zk.money", "/docs/trust")).toBeNull()
    expect(docsHostRootPath("docs.zk.money", "/terms")).toBeNull()
  })
})

describe("rootRedirectPath", () => {
  it("leads to the download page on a download host and to the docs index elsewhere", () => {
    for (const [host, path] of [
      ["download.zk.money", "/docs/download"],
      ["download.staging.zk.money", "/docs/download"],
      ["localhost", "/docs"],
      ["d111111abcdef8.cloudfront.net", "/docs"],
      ["", "/docs"],
    ]) {
      expect(rootRedirectPath(host)).toBe(path)
    }
  })
})
