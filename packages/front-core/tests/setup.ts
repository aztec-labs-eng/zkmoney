import { vi } from "vitest"

// Mock window object
global.window = {
  dispatchEvent: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  location: {
    href: "http://localhost:3000",
    origin: "http://localhost:3000",
  },
} as any

// Mock localStorage
global.localStorage = {
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  clear: vi.fn(),
  length: 0,
  key: vi.fn(),
} as any

// Mock console methods to reduce noise in tests
global.console = {
  ...console,
  log: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
}

// Mock @zkpassport/sdk before any imports
vi.mock("@zkpassport/sdk", () => ({
  ZKPassport: vi.fn(),
  ProofResult: {},
  QueryResult: {},
  QueryResultErrors: {},
}))

// Mock buffer directory import that zkpassport is trying to do
vi.mock("buffer/", () => ({
  Buffer: (globalThis as any).Buffer || {},
}))
