import { afterEach, describe, expect, it, vi } from "vitest"
import { logger } from "../../src/utils/logger"

describe("logger", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    // A later spy on the same console method is this one again, its calls included.
    vi.clearAllMocks()
  })

  it("forwards every level to the console", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    const info = vi.spyOn(console, "info").mockImplementation(() => {})
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {})
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const error = vi.spyOn(console, "error").mockImplementation(() => {})

    logger.log("a", 1)
    logger.info("b")
    logger.debug("c")
    logger.warn("d")
    logger.error("boom")

    expect(log).toHaveBeenCalledWith("a", 1)
    expect(info).toHaveBeenCalledWith("b")
    expect(debug).toHaveBeenCalledWith("c")
    expect(warn).toHaveBeenCalledWith("d")
    expect(error).toHaveBeenCalledWith("boom")
  })
})
