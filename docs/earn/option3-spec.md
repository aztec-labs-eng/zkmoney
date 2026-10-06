> Historical reference: superseded for live integration by [the October 6 escrow integration map](./INTEGRATION.md) and [current handoff](./HANDOFF.md). SIPA routing, fee assumptions and task statuses below are not the current implementation contract.

# Sky Savings Rate on zkDAI — Leila's design doc (24 Sept 2026), Approach 3 chosen

Source: Leila's Claude artifact, pasted by Harry. Approach 3 ("a SkyPortal in periphery") has been
chosen. Approaches 1, 2 and 4 are summarised at the end for context only.

## Overview

A zk.money user holds zkDAI on L2 and wants to earn the Sky Savings Rate, which Sky pays to holders
of sUSDS. All approaches use the existing relayer and broadcaster, so the user never needs ETH, and
none changes a core contract.

Comparison table (verbatim):

| Approach | Where the yield sits | New contracts | Biggest advantage | Biggest downside |
| --- | --- | --- | --- | --- |
| 1. Yield Escrow | A per-user L1 contract that holds sUSDS | An escrow and its factory | Smallest change | Privacy leak: stake, exits and the user's L1 account linked through one address |
| 2. An sUSDS portal on existing mechanisms | Private zk-sUSDS notes on L2 | A deployment set, a conversion escrow, sUSDS variants | Private, transferable zk-sUSDS | Fees, tips and FPC cut in sUSDS, so every price-aware contract and the relayer need a share-price adapter |
| 3. A SkyPortal in periphery | Private zk-sUSDS notes on L2 | A deployment set plus two periphery contracts, all in DAI | Everything outside the inner portal stays in DAI; existing SIPAs, subsidies, FPC funder and relayer work as they are, no core change | Still a new portal, L2 token and TEE fleet to deploy and run |
| 4. Conversion executors | Private zk-sUSDS notes on L2 | Two executors | One relayed tx and one tip per conversion, no escrow to recover | Needs withdraw-and-execute in v6 |

## Approach 3: a SkyPortal in periphery (CHOSEN)

### Idea

Keep DAI as the asset that every relayer, subsidy, SIPA and executor touches, and put the Sky
conversion in two periphery contracts around an unmodified OxidePortal. That inner portal is deployed
with sUSDS as its underlying and a zero FPC cut, so it escrows shares and never sees DAI. Users hold
zk-sUSDS notes on L2, and interest accrues in the share price. OxidePortal.sol is not changed.

```
flowchart LR
  S[SIPA, DAI] -->|deposit DAI| SP[SkyPortal DAI to sUSDS]
  SP -->|deposit shares| P[Stock OxidePortal escrows sUSDS]
  P -->|withdraw shares| X[SkyWithdrawalExecutor sUSDS to DAI]
  X -->|DAI| R[Recipient or SIPA]
  X -.->|sUSDS, raw mode| R
```

The inner portal only ever moves shares. Everything outside it moves DAI, except the raw mode.

- **SkyPortal is the deposit side.** To a SIPA it looks like a DAI portal: `UNDERLYING()` returns
  DAI, and `ROLLUP_VERSION()` and `L2_PORTAL()` forward to the inner portal. Its
  `deposit(recipientCommitment, daiAmount)` pulls DAI from the caller, takes the fixed DAI FPC cut,
  converts the rest to USDS and then to sUSDS, deposits the shares into the inner portal for the same
  commitment, and returns the inner portal's message key, leaf index and credited shares. The
  unmodified deposit, registration and metadata SIPAs are constructed with SkyPortal as their portal.
  The factory blesses one implementation per portal address and intent, so these three are blessed
  under the SkyPortal address and take its three intent slots, separate from the DAI portal's.
- **SkyWithdrawalExecutor is the withdrawal side.** It is the IExecutor the inner portal hands sUSDS
  to. It reads the same user payload, `(recipient, relayerTip)`, and the same relayer payload,
  `(tipRecipient, withdrawalSubsidy)`, as PlainWithdrawalExecutor, so the relayer completes Sky
  withdrawals unchanged when the manifest names it as the deployment's withdrawal executor. It
  redeems the shares to USDS and then to DAI, takes the fixed DAI FPC cut on a normal withdrawal,
  pays the tip in DAI, sends the rest in DAI to the recipient, and claims the withdrawal subsidy. The
  three refund flows go through the same contract with no cut, as the core portal does.

