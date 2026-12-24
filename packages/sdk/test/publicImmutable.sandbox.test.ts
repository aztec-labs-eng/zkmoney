/**
 * Parity for the wallet's own `PublicImmutable` reader (internal-docs/conventions/public-immutable-reads.md):
 * a token's name read straight from public storage equals what the contract's own view returns. Fails
 * when aztec-nr's storage layout and the reader drift apart.
 */
import { expect, it } from "vitest"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { readPublicImmutable } from "../src/utils/publicImmutable.js"
import { setupTest } from "./utils/helper.js"
import { TIMEOUT, deployTestToken } from "./utils/index.js"

it(
  "reads what the contract's view returns, with no simulation",
  async () => {
    const { wallet, accounts } = await setupTest()
    const admin = accounts[0]!.getAddress()
    const { contract: token } = await deployTestToken(wallet, admin, admin, admin, 1n)
    const { result } = await token.methods.name!().simulate({ from: admin })
    // The reader looks its function up among the artifact's callable ones, which a public view is not.
    const views = token.artifact.nonDispatchPublicFunctions as ContractArtifact["functions"]

    const read = await readPublicImmutable(
      wallet.node,
      token.address,
      { ...token.artifact, functions: views },
      "name",
      "name",
    )

    expect(read).toEqual(result)
  },
  TIMEOUT,
)
