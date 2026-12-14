# zk.money mobile demo

A tappable demo of the zk.money mobile app for user testing. Built from the Paper file "iOS App" (fileId 01M8EYS2YQTMPQA069649CD6V8, page p-2-0). Everything is mocked: no real passkeys, wallet or network. The test user is @ana.

## Run it

Use Node.js 24 and pnpm.

```sh
./bootstrap.sh  # install, type-check, and build into dist/
pnpm dev        # start the local dev server
```

## Deploy it

The [Terraform root](iac/main.tf) creates the private bucket `zkmoney-dev-demo`, a public HTTPS CloudFront distribution, and the branch-only role `zkmoney-dev-demo-deploy` in the zk.money dev account (`537528034684`). It reuses the account's GitHub OIDC provider and state bucket, with a separate state key. It creates no DNS records and disables CloudFront caching, so deploys don't need invalidations.

From this branch, use Terraform 1.10 or later and the [`zkmoney-dev` AWS SSO profile](https://github.com/aztec-labs-eng/zkmoney/blob/main/iac/README.md#set-up-your-workstation). Use a signed-in GitHub CLI with write access to the repo to set the variable.

```sh
export AWS_PROFILE=zkmoney-dev
aws sso login --profile "$AWS_PROFILE"
terraform -chdir=iac init
terraform -chdir=iac plan
terraform -chdir=iac apply
gh variable set DEMO_AWS_ROLE_ARN --repo aztec-labs-eng/zkmoney \
  --body "$(terraform -chdir=iac output -raw demo_aws_role_arn)"
terraform -chdir=iac output -raw demo_url
```

Without `DEMO_AWS_ROLE_ARN`, pushes build without uploading. After setting it, push to `mt/mobile-concept` to publish the site and open the URL from `demo_url`. To upload from your machine, run `./bootstrap.sh --release` with credentials for the demo bucket.

To retire the demo, remove the GitHub variable, wait for any running deploy to finish, and run `terraform -chdir=iac destroy` with the same dev profile. This empties and deletes the demo bucket.

## How it works

- `src/flow.ts`: scenarios (New, Log in, Log in with no passkey, Returning) and timings.
- `src/Prototype.tsx`: the state machine (screen + overlay) and screen transitions.
- `src/screens.tsx`: Splash, Welcome, Opening your wallet, Locked, Home placeholder.
- Welcome coins: `src/coinRain.ts` draws silver pixels that rain straight down and land as sharp tiles of `public/assets/coins.webp`, then a light sweep loops every 6s. It draws on a canvas at the screen's pixel density. With Reduce Motion it shows the finished coins.
- `src/sheets.tsx`: iOS passkey sheet, "Can't find your passkey?" sheet, simulated Face ID.
- `src/App.tsx`: desktop phone frame with the scenario picker and Restart outside it; full screen on phones (width 500px or less), with a scenario landing page and test controls on a long press at the top edge.
- Screens are laid out on a 402pt-wide canvas like the Paper frames, then scaled to the phone's width.
- `?s=new|login|no-passkey|returning` opens a scenario directly.
- `scripts/check-flows.cjs <base-url> [shots-dir]` taps through all four scenarios at desktop and phone sizes. It needs `playwright-core` and Chromium at `/usr/local/bin/chromium`.

## Onboarding frames

| Flow | Frames |
| --- | --- |
| New | 8JA-1 Splash, WOA-0 Welcome, 932-1 Opening your wallet |
| Log in | 9KE-1 Splash, 9KZ-1 Welcome, 8Z0-1 iOS passkey sheet, 9LT-1 Opening your wallet, 916-1 Can't find your passkey |
| Returning | 8QB-1 Locked, 9N4-1 Opening your wallet (the demo opens on the 8JA-1 splash first) |

Home and Wallet are designed in Paper (page Receive) but not built here yet, so every flow ends on a placeholder screen.

## Adding a flow

Read the new frames in Paper with getJsx, getComputedStyles and getScreenshot. Add the screens to `src/screens.tsx` (or a new file), add their states to `Prototype.tsx`, and point the flows that end on the Home placeholder at the new screen.
