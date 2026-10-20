import * as actual from "../../../src/features/paylink/potRoster"
import { fixtureEscrow, potsState } from "./pots"
export * from "../../../src/features/paylink/potRoster"

/** The real derivation needs the deployment's token contract, which a capture never loads. */
export const paylinkEscrowAddress: typeof actual.paylinkEscrowAddress = async (fragment, params) =>
  potsState() ? fixtureEscrow(fragment) : actual.paylinkEscrowAddress(fragment, params)
