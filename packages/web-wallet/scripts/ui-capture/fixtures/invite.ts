import * as actual from "../../../src/features/invite/useInvite"
export * from "../../../src/features/invite/useInvite"

/** The account service is out of reach in a capture, so the invite row has no code yet. */
export const useInvite: typeof actual.useInvite = () => ({ credited: false })
