import { decodePaylinkInline, type PaylinkParams } from "@obsidion/sdk"

/** Decode a split fragment, failing loudly on any other flavor. */
export function decodeSplitFragment(fragment: string): PaylinkParams {
  const params = decodePaylinkInline(fragment)
  if (
    params.paylinkType !== "paylinkSplit" ||
    !params.members?.length ||
    params.signerPubkeys?.length !== params.members.length
  ) {
    throw new Error("not a pot link")
  }
  return params
}
