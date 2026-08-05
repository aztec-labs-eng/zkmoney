import type { Environment, EnvironmentEndpoints, EnvironmentId, Manifest } from "../../domain"
import type { ManifestService } from "../types"
import { delay } from "./delay"
import { MANIFEST } from "./fixtures/manifest"
import type { MockStore } from "./store"

export class MockManifestService implements ManifestService {
  constructor(private store: MockStore) {}

  async load(): Promise<Manifest> {
    await delay(300)
    return MANIFEST
  }

  environments(): Environment[] {
    return MANIFEST.history
  }

  environment(id: EnvironmentId): Environment | undefined {
    return MANIFEST.history.find((e) => e.id === id)
  }

  getOverrides(envId: EnvironmentId): Partial<EnvironmentEndpoints> {
    return this.store.overrides[envId] ?? {}
  }

  setOverride(envId: EnvironmentId, patch: Partial<EnvironmentEndpoints>): void {
    this.store.overrides[envId] = { ...this.store.overrides[envId], ...patch }
  }
}
