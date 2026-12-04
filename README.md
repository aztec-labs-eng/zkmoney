# zk.money mobile demo

A tappable demo of the zk.money mobile app for user testing. Built from the Paper file "Mobile App" (fileId 01M8EYS2YQTMPQA069649CD6V8, page p-2-0). Everything is mocked: no real passkeys, wallet or network. The test user is @ana.

## Run it

Use Node.js 24 and pnpm.

```sh
./bootstrap.sh  # install, type-check, and build into dist/
pnpm dev        # start the local dev server
```

## Deploy it

Pushes to `mt/mobile-concept` build the demo. Create the bucket `zkmoney-dev-mobile` in `eu-west-2` in the zk.money dev account (`537528034684`). Once the AWS resources exist, set the GitHub repository variable `MOBILE_CONCEPT_AWS_ROLE_ARN` to the deploy role's ARN. Later pushes build and upload to that bucket. To do the same locally, use `./bootstrap.sh --release` with credentials for that bucket.

- Create the deploy role in the dev account and use its GitHub OIDC provider. Trust audience `sts.amazonaws.com` and the exact subject `repo:aztec-labs-eng@278675722/zkmoney@880588873:ref:refs/heads/mt/mobile-concept`. Grant it `s3:ListBucket` on `arn:aws:s3:::zkmoney-dev-mobile` and `s3:PutObject` on `arn:aws:s3:::zkmoney-dev-mobile/*`. Set a `StringEquals` condition of `s3:ResourceAccount` to `537528034684` on both grants.
- Keep the S3 bucket private and give CloudFront read access through Origin Access Control. Set the default root object to `index.html` and the cache policy's minimum TTL to zero so CloudFront respects the upload's `Cache-Control: no-cache`. Use the distribution's default HTTPS hostname; no custom DNS is needed.

## How it works

- `src/flow.ts`: scenarios (New, Log in, Log in with no passkey, Returning) and timings.
- `src/Prototype.tsx`: the state machine (screen + overlay) and screen transitions.
- `src/screens.tsx`: Splash, Welcome, Opening your wallet, Locked, Home placeholder.
- `src/sheets.tsx`: iOS passkey sheet, "Can't find your passkey?" sheet, simulated Face ID.
- `src/App.tsx`: desktop phone frame with the scenario picker and Restart outside it; full screen on phones (width 500px or less), with a scenario landing page and test controls on a long press at the top edge.
- Screens are laid out on a 402pt-wide canvas like the Paper frames, then scaled to the phone's width.
- `?s=new|login|no-passkey|returning` opens a scenario directly.
- `scripts/check-flows.cjs <base-url> [shots-dir]` taps through all four scenarios at desktop and phone sizes. It needs `playwright-core` and Chromium at `/usr/local/bin/chromium`.

## Onboarding frames

| Flow | Frames |
| --- | --- |
| New | 8JA-1 Splash, 8X6-1 Welcome, 932-1 Opening your wallet |
| Log in | 9KE-1 Splash, 9KZ-1 Welcome, 8Z0-1 iOS passkey sheet, 9LT-1 Opening your wallet, 916-1 Can't find your passkey |
| Returning | 9MJ-1 Splash, 8QB-1 Locked, 9N4-1 Opening your wallet |

Home is not designed yet, so every flow ends on a placeholder screen.

## Adding a flow

Read the new frames in Paper with getJsx, getComputedStyles and getScreenshot. Add the screens to `src/screens.tsx` (or a new file), add their states to `Prototype.tsx`, and point the flows that end on the Home placeholder at the new screen.
