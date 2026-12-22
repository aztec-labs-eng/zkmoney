// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { createDialogLayers } from "../../src/app/dialogLayers"

const withExtension = () =>
  vi.stubGlobal("navigator", { credentials: { get: async () => null, create: async () => null } })

describe("createDialogLayers", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("is non-modal while a request goes to the kept wrapper", () => {
    const { nonModal, passkeyRequest } = createDialogLayers()
    passkeyRequest({ kept: true })
    expect(nonModal.get()).toBe(true)
    passkeyRequest(undefined)
    expect(nonModal.get()).toBe(false)
  })

  it("is non-modal while an extension answers the request, and modal for the browser's prompt", () => {
    const { nonModal, passkeyRequest } = createDialogLayers()
    passkeyRequest({ kept: false })
    expect(nonModal.get()).toBe(false)
    passkeyRequest(undefined)

    withExtension()
    passkeyRequest({ kept: false })
    expect(nonModal.get()).toBe(true)
  })

  it("tells its readers only when the mode changes", () => {
    const { nonModal, passkeyRequest } = createDialogLayers()
    let told = 0
    const stop = nonModal.subscribe(() => (told += 1))
    passkeyRequest({ kept: true })
    passkeyRequest({ kept: true })
    passkeyRequest(undefined)
    passkeyRequest(undefined)
    stop()
    expect(told).toBe(2)
  })
})
