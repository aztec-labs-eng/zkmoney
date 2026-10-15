// The bundle's entry: the v5 source generation, served to the page from a worker.
import * as generation from "./index"
import { serveSourceGeneration, type SourceGenerationPort } from "./wire"

serveSourceGeneration(self as unknown as SourceGenerationPort, generation)
