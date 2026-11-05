/**
 * Moves a sandbox account's funds into a spot holding and back, and sends a spot holding on.
 *
 * Usage: pnpm --filter @obsidion/sandbox-env invest <command>
 *   list                                     holdings.json's spot holdings and whether each moves
 *   balance [--holding <name>]               the account's funds and spot holdings
 *   add --to <name> --amount <n>             moves the base's token into the holding
 *   withdraw --from <name> --amount <n|all> [--to-l1 <address>]
 *                                            moves the holding back to its base, or with --to-l1
 *                                            the wrapped native token to an L1 address as ETH
 *   send --from <name> --amount <n|all> [--as <name>] (--to-l1 <address> | --to-user <tag|SIPA>)
 *                                            pays it to L1, swapped into --as's token; wrapped ETH
 *                                            reaches --to-l1 as ETH
 *   moves [--holding <name>]                 settles what it can, then lists the moves
 *   recover --from <name> --id <id> [--to-l1 <address>]
 *                                            takes a move back while its route reverts
 * A holding's name is its `holdings.json` tag.
 */
import { runCli } from "./commands.js"

runCli("invest")
