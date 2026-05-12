/**
 * Unit tests for the cancel-pipeline AbortError helpers (U2).
 *
 * - `makeAbortError` returns an unmarked AbortError (existing helper).
 * - `makePaylinkPreDispatchAbortError` returns a MARKED AbortError whose
 *   `.name === "AbortError"` (so outer-catches still match) and which is
 *   distinguishable from the unmarked variant via `isPaylinkPreDispatchAbortError`.
 */
import { describe, it, expect } from "vitest"
import {
  makeAbortError,
  makePaylinkPreDispatchAbortError,
  isPaylinkPreDispatchAbortError,
} from "../../src/obsidion/cancel/abort.js"

describe("cancel/abort helpers (U2)", () => {
  it("makeAbortError returns an Error with .name === 'AbortError'", () => {
    const e = makeAbortError()
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe("AbortError")
  })

  it("makePaylinkPreDispatchAbortError returns an Error with .name === 'AbortError'", () => {
    const e = makePaylinkPreDispatchAbortError()
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe("AbortError")
  })

  it("isPaylinkPreDispatchAbortError returns true for the MARKED variant", () => {
    const e = makePaylinkPreDispatchAbortError()
    expect(isPaylinkPreDispatchAbortError(e)).toBe(true)
  })

  it("isPaylinkPreDispatchAbortError returns false for plain makeAbortError()", () => {
    const e = makeAbortError()
    expect(isPaylinkPreDispatchAbortError(e)).toBe(false)
  })

  it("isPaylinkPreDispatchAbortError returns false for non-Error inputs", () => {
    expect(isPaylinkPreDispatchAbortError(undefined)).toBe(false)
    expect(isPaylinkPreDispatchAbortError(null)).toBe(false)
    expect(isPaylinkPreDispatchAbortError("AbortError")).toBe(false)
    expect(isPaylinkPreDispatchAbortError({ name: "AbortError" })).toBe(false)
  })

  it("MARKED variant's __paylinkPreDispatch property is non-enumerable", () => {
    const e = makePaylinkPreDispatchAbortError()
    const keys = Object.keys(e)
    expect(keys).not.toContain("__paylinkPreDispatch")
    // But the marker is still readable.
    expect((e as { __paylinkPreDispatch?: boolean }).__paylinkPreDispatch).toBe(true)
  })
})
