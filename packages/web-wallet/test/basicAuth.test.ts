import { describe, expect, it } from "vitest"
import { checkBasicAuth, isPublicPath } from "../basicAuth"

const env = { BASIC_AUTH_USER: "user", BASIC_AUTH_PASS: "pass" }
const credential = `Basic ${Buffer.from("user:pass").toString("base64")}`

describe("checkBasicAuth", () => {
  it("is off without a configured user, otherwise admits the credential alone", () => {
    expect(checkBasicAuth(undefined, {})).toBe("off")
    expect(checkBasicAuth(credential, env)).toBe("ok")
    expect(checkBasicAuth(undefined, env)).toBe("challenge")
    expect(checkBasicAuth(`Basic ${Buffer.from("user:nope").toString("base64")}`, env)).toBe(
      "challenge",
    )
    expect(checkBasicAuth("Basic %%%", env)).toBe("challenge")
  })
})

// Mirrors the CDN's viewer-request exemptions (iac/modules/app-tier/modules/web-wallet).
describe("isPublicPath — what the local gate serves without a credential", () => {
  it("the bridge frame, whatever the method", () => {
    for (const method of ["GET", "HEAD", "POST", undefined]) {
      expect(isPublicPath(method, "/bridge.html")).toBe(true)
    }
  })

  it("GET and HEAD of a shared link's page and card image", () => {
    for (const path of ["/og.png", "/link", "/request"]) {
      expect(isPublicPath("GET", path)).toBe(true)
      expect(isPublicPath("HEAD", path)).toBe(true)
    }
  })

  it("not the same paths by another method", () => {
    for (const path of ["/og.png", "/link", "/request"]) {
      for (const method of ["POST", "OPTIONS", "PUT", "PATCH", "DELETE", undefined]) {
        expect(isPublicPath(method, path)).toBe(false)
      }
    }
  })

  it("not a near match, a nested path, /claim, the app root or an asset", () => {
    for (const path of [
      "/",
      "/index.html",
      "/claim",
      "/claim/",
      "/claim/alice",
      "/links",
      "/link/",
      "/link/x",
      "/requests",
      "/request/",
      "/request/x",
      "/og.png/",
      "/OG.png",
      "/assets/og.png",
      "/assets/app.js",
      "/svc/usage/events",
      "/settings",
    ]) {
      expect(isPublicPath("GET", path), path).toBe(false)
    }
  })
})
