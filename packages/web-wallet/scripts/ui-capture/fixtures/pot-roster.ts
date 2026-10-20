import * as actual from "../../../src/features/paylink/potRoster"
import { listLinkRecords } from "../../../src/features/paylink/linkRecords"
import { fixtureEscrow, potsState } from "./pots"
export * from "../../../src/features/paylink/potRoster"

/** The real derivation needs the deployment's token contract, which a capture never loads. */
export const paylinkEscrowAddress: typeof actual.paylinkEscrowAddress = async (fragment, params) =>
  potsState() ? fixtureEscrow(fragment) : actual.paylinkEscrowAddress(fragment, params)
/** Reads the escrow through the stand-in above; the real one calls its own derivation. */
export const knownPotContexts: typeof actual.knownPotContexts = async (storage) =>
  potsState()
    ? listLinkRecords(storage)
        .filter((record) => record.flavor === "split")
        .map((record) => ({
          potAddress: fixtureEscrow(record.fragment).toString(),
          fragment: record.fragment,
          ...(record.name ? { name: record.name } : {}),
        }))
    : actual.knownPotContexts(storage)
