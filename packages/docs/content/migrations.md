# Migrations

A migration moves zk.money balances to new [Oxide portals](/docs/glossary#oxide-portal), the contracts on Ethereum that hold the money behind every balance. This page covers the two kinds of migration, what users do in each and what happens to their money.

## Two kinds of migration

- An inter-rollup migration moves balances from the Oxide portals of an old Aztec Network rollup to new portals on a new rollup.
- An intra-rollup migration moves balances from old Oxide portals to new portals on the same Aztec Network rollup.

A rollup is one chain of the [Aztec Network](/docs/glossary#aztec-network), and each Oxide portal serves one rollup.

## When an inter-rollup migration happens

An inter-rollup migration starts when the Aztec Network moves to a new rollup. Once the Aztec Network's registry names the new rollup, anyone can [freeze](/docs/glossary#freeze) a portal of the old one. A freeze is permanent. The frozen portal takes no more deposits and keeps a record of the old rollup's last proven state.

Money leaves a frozen portal through refunds that prove against that record, so refunds keep working after the old rollup stops. zk.money stays self-custodial throughout. Each refund needs:

- A signature from the user's own keys. It fixes where the money goes, so the [relayer](/docs/glossary#oxide-relayer) that sends the refund cannot redirect it.
- A signature from an [Oxide enclave](/docs/glossary#enclave).
- Data from the old chain. Aztec Labs runs an archive node of the old rollup for about one month after the Aztec Network replaces it. After that, a snapshot of the old chain stays on Arweave, with the software that serves it. See [Funds on the old network](/docs/desktop#old-network).

The zk.money v5 portals froze on 26 October 2026. zk.money v6 runs on the new rollup.

## Upgrade to zk.money v6

Until a v5 account upgrades, every action on v6 except withdrawing v5 money waits for the upgrade. While the account still holds money on v5, the wallet opens on "Upgrade to keep using zk.money" in place of Home.

1. Sign in with the passkey.
2. Select **Upgrade now**.
3. Select **Confirm with passkey** and approve the prompt.
4. For each further approval, select **Use passkey** and approve the prompt.

Closing zk.money before it shows "Safe to close the app" stops the upgrade.

5. Keep zk.money open until it shows "Safe to close the app".

The wallet asks for one approval to update the account and one for each batch of the balance. A batch moves at most the old portal's cap on each transaction (see [Limits](/docs/limits)), so a larger balance needs several approvals. If the upgrade stops, open zk.money again and follow the screen to resume it.

## What the upgrade moves and costs

Money:

- Each token moves to the new portal for the same token, with no conversion. Main Account money stays in the Main Account, and Savings stays in Savings.
- Money in open v5 paylinks goes back to the balance of the user who made them.
- A deposit whose Ethereum block is not final yet waits, and the wallet offers to move it later.
- Amounts too small for a batch stay on v5.

Account:

- The [tag](/docs/glossary#tag) stays the same, and the upgrade points it at the user's v6 account. Until the upgrade, other users cannot pay the tag.
- The account gets a new address on v6.
- The same passkey signs in and approves the upgrade. A [backup passkey](/docs/passkeys#backup-passkeys) can be added once the upgrade finishes.
- Contacts saved in the same browser come over with their tags. A contact who has not upgraded cannot be paid until they do.

The upgrade is free. The account update pays no fee, and a migration subsidy contract pays the relayer that sends each batch to Ethereum. Each batch arrives in full. The subsidy's owner can withdraw its funds, and the wallet sends a batch only while the subsidy pays the relayer.

Each batch is a public Ethereum transaction that shows the amount it moves. A relayer sends it, not an Ethereum address of the user. See [Privacy](/docs/privacy).

## Withdraw instead, or do nothing

**Withdraw funds instead** on the upgrade screen sends the v5 money to an Ethereum address the user names, in place of moving it to v6. It works before the upgrade. There are two ways to send each refund:

- **Privately, pay with zk.money**: a relayer sends it and takes a fixed fee from the amount.
- **Publicly, pay with your wallet**: the user's Ethereum wallet sends it and pays the network fee in ETH, so it shows in that wallet's history.

For every route out of zk.money, see [Exiting zk.money](/docs/exit).

A user who does nothing keeps their money in the frozen v5 portals. No contract sets a deadline to move it. The wallet offers the upgrade each time it opens, and v6 stays closed to the account until it upgrades.

## Intra-rollup migration

An intra-rollup migration happens when the Oxide enclave, portal or token code changes while the Aztec Network keeps the same rollup. The change needs new portals, which sit on that rollup beside the old ones. New deposits go to the new portals.

The old portals do not freeze, because a portal freezes only when its rollup is replaced. Money leaves them through ordinary withdrawals. The account keeps its address and its tag.

Intra-rollup migration is not live, and users have nothing to do. zk.money v6 runs on a single set of portals, and the wallet's upgrade moves money only out of frozen portals.
