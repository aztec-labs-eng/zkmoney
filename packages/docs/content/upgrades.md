# Upgrades

zk.money v5 closed on October 26, 2026. If you had money in v5, upgrade your account to move it to v6. The wallet shows each step, and the upgrade is free.

## Upgrade to zk.money v6

If you have money on v5, the wallet opens on "Upgrade to keep using zk.money".

1. Sign in with your passkey.
2. Select **Upgrade now**.
3. Select **Confirm with passkey** and approve the prompt.
4. For each further approval, select **Use passkey** and approve the prompt.
5. Keep zk.money open until you see "Upgrade complete".

A larger balance moves in several batches, so you may approve more than once. If the upgrade stops, open zk.money again and select **Restart upgrade**.

## What the upgrade moves and costs

Your money:

- Each token moves to its counterpart on the new rollup.
- Money in your open v5 paylinks comes back to your balance.
- A deposit whose Ethereum block is not final yet waits, and the wallet offers to move it later.
- Amounts too small for a batch stay on v5.

Your account:

- Your [tag](/docs/glossary#tag) stays the same, and the upgrade points it at your v6 account. Until you upgrade, other users cannot pay your tag.
- Your account gets a new address on v6.
- The same passkey signs in and approves the upgrade. You can add a [backup passkey](/docs/passkeys#backup-passkeys) once the upgrade finishes.

The upgrade is free. The account update has no fee, and the [fee-paying contract](/docs/glossary#fee-paying-contract) pays the relayer that sends each batch to Ethereum. Each batch is a public Ethereum transaction that shows the amount it moves. See [Privacy](/docs/privacy).

## Withdraw instead, or do nothing

To take your v5 money out instead of upgrading, select **Withdraw funds instead** on the upgrade screen and enter an Ethereum address. You choose how each refund is sent:

- **Privately, pay with zk.money.** A relayer sends it, and the fee-paying contract pays the relayer. The whole amount arrives.
- **Publicly, pay with your wallet.** Your Ethereum wallet sends it and pays the network fee in ETH, so it shows in that wallet's history.

If you do nothing, your money stays in the frozen v5 portals. No contract sets a deadline to move it. The wallet offers the upgrade each time it opens, and v6 stays closed to your account until you upgrade. For every route out of zk.money, see [Exiting zk.money](/docs/exit).

## How upgrades work

An upgrade moves balances to new [Oxide portals](/docs/glossary#oxide-portal). Each portal serves one rollup, which is one chain of the [Aztec Network](/docs/glossary#aztec-network). There are two kinds of upgrade:

- An inter-rollup upgrade moves balances from the portals of an old rollup to new portals on a new rollup. The move to v6 is this kind.
- An intra-rollup upgrade moves balances from old portals to new portals on the same rollup.

An inter-rollup upgrade starts when the Aztec Network moves to a new rollup. Once the Aztec Network's registry names the new rollup, anyone can [freeze](/docs/glossary#freeze) a portal of the old one. A freeze is permanent. The frozen portal takes no more deposits and keeps a record of the old rollup's last proven state.

Money leaves a frozen portal through refunds that prove against that record, so refunds keep working after the old rollup stops. zk.money stays non-custodial throughout. Each refund needs:

- A signature from your own keys. It fixes where the money goes, so the [relayer](/docs/glossary#relayer) that sends the refund cannot redirect it.
- A signature from an [Oxide enclave](/docs/glossary#enclave).
- Data from the old chain, which an archive node of the old rollup serves. A snapshot of the old chain and its recovery client stay on Arweave, so anyone can run one. See [Access money on the old network](/docs/desktop#old-network).

An intra-rollup upgrade happens when the Oxide enclave, portal or token code changes while the Aztec Network keeps the same rollup. New portals sit beside the old ones on that rollup, and new deposits go to the new portals. The old portals do not freeze, so money leaves them through ordinary withdrawals, and your account keeps its address and tag. No intra-rollup upgrade has happened yet, so there is nothing to do.
