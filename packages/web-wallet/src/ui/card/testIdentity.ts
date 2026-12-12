import type { IdentityProofProvider } from "@obsidion/front-core"

/**
 * The identity proof of this build. zkPassport verification is an interface only, so this is the
 * test proof the Card System's test double accepts: it binds nothing to a person. A build with the
 * real check passes a provider that runs the zkPassport flow instead.
 */
export const testIdentityProof: IdentityProofProvider = {
  prove: async ({ applicationHash }) => ({ valid: true, applicationHash, lastName: "Holder" }),
}
