# Limits

This page covers which tokens zk.money accepts and how much you can move in each transaction.
[Fees](/docs/fees) and [Address screening](/docs/address-screening) have their own pages.

## Which tokens

You can deposit DAI, USDC or USDT, including for the deposit that claims your tag. Main Account
holds DAI, so USDC and USDT are swapped to DAI on the way in. Savings holds vault shares (see
[Savings](/docs/savings)), and Investments holds ETH as WETH (see [Investments](/docs/investments)).

ETH sent to a deposit address on Ethereum lands in Investments. You cannot deposit any other token.

A deposit address works on Ethereum only. A token sent to it on any other network does not reach
zk.money. To deposit from another network, choose **Deposit from another chain** on the Deposit
screen. See [How to deposit](/docs/deposit#how-to-deposit).

## How much you can move

Every deposit, every payment and every withdrawal must stay below $5,000. ETH in Investments
has its own cap instead: its portal credits at most 3 ETH per deposit and releases at most 3 ETH per
withdrawal. The cap is on each transaction, not on your balance. You can hold more than that, and
move it in separate transactions.

The wallet checks deposits, payments and withdrawals against the limit before you confirm, and stops
an amount over it before anything is signed.

Withdrawals and refunds from the previous zk.money version, on Aztec v5, keep that version's cap of
2,583 DAI or sUSDS (about $2,500) per transaction. The cap is hardcoded into the portal contracts.

Deposits of DAI, USDC and USDT also share one limit of $100,000 per day across all users. ETH
deposits share a separate limit of 60 ETH per day. Each limit is one bucket that its deposits draw
from, and it fills again as time passes. There is no daily reset, and no share reserved
for you. The deposit sheet shows the shared deposit capacity and whether your amount fits before you
send. Sending does not reserve capacity. If capacity runs out first, the deposit waits at the
deposit address until capacity refills, and your money is not lost. Try again later, or send the
funds back to an Ethereum address you control from your activity list.

The caps limit how much is at risk if both the Aztec Network and an Oxide enclave fail. See
[Services and risks](/docs/trust#attacks).

## Changing the limits

Each portal fixes its maximum per transaction and its deposit capacity when it is deployed, and
nothing can change them afterward. The $5,000 limit is set by the zk.money wallet, a little below
the portal's maximum.

Changing a limit means deploying a new portal contract, and you choose whether to move your money to
the new contract. The caps are expected to grow as the system spreads across more operators. There
is no set date for when the caps will be changed.
