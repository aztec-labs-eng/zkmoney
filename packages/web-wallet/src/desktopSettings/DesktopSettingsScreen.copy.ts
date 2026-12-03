export default {
  notHttp: "Enter a full http(s) URL.",
  wrongShape:
    "Enter a profile address of the form https://<host>/profiles/<generation>/<current or x.y.z>.json.",
  envOverrides: "The {name} environment variable is set and overrides whatever is saved here.",
  problems: {
    unreadable: "The saved settings could not be read ({message}). Saving this page replaces them.",
    env: "The {name} environment variable holds an invalid value and was ignored: {message}.",
    invalid: "A saved setting is invalid and was ignored: {message}. Saving this page replaces it.",
  },
  probe: {
    ignored: {
      overridden:
        "The configuration URL you set did not provide a usable configuration when the app started ({detail}). It is being ignored while {shipped} is on, and the wallet is running on the shipped copy.",
      service:
        "zk.money's configuration service did not provide a usable configuration when the app started ({detail}). It is being ignored while {shipped} is on, and the wallet is running on the shipped copy.",
    },
    overriddenRejected:
      "The configuration URL you set did not provide a usable configuration when the app started ({detail}), so the wallet cannot start. Correct or clear the URL below and relaunch.",
    serviceRejected:
      "zk.money's configuration service did not provide a usable configuration when the app started ({detail}), so the wallet cannot start. First check for a newer release of zk.money Desktop: this is what an out-of-date app sees once zk.money has moved on. If there is none because zk.money has shut down, turn on {shipped} below and relaunch.",
    noFallback: {
      overridden:
        "The configuration URL you set could not be reached when the app started ({detail}), and this build carries no shipped configuration to fall back on. The wallet cannot start until it answers.",
      service:
        "zk.money's configuration service could not be reached when the app started ({detail}), and this build carries no shipped configuration to fall back on. The wallet cannot start until it answers.",
    },
    expired: {
      overridden:
        "The configuration URL you set could not be reached when the app started ({detail}), and the shipped copy has expired, so the wallet cannot start on its own. Check for a newer release of zk.money Desktop.",
      service:
        "zk.money's configuration service could not be reached when the app started ({detail}), and the shipped copy has expired, so the wallet cannot start on its own. Check for a newer release of zk.money Desktop.",
    },
    answered: {
      overridden:
        "The configuration URL you set answered normally when the app started. Turn {shipped} off and relaunch to go back to it.",
      service:
        "zk.money's configuration service answered normally when the app started. Turn {shipped} off and relaunch to go back to it.",
    },
  },
  title: "zk.money Desktop — endpoint settings",
  missing: "Open this page from the zk.money Desktop menu: Endpoint Settings….",
  status: {
    changed: {
      configSaved:
        "The configuration was saved, but the endpoints were not: another window changed them. Reopen this page to review them.",
      alone:
        "The endpoints were not: another window changed them. Reopen this page to review them.",
    },
    unconfirmed: {
      configSaved:
        "The configuration was saved, but the endpoints could not be confirmed saved. Reopen this page to check them.",
      alone: "The endpoints could not be confirmed saved. Reopen this page to check them.",
    },
    notSaved:
      "The configuration may not have been saved and the endpoints were not. Reopen this page to check.",
    relaunchFailed:
      "Your settings are saved, but the relaunch may not have started. Press the button again, or restart zk.money Desktop.",
    alreadyRelaunching:
      "Your settings are saved. The wallet is already relaunching; restart zk.money Desktop if nothing happens.",
    relaunching:
      "Relaunching… This window closes with the wallet. Restart zk.money Desktop if nothing happens.",
  },
  intro:
    "Settings apply to this computer only and survive app updates. Leave a field blank to use the value built into the app.",
  contracts: {
    title: "Contract configuration",
    hint: "The configuration is the list of contracts the wallet sends funds to. The app fetches it from zk.money each time it starts, unless it's overridden by the settings below.",
  },
  table: {
    built: "Bundle built",
    unknown: "unknown",
    shipped: "Shipped configuration",
    baked: "version {version}, published {published}",
    bakedExpires: "version {version}, published {published}, expires {expires}",
    noneShipped: "none in this build",
    inUse: "Configuration in use",
    shippedInUse: "shipped configuration",
    override: "{url} (your override)",
  },
  url: {
    label: "Configuration URL",
    defaultPlaceholder: "{url} (default)",
    placeholder: "Leave blank to use zk.money's own address",
    ignored:
      "Ignored while {shipped} is on, because that setting starts the wallet without fetching anything.",
    hint: "Where the app fetches that list, of the form https://<host>/profiles/<generation>/current.json. Leave it blank to use zk.money's. Set a URL here only once zk.money's own is gone for good and someone you trust publishes a replacement.",
    danger: {
      lead: "Only use a URL you are sure of.",
      body: "The document at that URL decides which contracts the wallet sends funds to, so one written by an attacker points the wallet at contracts the attacker controls, and funds sent to them are gone.",
      never:
        "Never use a URL a stranger sent you, and treat a message saying the wallet is broken and offering a URL as an attack. If zk.money is simply down, you do not need this field: the app falls back to its shipped copy on its own.",
    },
  },
  shipped: {
    title: "Shipped configuration",
    hint: "Every release carries a copy of zk.money's configuration as it was when that release was built. The app falls back to that copy on its own whenever zk.money cannot be reached.",
    toggle: "Use the shipped copy, whatever the live service says",
    onlyWhen:
      "You only need this when zk.money no longer serves its configuration. The app opens this page and says so when that happens.",
    newerRelease:
      "If a newer release of zk.money Desktop exists, install it instead: zk.money has moved to new contracts and this app is out of date.",
    risk: {
      dated:
        "On the shipped copy the wallet uses the contracts from {date}. If zk.money has moved since, transactions may fail, deposits can land in a retired portal, and if those contracts were retired for a fault your funds could be exposed. Confirm through a source you trust before sending funds.",
      undated:
        "On the shipped copy the wallet uses the contracts from the release date. If zk.money has moved since, transactions may fail, deposits can land in a retired portal, and if those contracts were retired for a fault your funds could be exposed. Confirm through a source you trust before sending funds.",
    },
  },
  reset: "Reset all to defaults",
  resetHint: "Reset only clears the fields. Nothing changes until you save and relaunch.",
  save: "Save & relaunch wallet",
} as const
