# Generic asset offering: Option A work plan

Companion to [`generic-asset-offering.md`](generic-asset-offering.md) (Design A, PositionEscrow).
Version 2, 2026-11-03, adds Aave.

Design A adds each vault as a position bridge plus one escrow with a fixed pipeline: convert,
deposit, bridge. Sky Savings stays as it is. Aave fits the same design.

## Proposed shape: the escrow redeems on the way out

Both directions run through the same escrow.

- **Move in:** Main (DAI) → L2 withdraw + execute → PositionEscrow (convert, vault deposit) →
  ERC-4626 vault mints shares → position portal deposit → position L2 shares. Tip in DAI.
- **Move out:** position L2 withdraw with the plain executor → PositionEscrow (redeem, convert back)
  → vault burns shares → Main portal deposit → Main L2 DAI. Tip 1 in shares, tip 2 in DAI.

Notes:

- No relayer change for tip 1: the relayer already prices ERC-4626 shares of USD tokens.
- Illiquid exits wait safely: shares wait in the escrow; EscrowBase recovery covers them; a later
  retry completes the exit.
- Sky keeps its path: Sky exits still use SkyWithdrawalExecutor.

## Critical path to the first vault

`O2 → O5 → W5 → W7 → W8 → W11 → O7 → O9 → W18`. In parallel from day one: `W1, W2, W3, W4, W9`. W4
ships Sky through the registry on its own.

## Stage 0: decisions (D)

| ID  | Decision                                                                                                | Gates |
| --- | ------------------------------------------------------------------------------------------------------- | ----- |
| D1  | First vault: a Morpho USDS vault, a USDC vault, or Aave v3 waEthDAI (needs neither a conversion nor O3) | O3    |
| D2  | A held position stays visible, and the profile can mark it exit-only                                    | W3    |
| D3  | Where positions sit (Savings or Home), and whether they count in the headline total                     | W12   |
| D4  | The units the move sheet uses                                                                           | W13   |
| D5  | Yield source: share-price history (recommended: works for Morpho and Aave) or Morpho's API              | W15   |
| D6  | How a passkey-only user's recovered funds return to Main                                                | W14   |

## Units

O = Oxide unit (vendor/oxide repo), W = wallet unit (this repo). `After` lists dependencies. `crit`
= critical path.

### Stage 1: Foundations (both sides start in parallel; W4 ships alone)

| ID                         | Title                                   | Scope                                                                                                                                                                                                                        | After      | Done when                                                        |
| -------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------- |
| O1                         | Main-asset-agnostic escrow factory base | Lift the hard-coded DAI out of the factory base so a new escrow names its Main asset. Sky's deployed contracts stay as they are.                                                                                             | —          | Sky escrow tests pass unchanged against the new base.            |
| O2 (crit)                  | PositionEscrow and factory              | Stake: convert, vault deposit, deposit into the position portal. Unstake: redeem, convert back, deposit into Main. Conversions None and DaiUsds only, plus EscrowBase recovery. On the vault it calls only ERC-4626 methods. | O1         | Fork tests pass both ways, including a vault with no liquidity.  |
| O3 (only if D1 picks USDC) | PSM conversion                          | Add sellGem and a Psm conversion both ways, with PSM fees.                                                                                                                                                                   | O2, D1     | Fork tests pass with fees on.                                    |
| O4                         | fea-vault manifest feature              | The deployer emits `fea-vault-<id>` with roles `main` and `position` and the factory as its contract.                                                                                                                        | O2         | A sandbox deploy writes a feature the wallet can parse.          |
| W1                         | Parse vault features in core            | Core parses sky, vault and token features. A malformed vault bridge drops that bridge and does not fail the whole deployment.                                                                                                | —          | Unit tests cover a good and a malformed feature.                 |
| W2                         | Positions allowlist in config-client    | Each entry holds the feature id, bound vault and portal addresses, order, name, optional curator, risk text and an exit-only flag. Add sandbox, staging and prod profile documents.                                          | —          | Schema tests reject an entry with a missing address.             |
| W3                         | Positions registry in front-core        | Join the manifest and the allowlist. Report mismatches as config errors. Keep held balances visible per D2. Sky is the first kind.                                                                                           | W1, W2, D2 | Selector tests cover a match, a mismatch and an exit-only entry. |
| W4 (shippable)             | Show Sky through the registry           | Sky Savings reads its row from the registry instead of its own constants.                                                                                                                                                    | W3         | Sky looks and behaves the same.                                  |

