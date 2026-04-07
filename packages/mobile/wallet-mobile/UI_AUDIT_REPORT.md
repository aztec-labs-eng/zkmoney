# zkMoney Mobile UI Audit Report

**Date:** 2026-04-07
**Device:** iPhone 17 Simulator (iOS 26.4)
**App version:** pr/paylink-mobile branch
**Account:** @test420.zkmoney (test mode, ECDSA K256)
**Balance:** $988 USDC (after faucet + 1 successful send)

---

## Critical Bugs

### 1. CRITICAL: iOS keyboard gets stuck and blocks the entire app

**Severity:** P0 — app becomes unusable
**Screens affected:** Home, Contact Payment History, Send Amount, Confirm Send — persists across ALL screens

**Reproduction:**
1. Home → New Payment → tap a contact (e.g. Maria Teixeira)
2. Contact Payment History opens with iOS keyboard already visible (shouldn't be)
3. Navigate through Send → Confirm Send → complete transaction
4. Return to Home — keyboard is still visible and cannot be dismissed
5. Tab bar (Home/Activity/Settings) is hidden behind keyboard — **app navigation is broken**

**Root cause hypothesis:** The Contact Payment History screen has a hidden text input (likely the
chat/message field) that claims keyboard focus on entry. This focus is never properly resigned when
navigating to subsequent screens or back to Home. The SwiftUI/React Native keyboard dismissal
lifecycle isn't handling the modal → home transition.

**Workaround found:** Tapping the notification bell (top-right) to trigger the Reset App dialog
dismisses the keyboard. Cancel the dialog to continue using the app.

**Fix needed:** Add keyboard dismissal (`resignFirstResponder` / `UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder)...)`)
on screen transitions, especially when leaving Contact Payment History and when returning to Home.

---

### 2. HIGH: "Add funds to get started" shows even with $988 balance

**Severity:** P1 — misleading, wastes prime screen real estate
**Screen:** Home

**Details:** The empty-state section ("Add funds to get started" with placeholder illustration and
text "This should be an explanation on the steps to add funds") is always visible regardless of
balance. With $988 USDC, this section should be hidden or replaced with recent transactions or a
different CTA.

**Note:** The subtitle text "This should be an explanation on the steps to add funds" looks like
**placeholder/TODO text** that was never replaced with actual copy.

**Fix needed:**
- Conditionally hide the empty state when balance > 0
- Replace placeholder text with real copy
- Consider showing recent transactions or quick actions instead

---

### 3. HIGH: "Claim your free @tag" carousel card shows after tag is already claimed

**Severity:** P1 — confusing, wastes carousel space
**Screen:** Home (second carousel card)

**Details:** The tag claim card with "Claim your free @tag — Your unique handle for payments"
appears in the balance carousel even after the user has already claimed @test420.zkmoney. Tapping it
would presumably show the claim flow again.

**Fix needed:** Check if user already has a tag claimed and hide/replace this carousel card
accordingly. Could show a "Share your tag" or "Your tag: @test420.zkmoney" card instead.

---

### 4. MEDIUM: No success/confirmation screen after completing a transfer

**Severity:** P2 — poor UX feedback
**Screen:** After Confirm Send

**Details:** After tapping "Confirm Send" on the confirmation screen, the app immediately returns
to the Home screen without any success feedback. There's no:
- "Payment sent!" success screen
- Checkmark animation
- Transaction summary
- "View in Activity" link

The user has no visual confirmation that the transfer succeeded (they have to notice the balance
changed from $996 → $988 or check Activity).

**Fix needed:** Add a success/completion screen with transaction summary after the proving + send
completes, similar to how other payment apps show a confirmation with a green checkmark.

---

### 5. MEDIUM: Send Funds Via Link (paylink creation) silently fails

**Severity:** P2 — no error feedback
**Screen:** Send Funds Via Link

**Details:** After entering an amount (3 USD) and tapping "Send funds" on the paylink creation
screen, nothing happens — no loading indicator, no error message, no navigation. The button appears
to do nothing. (Tested when account had $0 balance initially, but the same silent failure pattern
may occur for other error conditions.)

Contrast with the regular Send flow which shows an "Error: Account, token, or token service not
available" dialog when it fails.

**Fix needed:** Show loading state on the button, display error alerts on failure (matching the
behavior of the regular send flow), and show success + share sheet on completion.

---

### 6. MEDIUM: Dual keyboard overlap on Send Amount screen

**Severity:** P2 — visual clutter, confusing
**Screen:** Send Amount (via Contact → Send)

**Details:** Both the app's custom numpad AND the iOS system keyboard are visible simultaneously.
The custom numpad is designed for amount entry, but the iOS keyboard also appears (carried over
from Contact Payment History). This compresses the screen content — the recipient header ("Maria
Teixeira") is pushed up and cramped against the status bar.

**Fix needed:** Dismiss the iOS keyboard before navigating to the Send Amount screen. The custom
numpad should be the only input method visible.

---

## Minor Issues

### 7. LOW: Notification bell icon doubles as reset trigger

**Screen:** Home (top-right icon)

The bell/notification icon's only function appears to be triggering the "Reset App" destructive
dialog. Users expect a notification bell to show notifications or alerts, not a data deletion prompt.

**Suggestion:** Either:
- Make the bell show an actual notifications panel (even if empty)
- Move the reset function to Settings
- Add a separate debug/reset button in Settings only

---

### 8. LOW: "Pay to X handle" row is clipped at bottom of New Payment list

**Screen:** New Payment

The last item "Pay to X handle" is partially visible at the bottom edge — its subtitle text and icon
are cut off. The list doesn't scroll far enough to fully reveal it.

**Fix needed:** Add bottom padding/inset to the list to ensure the last item is fully visible above
the tab bar.

---

### 9. LOW: Placeholder copy in Home screen

**Screen:** Home

The text "This should be an explanation on the steps to add funds" is clearly developer placeholder
text, not production copy. Should be replaced with actual onboarding guidance.

---

### 10. LOW: Profile screen is sparse

**Screen:** Profile (via profile icon, top-left)

The Profile screen shows only:
- Generic person icon (no avatar/customization)
- @tag + truncated address
- "Edit Tag" button
- "Recover Signing Key" button
- Large empty space below

**Suggestion:** Consider adding:
- Copy address button (tap to copy full address)
- QR code for receiving payments
- Connected email/social accounts
- Account creation date or activity summary

---

### 11. LOW: Tag claim during onboarding has poor keyboard UX

**Screen:** Onboarding → Claim Tag

The `type` tool (hardware keyboard input) doesn't work with the tag input field. Users must tap
the on-screen keyboard keys individually. The keys are small and easy to mis-tap (I typed "teatuaey"
instead of "testuser" on first attempt).

**Note:** This may be a SwiftUI TextField focus issue — the field appears focused (cursor visible)
but doesn't accept programmatic keyboard input.

---

### 12. INFO: Confirm Send screen missing "Network" field when keyboard is up

**Screen:** Confirm Send

The "Network: Aztec Testnet" field that appeared in the earlier (keyboard-free) test run is not
visible when the iOS keyboard is present. The keyboard pushes content up and the Network field is
either scrolled off or not rendered.

---

## Summary

| Priority | Count | Description                                          |
| -------- | ----- | ---------------------------------------------------- |
| P0       | 1     | Stuck keyboard blocks entire app navigation          |
| P1       | 2     | Stale empty state, stale tag claim card              |
| P2       | 3     | No send success screen, silent paylink fail, dual KB |
| P3       | 6     | Bell=reset, clipping, placeholder text, profile, etc |

**The #1 priority fix is the stuck keyboard bug** — it makes the app unusable after any contact
interaction. Everything else is secondary.
