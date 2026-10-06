import { randomInt } from "node:crypto"

// Plain lowercase ascii words only: a drawn tag must pass the wallet's tag rule and ENS
// normalization unchanged, and read as a name rather than an id.
// prettier-ignore
const ADJECTIVES = [
  "alpine", "amber", "arctic", "autumn", "azure", "bold", "breezy", "bright", "brisk", "calm",
  "chirpy", "clever", "cloudy", "cobalt", "copper", "coral", "cosmic", "crisp", "dapper", "dusky",
  "eager", "fancy", "fleet", "frosty", "gentle", "glad", "golden", "happy", "hardy", "hazy",
  "humble", "ivory", "jade", "jolly", "keen", "kind", "lilac", "lively", "lucky", "lunar",
  "maple", "merry", "mighty", "mint", "misty", "nimble", "noble", "olive", "pearl", "peppy",
  "perky", "plucky", "plum", "polar", "proud", "quick", "quiet", "rainy", "rapid", "ready",
  "rosy", "royal", "ruby", "rustic", "sage", "scarlet", "shiny", "silent", "silver", "slate",
  "sleek", "smart", "snowy", "snug", "solar", "solid", "sparky", "spring", "spry", "starry",
  "steady", "stormy", "summer", "sunny", "swift", "teal", "tidal", "tidy", "trusty", "umber",
  "violet", "vivid", "warm", "wild", "winter", "witty", "zesty", "zippy",
]

// prettier-ignore
const NOUNS = [
  "alpaca", "ant", "badger", "bear", "bee", "beetle", "beluga", "bison", "camel", "caracal",
  "carp", "cheetah", "cicada", "condor", "coyote", "crab", "crane", "cricket", "deer", "dingo",
  "dolphin", "dove", "drake", "duck", "eland", "elk", "emu", "falcon", "ferret", "finch",
  "firefly", "fox", "gazelle", "gecko", "gnu", "goose", "gopher", "grouse", "hare", "hawk",
  "heron", "hornet", "ibex", "iguana", "impala", "jackal", "jaguar", "jay", "kestrel", "kiwi",
  "koala", "kudu", "lark", "lemur", "leopard", "limpet", "lion", "llama", "lobster", "lynx",
  "macaw", "manatee", "mantis", "marmot", "marten", "merlin", "minnow", "mole", "moose", "moth",
  "mussel", "narwhal", "newt", "ocelot", "octopus", "okapi", "orca", "oryx", "osprey", "otter",
  "owl", "oyster", "panda", "parrot", "perch", "pike", "plover", "prawn", "puffin", "quail",
  "raven", "rhea", "robin", "salmon", "seal", "serval", "shrew", "shrimp", "squid", "stoat",
  "swan", "tapir", "tern", "tiger", "toad", "toucan", "trout", "urchin", "vole", "walrus",
  "wasp", "whale", "wolf", "wren", "yak", "zebra",
]

/** The shape every drawn tag has; the unit test pins the word lists to it. */
export const DRAWN_TAG_SHAPE = /^[a-z]+-[a-z]+-[1-9][0-9]$/

/** A random `<adjective>-<noun>-<two digits>` tag. */
export function randomDrawnTag(): string {
  const adjective = ADJECTIVES[randomInt(ADJECTIVES.length)]
  const noun = NOUNS[randomInt(NOUNS.length)]
  return `${adjective}-${noun}-${randomInt(10, 100)}`
}

export const DRAWN_WORDS = { adjectives: ADJECTIVES, nouns: NOUNS } as const
