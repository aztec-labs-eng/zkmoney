// @vitest-environment node
/** The token domain: a token's name, and the shared service per token. */
import { expect, it } from "vitest"
import type { TokenServices } from "../../../src/features/token/tokenServices"
import { l2TokenService } from "../../../src/features/token/l2TokenService"
import { tokenName } from "../../../src/features/token/tokenName"

it("names a token the wallet knows, and keeps the symbol of one it does not", () => {
  expect(tokenName("USDC")).not.toBe("USDC")
  expect(tokenName("XYZ")).toBe("XYZ")
})

it("takes the token's service from the page's shared services once it is ready", async () => {
  const asked: unknown[][] = []
  const tokenServices = ((...args: unknown[]) => {
    asked.push(args)
    return { ready: async () => "service" }
  }) as unknown as TokenServices
  const account = {} as Parameters<TokenServices>[0]
  await expect(l2TokenService({ tokenServices }, account, "0xtoken")).resolves.toBe("service")
  expect(asked).toEqual([[account, "0xtoken"]])
})
