import { computeLegacySIPAAddress } from "@obsidion/l1-contracts/legacy_sipa_address.js"

export const computeSIPAAddress = computeLegacySIPAAddress
export type SipaAddressInputs = Parameters<typeof computeLegacySIPAAddress>[0]
export { computeSIPAAddress as computeAccountSIPAAddress } from "@obsidion/l1-contracts/sipa_address.js"
export { computeIntentSIPAAddress } from "@obsidion/l1-contracts/intent_sipa_address.js"
