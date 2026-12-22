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
  read: (
    load: (pace: Pace, visible: ReadonlyStore<boolean>) => Promise<PageBoot>,
    after?: Promise<void>,
  ) => QueryEntry<PageBoot>
  preview: (input: ResolveBootConfigInput) => Promise<ResolveBootConfigInput>
  real: (pace: Pace, visible: ReadonlyStore<boolean>) => Promise<PageBoot>
}) {
  const analytics = useAnalytics()
  const errors = useErrorModal()
  const dialogs = useDialogLayers()
  const demo = useDemoMode()
  const [boots] = useState(() => {
    const load = async (pace: Pace, visible: ReadonlyStore<boolean>): Promise<PageBoot> => {
      const resolved = await resolveBootConfig(await preview(demoBootInput()))
      const seeded = await seedDemo(scenario, resolved, demo, errors, {
        pace,
        visible,
        analytics,
        dialogs,
      })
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
