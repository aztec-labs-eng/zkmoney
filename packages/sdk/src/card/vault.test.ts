import { expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TokenContractArtifact } from "@aztec-labs/noir-contracts.js/Token"
import type { BaseWallet } from "@aztec-labs/wallet-sdk/base-wallet"
import { openCardVault } from "./vault.js"

it("rejects an actual artifact whose class differs from the deployment pin before touching the wallet", async () => {
  const wallet = new Proxy(
    {},
    {
      get() {
        throw new Error("wallet must remain unused")
      },
    },
  ) as BaseWallet
  await expect(
    openCardVault(wallet, AztecAddress.ZERO, TokenContractArtifact, Fr.ZERO),
  ).rejects.toThrow("card_vault_class_mismatch")
})