### Stage 2: Oxide integration

| ID        | Title                    | Scope                                                                                                          | After  | Done when                                        |
| --------- | ------------------------ | -------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------ |
| O5 (crit) | Sandbox vault deployment | A mock ERC-4626 vault, its share bridge, the factory and the feature in the sandbox.                           | O2, O4 | `sandbox:up` brings it up with no manual steps.  |
| O6        | Relayer check            | Confirm the relayer prices share-token tips, then simulates and executes escrow operations in both directions. | O5     | A sandbox run executes a move in and a move out. |
| W5 (crit) | Repin Oxide              | Repin the vendor pin and expose the escrow artifacts through oxide-build.                                      | O5     | `pnpm graph:check` and `build:web-deps` pass.    |
| W6        | Sandbox profile entries  | sandbox-env brings up the vault deployment and writes its allowlist entry.                                     | W5, W2 | A fresh sandbox shows the vault row.             |

### Stage 3: Move logic

| ID         | Title                              | Scope                                                                                                                                                                                                                           | After               | Done when                                                                         |
| ---------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------- |
| W7 (crit)  | PositionEscrow client in sdk       | Address prediction, the L1 operation, simulation and both tips. Model it on `skySavings.ts`.                                                                                                                                    | W5                  | Sandbox tests predict the escrow address and simulate both directions.            |
| W8 (crit)  | Generic vault moves in front-core  | Build, quote and settle a vault move. The quote reads `maxDeposit` and `maxRedeem`. A full supply cap blocks a move in, and low liquidity warns of a delayed move out. Sky stays on its own code. The fee line shows both tips. | W7, W3              | Node tests cover build, quote, settle, a full cap and low liquidity.              |
| W9         | Delayed and needs-recovery states  | Split a slow move from one that needs recovery. A withdrawal the portal cannot settle (e.g. a paused Aave v3 wrapper) counts as delayed. Neither state shows as failed for new positions. Sky keeps its statuses.               | —                   | Selector tests cover each state, including a withdrawal the portal cannot settle. |
| W10        | Re-broadcast after max pending age | A runtime task re-broadcasts an operation the relayer dropped after its two-week max pending age.                                                                                                                               | W8                  | A test with a dropped operation re-broadcasts once.                               |
| W11 (crit) | Sandbox E2E suite                  | Move in, move out, and an illiquid exit that completes later.                                                                                                                                                                   | W6, W8, W9, W10, O6 | The suite passes in CI.                                                           |

### Stage 4: UI (screens wait on Stage 0 decisions, not on each other)

| ID  | Title                    | Scope                                                                                                                     | After  | Done when                                  |
| --- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------ |
| W12 | Position rows            | Show positions where D3 puts them.                                                                                        | W3, D3 | Screenshots at phone and desktop sizes.    |
| W13 | Move sheet               | Amounts in the units D4 picks, with a fee line per tip.                                                                   | W8, D4 | Screenshots of each fee case.              |
| W14 | Move detail and recovery | Detail for each state, and the recovery screen D6 decides.                                                                | W9, D6 | Screenshots of delayed and needs-recovery. |
| W15 | Yield display            | Show yield from the source D5 picks. Count only what accrues in the share price; leave rewards out of the displayed rate. | W3, D5 | The rate matches the source on staging.    |
| W16 | Risk text and consent    | Each position shows its risk text and asks for consent before the first move.                                             | W2     | Consent is stored per position.            |

### Stage 5: Launch

| ID         | Title                     | Scope                                                                                                                                                                                                                      | After   | Done when                              |
| ---------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | -------------------------------------- |
| O7 (crit)  | Audit                     | Audit the escrow and the conversions the first release uses. Nothing else.                                                                                                                                                 | O2      | Findings are closed.                   |
| O8         | Vault admission checklist | A named upgrade and pause authority with its delay, a curator timelock where the vault has a curator, yield that accrues in the share price, accepted oracles, instant exits when liquid, and a named owner who signs off. | —       | The first vault passes it.             |
| O9 (crit)  | Mainnet deployment        | Deploy the factory and the position bridge, and publish the feature.                                                                                                                                                       | O7, O8  | The prod manifest carries the feature. |
| W17        | Staging rollout           | Needs a test ERC-4626 vault on the staging chain.                                                                                                                                                                          | W11–W16 | A move in and out on staging.          |
| W18 (crit) | Prod profile entry        | Add the vault to the prod allowlist.                                                                                                                                                                                       | O9, W17 | The row shows on prod.                 |

