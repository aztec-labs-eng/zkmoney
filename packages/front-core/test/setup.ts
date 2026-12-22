import { vi } from "vitest"

if (typeof global.window !== "undefined") {
  if (global.window.document) {
    if (!global.window.document.activeElement) {
      Object.defineProperty(global.window.document, "activeElement", {
        get: () => null,
        configurable: true,
      })
    }
    if (!global.window.document.getSelection) {
      global.window.document.getSelection = vi.fn(() => null)
    }
  }

  if (!global.window.dispatchEvent) {
    global.window.dispatchEvent = vi.fn()
  }
  if (!global.window.addEventListener) {
    global.window.addEventListener = vi.fn()
  }
  if (!global.window.removeEventListener) {
    global.window.removeEventListener = vi.fn()
  }
  if (!global.window.location) {
    global.window.location = {
      href: "http://localhost:3000",
      origin: "http://localhost:3000",
    } as any
  }
}

global.localStorage = {
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  clear: vi.fn(),
  length: 0,
  key: vi.fn(),
} as any

global.console = {
  ...console,
  log: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
}
