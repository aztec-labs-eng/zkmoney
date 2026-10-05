import type { NameClaimResponse, SignedTermsResponse } from "@obsidion/core/types"
import type { SessionUser } from "../../src/registration/campaignAccount"

/** Far-future, so a hold is still live wherever it is compared against the clock. */
export const HOLD_DEADLINE = "4102444800"
export const HOLD_END_MS = Number(HOLD_DEADLINE) * 1000

export const OXIDE_ACCOUNT = "0x723d5b12Ed8E61334199BFa29d0CC2B0BCfcd921"

export const reducedTerms: SignedTermsResponse = {
  fee: "500000000000000000",
  minDeposit: "0",
  nonce: "2",
  deadline: HOLD_DEADLINE,
  signature: `0x${"cd".repeat(65)}`,
  reduced: true,
  ticket: false,
}

/** A `/domain/sign` 200 with no terms: the contract's own schedule applies. */
export function claimResponse(overrides: Partial<NameClaimResponse> = {}): NameClaimResponse {
  return {
    signature: `0x${"ab".repeat(65)}`,
    nonce: "1",
    deadline: HOLD_DEADLINE,
    hold: { deadline: HOLD_DEADLINE },
    ...overrides,
  }
}

export const TEST_USER: SessionUser = {
  id: "u1",
  name: "n",
  image: null,
  handle: "alice",
  inviteCountGeneral: 0,
  inviteCountShareOnX: 0,
  tagEarned: false,
}
