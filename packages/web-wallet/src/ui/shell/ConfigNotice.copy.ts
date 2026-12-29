export default {
  dismiss: "Dismiss",
  settings: "Settings",
  reload: "Reload",
  forced:
    "This wallet is running on the configuration it shipped with (published {date}) because the shipped-configuration setting is on. zk.money may have moved to new addresses since. Confirm through a source you trust before you send money.",
  forcedExpired:
    "This wallet is running on the configuration it shipped with (published {date}, now past its expiry date) because the shipped-configuration setting is on. zk.money may have moved to new addresses since. Confirm through a source you trust before you send money.",
  unreachable:
    "zk.money's configuration service could not be reached, so this wallet is running on the configuration it shipped with (published {date}). That configuration may be outdated and some actions may fail. Reload to try again before you send money.",
  custom:
    "This wallet is using contract addresses from {url} instead of zk.money's own. Anything you send goes to the contracts listed at that URL. Clear it in Settings unless you are certain you trust it.",
} as const
