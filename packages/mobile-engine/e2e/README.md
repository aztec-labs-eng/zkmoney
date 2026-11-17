# The engine page on a local sandbox

This Playwright harness drives the engine page, this package's built page, in Chromium against a local sandbox. A virtual passkey and a stand-in for the app's signer host the page the way the iOS app does: the page's state lands in the test, and each signing request asks the passkey that signed in. It is not part of `pnpm test`; it runs only through `pnpm test:page`, against a running sandbox.

Two specs cover it:

- `freshAccount.spec.ts` onboards a recipient and a sender through the web wallet, signs the sender in on the page, sends 0.1 DAI to the recipient's name, makes a vouchered 5 DAI paylink and withdraws 2 DAI to a new Ethereum address, then has a visitor with no account claim that link through "Receive to zk.money" (Private). Last, it signs the recipient in on the page and withdraws 2 DAI as the recipient's first batch. The send and the recipient's withdrawal must enter the ClaimFPC through `subscribe`, the paylink and the sender's withdrawal through `sponsor`.
- `rotatedAccount.spec.ts` signs in as an account that added a backup passkey and pays a send, a vouchered paylink and a 2 DAI withdrawal to a new Ethereum address. Each batch must be a ClaimFPC `sponsor` that spends the subscription note of the account's previous one-key account, ask for one passkey prompt, and leave the balance lower by exactly the three amounts. A Node PXE over the sandbox reads both accounts' ClaimFPC notes before and after each payment, and the batch's own nullifiers, read from the node, show which note it spent.

Each withdrawal must reply once the node has the burn, land, and then be released on L1: the new address must come to hold exactly what the review said lands. The release needs the sandbox's oxide relayer running (below).

Every batch is recorded with its entry call on the ClaimFPC, named from the artifact's selectors through the PXE's "Simulating transaction execution request to <selector> at <address>" line before each "Sent transaction <hash>".

## Before a run

1. Run `pnpm bootstrap` once on a fresh checkout.
2. Bring up the sandbox as a detached process held open, so the shell's exit does not end it: `(pnpm sandbox:up; echo rc=$?) > ~/sandbox-up.log 2>&1; exec sleep infinity`. After an unclean stop, run `pnpm sandbox:down --wipe` first.
3. Build and serve the web wallet with the e2e build env, which installs the storage hook the specs read and points the preview's account-service proxy at the sandbox: with the env of `@obsidion/e2e-harness/build-env`'s `e2eBuildEnv`, run `pnpm build && pnpm preview --port 5499 --strictPort` in `packages/web-wallet`, detached.
4. Start the sandbox's oxide relayer, detached, so the withdrawals are released on L1: `pnpm start` in `packages/tooling/sandbox-env/oxide-relayer`.
5. Build the engine page here with `VITE_CONFIG_PROFILE_URL=http://localhost:8083/profiles/sandbox.json VITE_CONFIG_EXPECTED_PROFILE_ID=sandbox VITE_LINK_ORIGIN=http://localhost:5499 PXE_LOG_LEVEL=verbose pnpm build`, check that `dist/passkey.json` names `rpId` `localhost`, then run `pnpm preview --port 5498 --strictPort`, detached.

The rotated spec reads an account that #4100's QA flow made on the same sandbox. On a checkout of that branch, with its web wallet preview not yet running, run this in `packages/web-wallet`:

```sh
E2E_ROTATED_ACCOUNT_OUT=$HOME/rotated.json pnpm exec playwright test --config playwright.qa.config.ts backupPasskey/add
```

The file holds both virtual credentials with their private keys, the handle, both L2 addresses, the RP id and the account's master key. A credential put back on a virtual authenticator signs but gives no PRF output, so the sign-in hands the page the master key's own bytes in its place; the page derives the master key from those bytes as it would from the PRF output. A new sandbox needs a new file.

## Running it

```sh
cd packages/mobile-engine
ROTATED_ACCOUNT=$HOME/rotated.json EVIDENCE_DIR=$HOME/engine-page pnpm test:page
```

Pass a spec's file name to run one. `WALLET_URL` and `ENGINE_PAGE_URL` move the two previews off 5499 and 5498. Both specs together take about 8 minutes once the stack is warm, and #4100's flow about 5 more.

## Output

- `$EVIDENCE_DIR/fresh-account.json` and `rotated-account.json` hold the accounts, the page's replies, each transaction's receipt, the balances, the passkey prompts and `batches`, which lists each batch's sender, phase, entry call, ClaimFPC address and hash. The rotated file also holds each payment's `payer` record: both accounts' notes before and after, and the note the batch spent.
- `$EVIDENCE_DIR/<spec>-console.log` holds every console line of the signed-in page, filed under its phase.
