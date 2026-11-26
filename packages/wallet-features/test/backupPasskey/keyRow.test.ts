import { expect, it } from "vitest"
import { keyProviderName } from "../../src/backupPasskey/keyRow"
import copy from "../../src/backupPasskey/keyRow.copy"

it.each([
  { provider: { kind: "named", name: "a manager" }, shown: "a manager" },
  { provider: { kind: "security-key" }, shown: copy.securityKey },
  { provider: undefined, shown: undefined },
] as const)("names a key's manager from its $provider.kind code", ({ provider, shown }) => {
  expect(keyProviderName(provider)).toBe(shown)
})
