/**
 * Moves a sandbox account's funds into a yield holding and back.
 *
 * Usage: pnpm --filter @obsidion/sandbox-env savings <command>
 *   list                                     holdings.json's yield holdings and whether each moves
 *   balance [--holding <name>]               the account's funds and yield holdings
 *   add --to <name> --amount <n>             moves the base's token into the holding
 *   withdraw --from <name> --amount <n|all>  moves the holding back to its base
 *   moves [--holding <name>]                 settles what it can, then lists the moves
 *   recover --from <name> --id <id> [--to-l1 <address>]
 *                                            takes a move back while its route reverts
 * A holding's name is its `holdings.json` tag.
 */
import { runCli } from "./commands.js"

runCli("savings")
