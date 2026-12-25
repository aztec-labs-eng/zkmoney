import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Contract, ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { Capsule } from "@aztec-labs/stdlib/tx"
import { buildOperationCall, type TokenOperationHandle } from "@oxide/oxide-client/l2_operations.js"

import type { Operation } from "../../oxide/index.js"

/** The token's `Contract` as Oxide's call builder takes it: a `Contract`'s methods are untyped. */
function tokenOperationHandle({ artifact, methods }: Contract): TokenOperationHandle {
  return {
    artifact,
    methods: {
      transfer: (...args) => methods.transfer!(...args),
      withdraw: (...args) => methods.withdraw!(...args),
      withdraw_batch: (...args) => methods.withdraw_batch!(...args),
    },
  }
}

/**
 * Per-operation call builder for the oxide-token contract. Passed (after binding `tokenContract`)
 * as the `buildOperationCall` closure to `buildTeeOperation` for token-only batches. Paylink
 * batches inject their own builder via `paylinkOuterCallBuilder`.
 *
 * Oxide builds each call's arguments; `packages/sdk/test/services/tee/tokenOperationCall.test.ts`
 * holds them to the artifact's parameter list.
 *
 * **Sync constraint:** `buildOperationCall` is a synchronous callback. Do NOT introduce `await` —
 * callers resolve the token contract before the closure is constructed.
 */
export function buildTokenOperationCall(
  tokenContract: Contract,
  op: Operation,
  capsules: Capsule[],
): ContractFunctionInteraction {
  if (op.kind === "outerCall") {
    throw new Error(
      "buildTokenOperationCall: outerCall operations are routed through PaylinkService's own builder, not the token-side builder",
    )
  }
  return buildOperationCall(
    tokenOperationHandle(tokenContract),
    op,
    op.authwitNonce ?? Fr.ZERO,
  ).with({ capsules })
}
