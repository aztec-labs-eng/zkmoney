import { LOCAL_MANAGER_AAGUIDS } from "@obsidion/passkey-web"
import { managerNames } from "@obsidion/wallet-features/errorCatalog.copy"
import { expect, it } from "vitest"

it("names each manager a laptop may create on in its refusals' words", () => {
  for (const id of Object.keys(LOCAL_MANAGER_AAGUIDS)) expect(managerNames).toHaveProperty([id])
})
