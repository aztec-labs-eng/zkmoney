export type Scenario = 'new' | 'login' | 'no-passkey' | 'returning'
export type Screen = 'splash' | 'welcome' | 'locked' | 'opening' | 'home'
export type Overlay = 'none' | 'passkey' | 'no-passkey' | 'face-id'

export const SCENARIOS: { id: Scenario; label: string; hint: string }[] = [
  { id: 'new', label: 'New', hint: 'First time on zk.money.' },
  { id: 'login', label: 'Log in', hint: 'Has an account. Passkey "ana" is on this phone.' },
  { id: 'no-passkey', label: 'Log in with no passkey', hint: 'Has an account, but the passkey isn\'t found until they tap Try again.' },
  { id: 'returning', label: 'Returning', hint: '@ana is signed in and the app is locked.' },
]

export const isScenario = (value: string | null): value is Scenario =>
  SCENARIOS.some((s) => s.id === value)

export const TIMING = {
  splash: 1600,
  opening: 2600,
}
