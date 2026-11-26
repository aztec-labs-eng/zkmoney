import { expect, it } from "vitest"
import { keyProviderName } from "../../src/backupPasskey/keyRow"

it.each([
  { provider: { kind: "named", name: "iCloud Keychain" }, shown: "iCloud Keychain" },
  { provider: { kind: "security-key" }, shown: "Security key" },
  { provider: undefined, shown: undefined },
] as const)("names a key's manager $shown", ({ provider, shown }) => {
  expect(keyProviderName(provider)).toBe(shown)
})
