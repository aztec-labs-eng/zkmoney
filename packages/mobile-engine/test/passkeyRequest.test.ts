import { MSK_PRF_SALT } from "@obsidion/core/constants"
import { expect, it } from "vitest"
import { passkeyRequest } from "../src/app/passkeyRequest"

// The app sends each salt in the slot it is named for, and the page reads each answer by its slot.
it("names the wallet's salt as the first, beside a second of the same size", async () => {
  const request = await passkeyRequest("staging.zk.money")
  expect(request.rpId).toBe("staging.zk.money")
  expect(request.prfFirstSalt).toEqual(Array.from(MSK_PRF_SALT))
  expect(request.prfSecondSalt).toHaveLength(MSK_PRF_SALT.length)
  expect(request.prfSecondSalt).not.toEqual(request.prfFirstSalt)
})