### ETH release (nothing here blocks the first vault)

| ID  | Title                      | Scope                                                                                               | After         | Done when                                     |
| --- | -------------------------- | --------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------- |
| O10 | UniswapV3 conversion       | Minimum output comes from the live feed. The swap fails on pool-vs-feed divergence or a stale feed. | O2            | Fork tests cover divergence and a stale feed. |
| O11 | ETH pricing in the relayer | The oracle values any token without `asset()` at $1. Add an ETH price.                              | —             | A WETH tip is priced at the feed.             |
| O12 | WETH withdrawal subsidy    | Price it in ETH or leave it unfunded. The stock subsidy assumes $1 and would overpay about 3,000×.  | —             | The subsidy pays the right amount in a test.  |
| O13 | WETH bridge and swap audit | Deploy the WETH bridge and token feature. Audit the swap.                                           | O10, O11, O12 | Findings are closed.                          |
| W19 | Token kind                 | A token kind priced with the ETH/USD feed.                                                          | W3            | ETH shows a USD value.                        |
| W20 | Swap moves                 | Show the minimum received, and say the price is the one at execution.                               | W8, O10       | Node tests cover the quote.                   |
| W21 | ETH UI and E2E             | ETH rows, sheets and a sandbox suite.                                                               | W19, W20, O13 | The suite passes in CI.                       |

## Aave (second protocol, same escrow and bridge)

Aave's v3 wrappers (StataTokenV2: waEthDAI, waEthUSDS, waEthUSDC) and V4 Tokenization Spokes are
ERC-4626. Mainnet reads on 2026-11-03: waEthDAI needs no conversion, 3.29% supply rate, 13.0M
reserve liquidity, no registered rewards, zero wrapper TVL (not a first-depositor risk; shares are
priced from the pool's income index). waEthUSDS pays part of its yield as rewards that would accrue
to the portal unclaimed (fits poorly). V4 lists no DAI/USDS spoke, so it needs O3. aTokens rebase,
so they stay off the bridge. Simple Earn Vaults add a manager and a fee split; skip.

Each Aave vault repeats: one fork test, one deployment (factory, share bridge, manifest feature),
one allowlist entry with risk text, and a relayer payout-list entry if the hosted relayer sets that
list.

Changes for Aave already folded into the units above: O8 (named upgrade/pause authority instead of
"no upgradeable logic"; yield in share price), W2 (`curator` optional), D5 (share-price history
recommended), W8/W9 (quote reads `maxDeposit`/`maxRedeem`; a paused wrapper counts as delayed), W15
(rate leaves out rewards). A waWETH position waits for O11.

## Review-issue traceability

| Issue                                                           | Lands in                  |
| --------------------------------------------------------------- | ------------------------- |
| Where a vault exit redeems                                      | Exit leg (escrow redeems) |
| A WETH bridge needs ETH pricing for the relayer and the subsidy | O11 O12                   |
| Split delayed moves from needs-recovery; Sky statuses unchanged | W9                        |
| Bound waits by the relayer's two-week max pending age           | W10                       |
| Swap trigger is pool-vs-feed divergence or a stale feed         | O10 W20                   |
| Sky as a kind of its own                                        | W3 W4                     |
| Profile entries bind vault and portal addresses                 | W2                        |
| Held balances stay visible, plus exit-only                      | D2 W3                     |
| Placement and totals                                            | D3 W12                    |
| Move-sheet units                                                | D4 W13                    |
| Risk text and consent                                           | W16                       |
| Vault admission criteria                                        | O8                        |
| Ship only the conversions the first release uses                | O2 O7                     |
| ETH swaps can be sandwiched                                     | O10                       |
| Escrow recovery pays an L1 address                              | D6 W14                    |
| A malformed bridge fails the whole deployment                   | W1                        |

Three review fixes change only the design doc: the Design C recovery exit, the narrower objective,
and consistent use of "kind" and "conversion".
