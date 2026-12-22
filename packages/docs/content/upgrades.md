# Upgrades

When zk.money upgrades, your balance moves to new [Oxide portals](/docs/glossary#oxide-portal). Some upgrades ask you to approve the move in the wallet. This page covers the two kinds of upgrade, what you do in each and what happens to your money.

## Two kinds of upgrade

- An inter-rollup upgrade moves balances from the Oxide portals of an old Aztec Network rollup to new portals on a new rollup.
- An intra-rollup upgrade moves balances from old Oxide portals to new portals on the same Aztec Network rollup.

A rollup is one chain of the [Aztec Network](/docs/glossary#aztec-network), and each Oxide portal serves one rollup.

## When an inter-rollup upgrade happens

An inter-rollup upgrade starts when the Aztec Network moves to a new rollup. Once the Aztec Network's registry names the new rollup, anyone can [freeze](/docs/glossary#freeze) a portal of the old one. A freeze is permanent. The frozen portal takes no more deposits and keeps a record of the old rollup's last proven state.

Money leaves a frozen portal through refunds that prove against that record, so refunds keep working after the old rollup stops. zk.money stays non-custodial throughout. Each refund needs:

- A signature from your own keys. It fixes where the money goes, so the [relayer](/docs/glossary#oxide-relayer) that sends the refund cannot redirect it.
- A signature from an [Oxide enclave](/docs/glossary#enclave).
- Data from the old chain, which an archive node of the old rollup serves. A snapshot of the old chain and its recovery client stay on Arweave, so anyone can run one. See [Access money on the old network](/docs/desktop#old-network).

The zk.money v5 portals froze on October 26, 2026. zk.money v6 runs on the new rollup.

## Upgrade to zk.money v6

Until a v5 account upgrades, every action on v6 except withdrawing v5 money waits for the upgrade. While the account still holds money on v5, the wallet opens on "Upgrade to keep using zk.money" in place of Home. Closing zk.money before it shows "Upgrade complete" stops the upgrade.

1. Sign in with the passkey.
2. Select **Upgrade now**.
3. Select **Confirm with passkey** and approve the prompt.
4. For each further approval, select **Use passkey** and approve the prompt.
5. Keep zk.money open until it shows "Upgrade complete".

The wallet asks for one approval to update the account and one for each batch of the balance. Batches that return money from open paylinks ask for none. A batch moves at most the old portal's cap on each transaction (see [Limits](/docs/limits)), so a larger balance can need several approvals. If the upgrade stops, open zk.money again and select **Restart upgrade**.

## What the upgrade moves and costs

For money, the upgrade does the following:

- Each token moves to its counterpart on the new rollup.
- Money in your open v5 paylinks goes back to your balance.
- A deposit whose Ethereum block is not final yet waits, and the wallet offers to move it later.
- Amounts too small for a batch stay on v5.

For the account, the upgrade does the following:

- The [tag](/docs/glossary#tag) stays the same, and the upgrade points it at your v6 account. Until the upgrade, other users cannot pay the tag.
- The account gets a new address on v6.
- The same passkey signs in and approves the upgrade. A [backup passkey](/docs/passkeys#backup-passkeys) can be added once the upgrade finishes.

The upgrade is free. The account update pays no fee, and a migration subsidy contract pays the relayer that sends each batch to Ethereum.

Each batch is a public Ethereum transaction that shows the amount it migrates. See [Privacy](/docs/privacy).

## Withdraw instead, or do nothing

**Withdraw funds instead** on the upgrade screen sends the v5 money to an Ethereum address you name, in place of moving it to v6. It works before the upgrade. There are two ways to send each refund:

- **Privately, pay with zk.money**: a relayer sends it and takes a fixed fee from the amount.
- **Publicly, pay with your wallet**: your Ethereum wallet sends it and pays the network fee in ETH, so it shows in that wallet's history.

For every route out of zk.money, see [Exiting zk.money](/docs/exit).

If you do nothing, your money stays in the frozen v5 portals. No contract sets a deadline to move it. The wallet offers the upgrade each time it opens, and v6 stays closed to the account until it upgrades.

## Intra-rollup upgrade

An intra-rollup upgrade happens when the Oxide enclave, portal or token code changes while the Aztec Network keeps the same rollup. The change needs new portals, which sit on that rollup beside the old ones. New deposits go to the new portals.

The old portals do not freeze, because a portal freezes only when its rollup is replaced. Money leaves them through ordinary withdrawals. The account keeps its address and its tag.

Intra-rollup upgrades are not live, so you have nothing to do. zk.money v6 runs on one set of portals, and the wallet's upgrade moves money only out of frozen portals.
