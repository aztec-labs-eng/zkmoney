import { computeLegacySIPAAddress } from "@zkmoney/l1-contracts/legacy_sipa_address.js"

export const computeSIPAAddress = computeLegacySIPAAddress
export type SipaAddressInputs = Parameters<typeof computeLegacySIPAAddress>[0]
export { computeSIPAAddress as computeAccountSIPAAddress } from "@zkmoney/l1-contracts/sipa_address.js"
export { computeIntentSIPAAddress } from "@zkmoney/l1-contracts/intent_sipa_address.js"
