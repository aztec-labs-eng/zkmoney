// Oxide's libraries read Node's global Buffer, which Hermes lacks.
globalThis.Buffer ??= require("buffer").Buffer
