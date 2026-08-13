import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { AddressInfo } from "net"
import type { Server } from "http"
import express from "express"
import { DEFAULT_PROFILES_DIR, loadProfileFile } from "../src/profiles.ts"

export const STAGING_PROFILE_ID = "staging-v5"
export const STAGING_PROFILE_PATH = join(DEFAULT_PROFILES_DIR, `${STAGING_PROFILE_ID}.json`)

/** Deep-cloned real staging document — the shipped seed is the fixture, mutated per test. */
export function stagingDoc(): any {
  return JSON.parse(JSON.stringify(loadProfileFile(STAGING_PROFILE_PATH).profile))
}

/** The shipped document carries one deployment; rules about several need a second one. */
export function withVersions(...ids: string[]): any {
  const doc = stagingDoc()
  const seed = doc.versions.v1
  doc.versions = Object.fromEntries(ids.map((id) => [id, JSON.parse(JSON.stringify(seed))]))
  return doc
}

export function writeProfilesDir(docs: any[], names?: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "config-service-test-"))
  docs.forEach((doc, i) => {
    writeFileSync(join(dir, names?.[i] ?? `${doc.profileId}.json`), JSON.stringify(doc, null, 2))
  })
  return dir
}

export interface RunningApp {
  baseUrl: string
  close: () => Promise<void>
}

export async function listen(app: express.Express): Promise<RunningApp> {
  const server: Server = await new Promise((res) => {
    const s = app.listen(0, () => res(s))
  })
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((res, rej) => server.close((e) => (e ? rej(e) : res()))),
  }
}
