/**
 * The sandbox account and every holding: the commands `savings` and `invest` share.
 *
 * Usage: pnpm --filter @obsidion/sandbox-env holdings <command>
 *   list                                     every holdings.json entry and whether each moves
 *   account create [--replace]               the account the other commands use
 *   account fund --amount <n>                deposits sandbox DAI to it
 *   account fund --to <name> --amount <n>    wraps ETH into the wrapped native token's holding
 *   account fund --to-sipa <tag|SIPA> --amount <n>
 *                                            funds another user's SIPA with sandbox DAI
 *   balance [--holding <name>]               its funds and every holding
 *   moves [--holding <name>]                 settles what it can, then lists every move
 *   sipa-send --to <tag|SIPA> --asset <name> --amount <n>
 *                                            pays a SIPA a spot holding's token from the fork's
 *                                            dev account (WETH wrapped from its ETH), then waits
 *                                            for the sweep
 *   sipa-rows                                adds the forwarding-table rows spot holdings lack
 *   add-bridge --holding <name>              says what a holding without a bridge needs
 * A holding's name is its `holdings.json` tag.
 */
import { runCli } from "./commands.js"

runCli("holdings")
