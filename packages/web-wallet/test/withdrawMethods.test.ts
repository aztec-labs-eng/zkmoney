/**
 * The four withdrawal shortcuts are a fixed catalog the chooser, the routes and the analytics share:
 * every method routes under /withdraw, opens on ETH, and names its privacy cost.
 */
import { describe, expect, it } from "vitest"
import {
  ETHERFI_URL,
  PRIVACY_LABEL,
  WITHDRAW_METHODS,
  withdrawMethod,
} from "../src/features/withdraw/withdrawMethods"

describe("withdraw methods", () => {
  it("offers the four shortcuts in the spec's order", () => {
    // Connecting a wallet is not a method: it names a recipient, so it lives inside the forms.
    expect(WITHDRAW_METHODS.map((m) => m.id)).toEqual(["fresh", "address", "etherfi"])
  })

  it("routes each under /withdraw by its id", () => {
    for (const method of WITHDRAW_METHODS) expect(method.path).toBe(`/withdraw/${method.id}`)
    expect(withdrawMethod("etherfi")?.path).toBe("/withdraw/etherfi")
    expect(withdrawMethod("nope")).toBeUndefined()
    expect(withdrawMethod(undefined)).toBeUndefined()
  })

  it("recommends only the fresh address, the one with higher privacy", () => {
    expect(WITHDRAW_METHODS.filter((m) => m.recommended).map((m) => m.id)).toEqual(["fresh"])
    expect(withdrawMethod("fresh")?.privacy).toBe("higher")
    expect(withdrawMethod("etherfi")?.privacy).toBe("lower")
  })

  it("opens every form on ETH and tells the user network fees apply", () => {
    for (const method of WITHDRAW_METHODS) {
      expect(method.defaultAsset).toBe("ETH")
      expect(method.body).toContain("Network fees apply")
    }
  })

  it("labels every privacy level and links EtherFi over https", () => {
    for (const method of WITHDRAW_METHODS) expect(PRIVACY_LABEL[method.privacy]).toBeTruthy()
    expect(ETHERFI_URL.startsWith("https://")).toBe(true)
  })
})
