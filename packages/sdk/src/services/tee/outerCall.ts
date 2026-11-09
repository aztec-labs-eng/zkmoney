import type { OperationCallBuilder } from "./teeOperation.js"

/** The call builder of a batch whose every operation is an `outerCall`. */
export const buildOuterCall: OperationCallBuilder = (op, capsules) => {
  if (op.kind !== "outerCall") throw new Error(`an outerCall batch carries a ${op.kind} operation`)
  return op.interaction.with({ capsules, authWitnesses: op.authwits ?? [] })
}
