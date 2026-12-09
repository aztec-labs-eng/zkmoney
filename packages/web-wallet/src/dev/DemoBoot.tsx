/**
 * Dev-only `?demo=<scenario>` boot: the in-process demo profile, so it needs no config service,
 * then the seed, before the first render, so every hook's first read sees a populated wallet. A
 * move onto another `/dev/mock/` builds that mock's page in this document, and the app remounts
 * over it.
 */
import { useState } from "react"
import type { Pace } from "@obsidion/core/cadence"
import type { QueryEntry, ReadonlyStore } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { BootGate } from "../BootGate"
import { useAnalytics } from "../lib/analytics"
import { useErrorModal } from "../errors/errorModal"
import { useDialogLayers } from "../app/dialogLayers"
import { resolveBootConfig, type ResolveBootConfigInput } from "../config/env"
import type { PageBoot } from "../app/sessionDeps"
import { MockFollow } from "../app/devRoutes"
import { useDemoMode, type DemoScenario } from "./demoFlag"
import { demoBootInput } from "./demoProfile"
import { mockBoots } from "./mockBoots"
import { seedDemo } from "./seedDemo"

export function DemoBoot({
  scenario,
  read,
  preview,
  real,
}: {
  scenario: DemoScenario
  /** The page's boot read over `load`, once `after` settles. */
  read: (
    load: (pace: Pace, visible: ReadonlyStore<boolean>) => Promise<PageBoot>,
    after?: Promise<void>,
  ) => QueryEntry<PageBoot>
  /** The config editor's draft over a boot input, where it is on. */
  preview: (input: ResolveBootConfigInput) => Promise<ResolveBootConfigInput>
  /** The real app's boot, for an origin the seed refuses. */
  real: (pace: Pace, visible: ReadonlyStore<boolean>) => Promise<PageBoot>
}) {
  const analytics = useAnalytics()
  const errors = useErrorModal()
  const dialogs = useDialogLayers()
  const demo = useDemoMode()
  const [boots] = useState(() => {
    const load = async (pace: Pace, visible: ReadonlyStore<boolean>): Promise<PageBoot> => {
      // Profile first, fixtures last: the seed builds its page over the resolved config.
      const resolved = await resolveBootConfig(await preview(demoBootInput()))
      const seeded = await seedDemo(scenario, resolved, demo, errors, {
        pace,
        visible,
        analytics,
        dialogs,
      })
      // A refusal (this origin holds a real wallet) boots the real app from the real profile.
      return seeded ? { ...resolved, page: seeded } : real(pace, visible)
    }
    return mockBoots(read(load), (after) => read(load, after))
  })
  const { generation, boot } = useStore(boots.current)
  return (
    <MockFollow.Provider value={boots.follow}>
      <BootGate key={generation} boot={boot} />
    </MockFollow.Provider>
  )
}
