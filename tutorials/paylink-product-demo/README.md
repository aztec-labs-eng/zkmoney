# Send anyone a paylink

A product demo recorded from the actual web wallet with `tutorials/_kit/lib/capture.mjs`, rendered by `tutorials/_kit/tools/build.sh`. The viewer learns to create and copy a paylink, then sees the two alternative recipient paths: Ethereum or signup inside zk.money.

## Capture and edit

The sender opens Send → Send via paylink, enters a fictional $100 and “Weekend groceries,” reviews expiry and sponsorship, creates the link with simulated signing, and clicks Copy paylink. The recipient opens the matching deterministic demo link, enters a visibly fictional Ethereum address, reviews the $0.20 fixture fee, confirms, and sees “Releasing to Ethereum.” The film does not claim that Ethereum settlement is instant or complete.

The alternative recipient opens a fresh isolated demo session, chooses Receive to zk.money, enters `demoreceiver`, clicks Claim tag, and reviews the actual passkey setup and payment breakdown. The capture environment cannot complete the native passkey ceremony. The video cuts from setup to a clearly labeled “After setup · Simulated outcome” wallet seeded with the quoted $98.38. That closing balance is a fixture, not evidence that a passkey, registration, or claim completed. The capture asserts that the setup quote matches that balance and fails if it changes. The two recipient branches are alternative scenarios, not two spends of the same link.

No invented wallet interface is used. Every shown click is performed against an actual DOM control. Amounts, addresses, tags, chain operations, and service replies are fictional. Signup completion is explicitly simulated, and no real money, accounts, passkeys, external messages, or analytics are created. Copying a link stops at the clipboard; the capture does not send it to anyone.

The capture uses `funded`, `onboarding`, and `fresh` demo scenarios, the existing success flow fixture, and local route replies for the account-service ticket offer and name availability. The visitor now uses the existing capture chain-clock context. The quote fixture supplies its existing portal cut through the quote hook's public `readCut` seam. Both changes are capture-only; production wallet behavior is unchanged.

## Sources

- User-supplied “What is a paylink?” screenshot.
- `docs/paylink/paylinks.md` and the current visitor, claim-to-L1, and signup screens.
- Existing `send-paylink` and `onboard-via-paylink` tutorial plans.

Direct accountless Ethereum claims require a sponsored link. The sender review shows “No account needed”; the recipient review shows the network fee. Signup costs are the actual UI calculation over simulated service inputs, not a current price quote for a production network.

## Rebuild

```sh
node tutorials/paylink-product-demo/capture.mjs
bash tutorials/_kit/tools/build.sh tutorials/paylink-product-demo
bash tutorials/_kit/tools/frames.sh tutorials/paylink-product-demo --every 4
```

The desktop master is 3840×2160 at 60 fps, with a 1920×1080 preview suitable for X. `shots/` contains the per-beat proofs, input-event timings, network guard report, and render metadata. `spec.js` owns the captions, cuts, holds, and sped-up labels. Audio uses the tutorial kit's quiet pad and UI accents.
