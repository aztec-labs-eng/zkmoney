export type TestStatus = "pending" | "running" | "pass" | "fail" | "skip"

export interface TestResult {
  name: string
  category: string
  status: TestStatus
  expected?: string
  actual?: string
  error?: string
  durationMs?: number
}

export interface TestVector {
  name: string
  method: string
  input: Record<string, any>
  output: Record<string, any>
}

export interface FixtureFile {
  category: string
  version: string
  generatedAt: string
  tests: TestVector[]
}
