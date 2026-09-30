/**
 * Feature switches read from the build environment. Each defaults to off and is turned on with the
 * string "true", the convention the other VITE_ flags follow.
 */

/**
 * Email-locked paylinks (`VITE_EMAIL_LOCKED_LINKS`). Off by default (QA standup, 2026-09-22): a sender
 * could lock a link to any address with no warning that the claim needs a Google account for exactly
 * that address, and the proof cache mis-reported a good sign-in as a mismatch. Off hides the "Protect
 * payment" option, and `sponsoredPaylink.ts` refuses an email lock at creation and an email link at
 * decode. Before turning it on, move the Google sign-in hand-off in `googleAuth.tsx` off storage:
 * its callback popup would stop at the already-open screen (see that file).
 */
export const emailLockedLinksEnabled = import.meta.env.VITE_EMAIL_LOCKED_LINKS === "true"

/**
 * The Earn mock rail (`VITE_EARN_MOCK_RAIL`): a browser-local `EarnService` that walks the stake
 * and exit ladders on a timer and moves no funds (it declares `capabilities.movesFunds: false` and
 * the page wears a "Mock rail" pill). On for staging previews until the Sky adapter lands; the
 * preview workflow sets it per target and `loadConfig` refuses it on mainnet beside the other
 * build flags that relax a check.
 */
export const earnMockRailEnabled = import.meta.env.VITE_EARN_MOCK_RAIL === "true"

/**
 * Whether Earn ships at all: the `/earn` route, its nav entry and the Home banner filter on this,
 * so a `next` build without the flag carries no Earn. Only the mock rail can back the page today;
 * once the Sky adapter is wired this becomes `earnMockRailEnabled || <real adapter wired>`. Never
 * on mainnet while it is the mock alone.
 */
export const earnEnabled = earnMockRailEnabled
