# Backup bell plans

The bell's entries for a backup add and for funds left at the account's earlier address, each at 402×879 and 1280×832.

- `bell.json`: Home during an add, with no card, then the add's entry on its step, while the funds move, and once protected. `?backupFixture=<name>` picks the saved attempt from `fixtures/backup-passkey.ts`.
- `previousMove.json`: the earlier address's entry while a move runs, with funds left, and once moved, and the tap that opens Settings › Account history. `?previousFixture=<moving|left|moved>` picks the history from `fixtures/account-history.ts`.

```sh
pnpm ui:capture --plan scripts/ui-capture/plans/backup-bell/<plan>.json --output-dir "$OUT/<plan>"
```