### Raw settlement in sUSDS

SkyWithdrawalExecutor has a second mode that pays the recipient in sUSDS without converting. It
covers two cases: Sky is paused or broken so the redemption reverts, and a user who wants sUSDS on
L1.

Four entry points on the executor, `withdrawRaw`, `refundFrozenNotesRaw`, `refundFrozenDepositRaw`
and `refundUnprocessedDepositRaw`, take the same arguments as the portal functions, set a transient
flag, call the inner portal, and settle in sUSDS. A raw call is only accepted when the caller is the
payload's recipient, so nobody can force sUSDS on someone else's withdrawal. Because the relayer
keeps DAI as its only payout token, the user does not broadcast a raw settlement for relayers. The
user submits it directly, with ETH, through the client's existing self-submit path for withdrawals
and refunds. A withdrawal whose recipient is a contract, for example a deposit SIPA in the
exit-to-L2 flow, has no raw path and waits for Sky to work again.

A raw withdrawal still pays the FPC cut, as sUSDS worth the fixed DAI cut at the current share
price. The executor keeps that sUSDS, because FPCFunderDAI only handles DAI and has no owner to
rescue anything else. A permissionless function on the executor converts the held sUSDS to DAI and
forwards it to the funder once Sky works again.

Freezing lives in the inner portal and works as today. Pre-freeze withdrawals and the three refund
flows pay out through the executor the user names, and the app names SkyWithdrawalExecutor, so they
convert to DAI while Sky works and settle in sUSDS when it does not.

### Caps and the FPC cut

The FPC cut is a fixed DAI amount. SkyPortal takes it in DAI on deposit and the executor takes it in
DAI on withdrawal, and both send it to an FPCFunderDAI instance for the Sky token. The inner
portal's own cut is zero.

Caps are only partly in DAI. The inner portal's bucket cap and the L2 per-transaction cap count
shares, because the unmodified contracts count their own underlying. SkyPortal can carry a DAI
bucket cap of its own for deposits by reusing the Caps contract, and that one is exact. The inner
caps are set in shares from the DAI target at deployment. The share price only rises, so in DAI
terms they loosen slowly, by about the savings rate per year. That is a bound, not a precise DAI
cap, and it is the most a periphery design can do without a core change.

### What the deployment needs

| Part | What it is |
| --- | --- |
| Inner portal and L2 token | An unmodified OxidePortal with sUSDS as the underlying, a zero FPC cut and caps in shares. An unmodified L2 token. |
| Enclave fleet | A new image and fleet for the inner portal, as for any new portal. |
| SkyPortal and SkyWithdrawalExecutor | The two new periphery contracts, with unit tests on mocks and a mainnet fork test. |
| SIPAs | The existing implementations, constructed with SkyPortal and blessed under its address. |
| Subsidies | A DepositSubsidy on SkyPortal and a WithdrawalSubsidy on SkyWithdrawalExecutor, both in DAI. Prover tips: see Downsides. |
| FPC funder | An FPCFunderDAI instance for the Sky token. |
| Broadcaster, operation executor, refund verifiers | New instances of the existing contracts. |
| Relayer | A worker for the Sky deployment. One small change: it reads its payout token from the inner portal's underlying today, and must read DAI instead, for example from the executor's `ASSET()`. |
| Manifest | A new entry that carries both portal addresses: the inner portal for the enclave and withdrawals, SkyPortal for deposits, SIPAs and the resolver. |
| zk.money | A second token whose balance is shares, the two conversion flows built from the existing SIPA tooling, and a DAI value display. |

### User flows

- **Stake.** One L2 transaction: a plain withdrawal of zkDAI to the user's deposit SIPA of
  SkyPortal, with a fresh salt, and a deploy-and-sweep broadcast conditioned on DAI reaching it. The
  sweep deposits DAI into SkyPortal, which converts and credits shares. The withdrawal and the sweep
  are both subsidised in DAI.
- **Hold.** Nothing to do. The DAI value of the notes rises with the share price.
- **Exit to L2.** One L2 transaction: a withdrawal of zk-sUSDS through SkyWithdrawalExecutor to the
  user's deposit SIPA of the DAI portal, with a deploy-and-sweep broadcast. The executor pays DAI to
  the SIPA and the sweep deposits it. Both legs are subsidised in DAI.
