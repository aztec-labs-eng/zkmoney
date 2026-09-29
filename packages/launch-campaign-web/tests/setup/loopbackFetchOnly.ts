/**
 * Vitest setup, run before each test file imports anything: installs the network guard over the
 * native fetch and fails the test, or the file, that tried to leave loopback. Without it a
 * component that pings metrics under a test that did not mock them posts to the staging ingest,
 * the default metrics target. vi.stubGlobal and vi.spyOn record the guard as the value to restore,
 * so vi.unstubAllGlobals and vi.restoreAllMocks put it back.
 */
import { afterAll, afterEach } from "vitest"
import { NETWORK_GUARD, assertNoViolations, createNetworkGuard } from "./networkGuard"

const guard = createNetworkGuard(globalThis.fetch.bind(globalThis))
globalThis.fetch = guard.fetch
Object.defineProperty(globalThis, NETWORK_GUARD, { value: guard })

afterEach(() => assertNoViolations(guard))
afterAll(() => assertNoViolations(guard))
