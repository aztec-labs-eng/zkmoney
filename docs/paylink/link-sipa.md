---
title: Link SIPA
description:
  A link we fund on L1 that pays whoever opens it, and buys a new account its tag
status: current
---

# Link SIPA

A link SIPA is an L1 address that holds DAI for whoever holds a link. The link carries a private key, and the address pays where that key signs. We fund the addresses, hand out the links, and take back what nobody claims.

It is the second kind of ticket. A [paylink golden ticket](./golden-ticket.md) is a private L2 paylink that one user makes for another, and a Noir proof stands behind it. A link SIPA is public and ours: the funder, the address and the tag it registers are all visible on L1. That is fine for a campaign we pay for, and wrong for a link between users.

## 1. The contract

`LinkSIPA` is a clone, deployed by `LinkSIPAFactory` at an address its arguments fix: `linkKey` (the address of the link's key), `funder` and `expiry`. Anyone can send the token to the address before it is deployed.

- `claim` runs before the expiry, on a signature of the link key. It runs once.
- `reclaim` runs at or after the expiry, on a signature of the funder. A contract funder signs through ERC-1271.
- `refund` needs no signature. After the expiry, or after the claim, it sends what the address holds to the funder.

A claim or reclaim names the token, an action, a target, a recipient commitment and a relayer tip. `Transfer` sends the balance to the target. `PortalDeposit` deposits it in the bridge for an L2 account. The signed digest covers the address and the chain id, so a signature works for one link on one chain.

The factory deploys and acts in one call: `deployAndClaim`, `deployAndReclaim` and `deployAndRefund`. The relayer runs them as ordinary L1 operations that a wallet broadcasts on L2, and it needed no change.

`LinkSIPA` holds no registration code and the `RegistrationController` does not list it. A link that pays for a tag sends its balance to the new account's own registration SIPA, which registers as a deposit registration does.

## 2. The link

`/gift#<fragment>`. The fragment is base64url of a version byte, the 32-byte key, the 20-byte funder and the 8-byte expiry (`linkSipaLink.ts` in the sdk). The wallet derives the address from it and never sends the fragment to a server.

## 3. The ticket

A funded link buys a new account the ticket schedule: a 0.5 DAI fee and no minimum deposit. The wallet asks the account-service at `POST /domain/link-ticket`, with a signature of the link key that names the signup's bootstrap key. The service reads the link on L1 and refuses a link that a funder it does not accept paid, that was claimed, that expires too soon or that holds less than the threshold. A link buys one ticket.

| Variable | Meaning |
| --- | --- |
| `ACCOUNT_LINK_TICKET_THRESHOLD` | The least a link holds to buy a ticket. Setting it turns link tickets on. |
| `ACCOUNT_LINK_TICKET_FUNDERS` | The funders whose links buy a ticket. |
| `ACCOUNT_LINK_SIPA_FACTORY` | The factory the links deploy through. |
| `ACCOUNT_LINK_TICKET_TOKEN` | The token the links hold. |
| `ACCOUNT_LINK_TICKET_EXPIRY_MARGIN` | How long before its expiry a link stops buying a ticket, in seconds. 3600 by default. |
| `ACCOUNT_LINK_TICKET_PAUSED` | Stops new tickets. |

`GET /domain/info` publishes the factory, token, threshold, funders and schedule as `linkTicket`, which is how the wallet knows what a link buys before anyone signs up.

## 4. The wallet

### A visitor with no account

1. The link page reads the link on L1 and the ticket offer, and shows what the link holds. "Create account" stashes the fragment for the tab and opens the signup on its tag field.
2. The terms sheet shows the link's split in place of a deposit: the fee for the tag, and the rest for the balance.
3. After the passkey, `claimTag` redeems the link's ticket right before it asks for the NameClaim, so the claim is signed on the ticket schedule. A refusal fails the signup before the claim and drops the link from the tab.
4. The signup takes the ticket route, so the registration address is broadcast at once. That broadcast carries one more call: the link's signed `Transfer` to the registration address. The relayer runs it, the registration SIPA's sweep sees its balance, and the tag registers. The account keeps the link's amount less the fee.

### Someone with an account

The link page sends an account on to `/gift/receive`, inside the wallet and behind the gate a send passes. "Add to balance" sends one sponsored transaction in which the link pays one of the account's own deposit addresses. The relayer sweeps that address as it sweeps any deposit, so the amount arrives less the deposit sweep fee and shows in Activity as a deposit.

### The funder

A funder takes an unclaimed link back after its expiry: to an L2 account with a signed `reclaim`, to an L1 address with a `reclaim` or with `refund`. The wallet has no screen for this.

## 5. Running it

`pnpm sandbox:up` deploys the factory, publishes it in the manifest as `linkSipaFactory` and turns link tickets on for anvil's first account as the funder.

- Contracts: `LinkSIPATest` in `packages/l1-contracts/solidity/test/periphery/LinkSIPA.t.sol`.
- Through the relayer, with no browser: `pnpm --dir packages/sdk test:paylink-relayer test/sandbox/linkSipa.relayer.test.ts`. It covers a new user, an account holder and both ways a funder takes a link back.
- In the browser: `pnpm --dir packages/web-wallet exec playwright test link-sipa/`. `signup.spec.ts` is the visitor, `receive.spec.ts` the account.

## 6. Not built

- A tool that funds many links, exports them and reclaims the unclaimed ones.
- Any token but DAI. The wallet holds one balance token and the `RegistrationController` takes one fee token.