- **Exit to L1.** A withdrawal through the executor to any L1 address, paid in DAI. Or in sUSDS, by
  self-submitting through `withdrawRaw`.
- **Sky broken or portal frozen.** Withdrawals and refunds settle in sUSDS by self-submission, see
  Raw settlement in sUSDS.

### What changes from approach 2

| Aspect | Approach 2 | Approach 3 |
| --- | --- | --- |
| Token that relayers, subsidies and fees use | sUSDS, with a price adapter | DAI, no adapter |
| FPC cut | Fixed in shares | Fixed in DAI |
| Conversion contracts | A conversion escrow and factory, or a converting SIPA with a fee workaround | SkyPortal and SkyWithdrawalExecutor |
| SIPAs | A new SkyDepositSIPA | The existing implementations |
| FPC funder | A new sUSDS variant | The existing FPCFunderDAI |
| Relayed transactions per conversion | Two | Two, both subsidised |
| Direct sUSDS | Deposits and withdrawals | Withdrawals only, by self-submission |
| Core changes | None | None |
| Relayer changes | Pricing for a non-dollar token | One payout-token read |

### Downsides

- The deposit subsidy under-covers a stake. The Sky conversion runs inside `SkyPortal.deposit`, so
  the sweep burns more gas than the subsidy's plain-deposit ceiling, and the relayer gets the fixed
  fee plus a capped subsidy. Two ways to close the gap: a subsidy variant with a Sky-sized ceiling,
  or a higher fixed fee on the Sky deployment's deposit SIPA (a constructor argument).
- Prover tips stay in shares. The inner portal pays prover tips in its underlying, sUSDS. Set prover
  tips to zero on Sky withdrawals, or accept sUSDS tips that any prover can claim.
- The cut can be bypassed in both directions (direct sUSDS deposit into the inner portal; a user
  naming another executor and self-submitting). Both bounded by the share caps; neither reachable
  through the app or the relayer.
- Two portal addresses. The manifest, the resolver records and the app must know which address takes
  deposits and which completes withdrawals.
- A Sky pause blocks DAI exits. Raw settlement keeps the funds reachable, but only as sUSDS, only by
  self-submission with ETH, and only when the recipient is the caller.
- An enclave fleet and its operating cost.

### Open questions (Leila's)

- Approach 3: set prover tips to zero on Sky withdrawals, or leave them in sUSDS?
- Approach 3: does SkyPortal need its own DAI bucket cap, or are the inner share caps enough?

## Context: the other approaches (not chosen)

- **Approach 1, Yield Escrow.** A per-user L1 clone holding sUSDS; stake = withdraw to the escrow +
  relayed deploy-and-stake; exit needs an L1 passkey signature per action; position public on L1,
  not an L2 token; no subsidy. Rejected for privacy.
- **Approach 2, sUSDS portal.** Second deployment with sUSDS as underlying; zk-sUSDS notes; conversion
  escrows each way; every price-aware contract and the relayer need the share price. Rejected for the
  non-dollar-token complexity.
- **Approach 4, conversion executors (later).** Once withdraw-and-execute is merged, a conversion
  executor bound to the source portal converts and deposits into the target portal atomically: one
  relayed tx and one tip per conversion, no recovery path. Same shape the withdraw-and-execute work
  intends for swap-on-withdraw. Nothing else in the portal approach changes.

## Implications for the wallet UI (Harry's reading, to be verified by the analysis)

- The Earn balance is zk-sUSDS **shares** on a second token/deployment; the display value is
  shares × sUSDS share price (`convertToAssets`), in DAI/USD. Interest is the share price rising; no
  reward "rows" exist on chain unless the app books them.
- Stake is a **withdrawal + deposit** round trip, not an L2-internal transfer: it takes the same
  time and has the same pending phases as a withdrawal followed by a SIPA deposit sweep (proof,
  relayer withdrawal leg, relayer sweep leg, claim on L2). Same for exit to L2.
- Fees per stake/exit: withdrawal tip + FPC cut on the DAI side, SIPA fixed fee + FPC cut on the
  Sky side (all DAI). Caps apply on both portals (DAI bucket/tx caps and the Sky share caps).
- Failure/fallback states: relayer never picks up (self-submit), Sky paused (raw sUSDS settlement,
  self-submit with ETH), portal frozen (refund flows).
- The APY shown is Sky's savings rate (on-chain `ssr` on sUSDS), not a constant.
