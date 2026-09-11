# Exact-output settlement

Status: proposal, building in-tree. Contracts and tests live at [`packages/contracts/l1/`](../../packages/contracts/l1/) with a `foundry.toml`, `pnpm build:l1` / `pnpm test:l1` and a deploy script; nothing is deployed (see [Toolchain](#toolchain)). The invoice-scanner's bank route funds the other shape today, a plain L2->L1 withdrawal when the funding token already is the transfer's source token; this escrow is the shape for when it is not, and `packages/backend/invoice-scanner/src/pay/settlementEscrow.ts` encodes its terms behind `INVOICE_SCANNER_SETTLEMENT_ESCROW_FACTORY`.

## The invoice

One invoice, verified end to end against the live mailbox: `nordwind.example`, DKIM pass with `d=` aligned to the From domain, "Invoice NW-2026-0142", USD 312.40, classified out of the signed body. The figure is **parsed, not proven**. Everything below exists to pay it.

At 6 decimals the payee must receive `312400000` units of USDC. Not `281100000`. An invoice for 312.40 settled at 281.10 is an unpaid invoice with a balance, and the payee's accounts receivable says so.

## Why the shipped swap cannot do it

`vendor/oxide/l1-contracts/src/periphery/swap_on_withdraw_feature/SwapEscrow.sol` is the closest existing thing, and it is exact-**input**: every route encodes `V3_SWAP_EXACT_IN` with `amountOutMinimum = 0`. It fixes the currency the recipient receives, never the amount. That is right for its job (a user swapping a withdrawal into a stablecoin, who is happy with whatever the pool gives) and wrong for ours.

So this is a new contract of ours, imitating oxide's **shape** and touching none of its files: an ERC-1167 clone at a counterfactual CREATE2 address whose immutable args commit to the terms, so funds at that address can only move on those terms. Same idea, inverted swap direction, plus a refund leg oxide has no need for.

## The router, and the exact-output call

**Uniswap UniversalRouter**, at `0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af` on mainnet: the same deployment `FPCFunderDAI.sol` and `DeploySwapOnWithdraw.s.sol` already pin, reached through the `@uniswap/universal-router` package the repo already resolves.

**Exact-output is supported.** Verified in the pinned sources rather than from memory:

- `libraries/Commands.sol` defines `V3_SWAP_EXACT_OUT = 0x01` alongside the `0x00` exact-in oxide uses, and `SWEEP = 0x04`.
- `base/Dispatcher.sol` decodes that command as `(address recipient, uint256 amountOut, uint256 amountInMax, bytes path, bool payerIsUser)` and dispatches to `v3SwapExactOutput`.
- `modules/uniswap/v3/V3SwapRouter.sol` enforces **both** bounds itself: `V3TooMuchRequested` if the input needed exceeds `amountInMaximum`, and `V3InvalidAmountOut` if `amountOutReceived != amountOut`. Exactness is the router's invariant, not something we check after the fact.
- `payerIsUser = false` resolves the payer to the router, and `Permit2Payments.payOrPermit2Transfer` falls through to a plain `pay()` from the router's own balance. So the fund-the-router-by-direct-transfer pattern oxide uses for exact-in works unchanged for exact-out.

The call the escrow makes:

```solidity
commands = abi.encodePacked(uint8(Commands.V3_SWAP_EXACT_OUT), uint8(Commands.SWEEP));
inputs[0] = abi.encode(payee, exactOutput, maxInput, path, /* payerIsUser */ false);
inputs[1] = abi.encode(address(INPUT_TOKEN), ActionConstants.MSG_SENDER, /* amountMinimum */ uint256(0));
UNISWAP_UNIVERSAL_ROUTER.execute(commands, inputs, deadline);
```

For the Nordwind invoice, funded in DAI and settled in USDC through the DAI/USDC 0.01% pool oxide's own route research pins:

```
path        = abi.encodePacked(USDC, uint24(100), DAI)   // output token first
exactOutput = 312400000                                   // USDC base units
maxInput    = 315524000000000000000                       // 312.40 DAI + 100 bps
```

Two details that are easy to get backwards and are both covered by tests:

- **v3 exact-output paths run output token first.** `V3SwapRouter._swap` computes `zeroForOne = isExactIn ? tokenIn < tokenOut : tokenOut < tokenIn` against `decodeFirstPool()`, and its callback comments that "because exact output swaps are executed in reverse order, tokenOut is actually tokenIn". Encode `(outputToken, fee, inputToken)`.
- **The leftover input sits at the router**, not at the escrow, because the escrow funds the router up front with the full `maxInput`. `SWEEP` with the `ActionConstants.MSG_SENDER` sentinel (`address(1)`, mapped by `Dispatcher.map()` to `msgSender()`, which is the escrow) pulls it back before the router call returns. The escrow then forwards its whole input balance to `refundTo`, so the post-settlement invariant is simply *the escrow holds zero input*, enforced by our code rather than the router's.

## The terms are the address

`SettlementEscrow.Terms`, ABI tuple `(address,address,uint256,uint256,address,uint64,uint256,bytes32)`:

| field | source | why it is in the address |
| --- | --- | --- |
| `payee` | claim lane | a sweep cannot be redirected to someone else |
| `outputToken` | `SettlementQuote.outputToken` | the payee cannot be paid in a token they did not agree to |
| `exactOutput` | `SettlementQuote.exactOutput` | the invoiced total, to the unit |
| `maxInput` | `SettlementQuote.maxInput` | the payer's whole exposure, fixed before funding |
| `refundTo` | `SettlementQuote.refundTo` | the unspent input has exactly one destination |
| `deadline` | `SettlementQuote.deadline` | the price the payer authorised has an expiry |
| `relayerTip` | intent config | what a third party may take for finishing the job |
| `commitment` | `PaymentCommitment.commitment` | see below |

`SettlementQuote` maps onto this one to one, which is the point of that type. `commitment` does two jobs at once: it is the nonce (two invoices that happen to price identically still land at different addresses) and it is the link from an L1 transaction back to the intent. It is safe to publish because it is salted, so the `SettlementSettled` event discloses neither `nordwind.example` nor `312.40`.

The route is deliberately **not** in `Terms`. It does not need to be, because the router enforces `exactOutput` and `maxInput` whatever path is taken, so the payer's worst case is bounded by `maxInput` regardless. Pinning it in the implementation instead removes the last scrap of caller discretion (a caller cannot route through a pool they control to harvest the buffer), and since the implementation address is in the clone's CREATE2 preimage, the address still binds the route. Adding an output token is a new implementation and therefore a new factory, never a repointing of escrows that already exist.

Nothing in the contract knows whether the figure was parsed or proven, and no field is named `proven`. The evidence tier is a hashed field of `commitment`, decided before an escrow exists. The L1 leg settles what it is told to settle.

## Who calls it, and what pays for it

`SettlementEscrowFactory.settle(terms)` is permissionless, like oxide's `deploy`. Whoever calls pays L1 gas and takes `relayerTip` out of the input token. Three callers, in descending order of how often we expect them:

1. **Our operator EOA**, with `relayerTip = 0`. The scanner watches the escrow address, and once it is funded it submits `settle`. The operator absorbs the gas the same way `account-service` already absorbs gas for gasless tag claims. This is the v1 path.
2. **Anyone**, with `relayerTip > 0`. The payer funds `maxInput + relayerTip` and a third party is paid to finish a settlement our infrastructure did not. Set the tip to zero and this collapses into case 1 at no cost.
3. **The payer**, always. This is the escape hatch that matters: settlement never depends on us being alive.

Measured cost of a full settle against the mock router: ~343k gas, of which the clone deploy is a one-off. The mock replaces a real pool swap with arithmetic, so treat that as a floor and budget a single-hop v3 swap on top.

Unlike oxide's factory, `settle` **reverts** on an unfunded escrow rather than no-oping. Oxide's no-op is load-bearing for its relayer's unprofitable-deferral loop; we are not driving this from that relayer, and a caller learning immediately that the money has not arrived is worth more than a silent return that an observer could mistake for a paid invoice.

## When the market moves past `maxInput`

`settle` reverts inside the router with `V3TooMuchRequested`, and **nothing is written**. Not a failed state, not a latched flag, not even a deployed clone: the whole transaction reverts, so the escrow keeps its balance and stays as it was. The test asserts exactly this, then moves the price back and settles the same escrow successfully.

So the escrow simply waits, and the wait is bounded by `deadline`. At the deadline `settle` closes and `refund` opens, and the payer's money comes home. The market moving is not a stuck state, it is the absence of one.

Sizing `deadline` is the real decision here, and it belongs to the lane that builds the quote:

- It must comfortably cover the funding leg plus a settlement window. Input arriving **after** the deadline can only be refunded, never settled. Hours, not minutes.
- `settle` and `refund` windows are disjoint on purpose. Letting `settle` run indefinitely as long as it fits under `maxInput` would write a free option on the payer's buffer: a searcher waits for the input token to depreciate, then settles and keeps the difference. Bounded by the buffer, but it is the payer's money.
- The accepted cost of that choice: a missed deadline means re-quoting, and new terms mean a new address, so the funds must round-trip through the payer. This is why the deadline is generous rather than tight.

## The swap reverting, and why nothing is strandable

Every way the swap can fail behaves identically, because they all revert the whole transaction and write nothing:

- the price moved past `maxInput` (`V3TooMuchRequested`)
- the pool is dead or too thin to fill the output
- the output token refuses the payee. **USDC has a blocklist and the payee address comes from the claim lane**, so this one is not hypothetical
- the escrow is underfunded, which the escrow itself rejects before touching the router

In all of them the money stays at the escrow, and the invariant that matters is:

> At every instant, at least one of `settle` and `refund` is callable, and `refund` sends to an address fixed in the escrow's own CREATE2 preimage.

| escrow state | `settle` | `refund` |
| --- | --- | --- |
| unsettled, before deadline | open (may revert on price) | payer only |
| unsettled, after deadline | closed | open to anyone |
| settled | closed | open to anyone |

Supporting details, each with a test:

- `refund` is **idempotent**, so input arriving after settlement is refundable rather than stuck.
- The refund tip is capped at the balance, so a dust-funded escrow still empties instead of reverting on an over-large tip.
- The payer pays no tip to move their own money, and may reclaim before the deadline. It is their money and the payee has no claim on it until the swap runs.
- Settlement happens **once**. Exact output means a second run would pay the invoice twice, so a `settled` flag is set before the external calls, which also closes reentrancy through an output token with transfer hooks.
- `rescue(token)` returns any token other than the input token to `refundTo`. The output token is paid straight to the payee and never rests at the escrow, so anything else arriving is a misdirected transfer with no other way out.

**The one residual.** The escrow has no `receive()`, so ordinary ETH transfers to it revert, but ETH force-fed by `SELFDESTRUCT` or by naming the escrow as a block coinbase is unreachable. It costs the sender more than it strands, and adding an ETH sweep would mean adding a payable surface to a contract that has no reason to hold ETH. Documented, not fixed.

## Toolchain

`packages/contracts/l1/` is the first Solidity of our own in this repo; `packages/contracts/` is otherwise the Noir package. Of the four pieces below, the first three are in place and the deploy has not run:

1. `packages/contracts/l1/foundry.toml` clones the vendor pin's compiler settings so our bytecode and oxide's agree: `solc = "0.8.30"`, `evm_version = 'osaka'`, `optimizer = true`, `optimizer_runs = 1`, `auto_detect_remappings = false`, and the `[fmt]` block (120 columns, 2-space tabs) these sources are formatted to.
2. Dependencies (OpenZeppelin 5.x for `Clones`, `IERC20`, `SafeERC20`; `@uniswap/universal-router`; `@uniswap/v4-periphery`; `@uniswap/v4-core`; `forge-std` for the tests) are remapped into `vendor/oxide/l1-contracts/node_modules/`, which that package's own install populates. Self-contained pnpm deps would change the shared lockfile and pin versions the vendor pin already fixes; the cost is that `forge build` needs the vendor install first, which `scripts/dev-env/sandbox-up.sh` does. Only `libraries/Commands.sol` and `libraries/ActionConstants.sol` are needed at compile time, both tiny and stable.
3. `pnpm build:l1` / `pnpm test:l1` on `packages/contracts` shell out to `forge`. There is no `forge` step in CI yet; CI skips draft PRs by design, so it would only run once a PR is marked ready.
4. `script/DeploySettlementEscrowFactory.s.sol` pins the constructor arguments (`DAI`, `USDC`, the UniversalRouter address) and has not been run. The factory address it prints lives in the invoice-scanner's environment as `INVOICE_SCANNER_SETTLEMENT_ESCROW_FACTORY`, the way oxide keeps its `SwapEscrowFactory` out of the env manifest; the config profile in `config-service` is the natural home once there is a second consumer.

`test/SettlementEscrowTerms.t.sol` pins the `abi.encode(Terms)` bytes by hash, and the invoice-scanner's `test/settlementEscrow.test.ts` holds the same hash over its own encoding, so a drift between the two fails on both sides.

## Seams this leaves open for other lanes

- **`TokenRef.address` is documented as an L2 token address**, and `Terms` needs L1 addresses. Somebody owns that mapping. It is not the escrow, which takes L1 addresses and asks no questions.
- **How the escrow gets funded.** The counterfactual address is just an address; a plain L1 transfer works, and so does an L2 withdrawal targeting it in oxide's own style. The escrow does not care, which is why `deadline` has to be sized for the slowest funding leg anyone intends to use.
- **Who the `payee` address is.** The claim path is the shipped email-locked paylink, so the address that receives the exact output is whatever that flow resolves `billing@nordwind.example` to. If it turns out to be a portal deposit rather than a plain L1 recipient, the escrow needs a delivery step after the swap instead of paying the router's output straight out, which is an additive change to `_swapExactOutput` and to `Terms`.
