export const sipaFactoryContracts = {
  deposit: 'depositSIPAFactory',
  registration: 'registrationSIPAFactory',
  add_passkey: 'addPasskeySIPAFactory',
} as const;
export type SipaType = keyof typeof sipaFactoryContracts;
export const sipaTypes = Object.keys(sipaFactoryContracts) as SipaType[];
export type SipaFactories = Record<SipaType, string>;

export const sipaImplementationContracts = {
  deposit: 'depositSIPA',
  registration: 'registrationSIPA',
  add_passkey: 'addPasskeySIPA',
} as const satisfies Record<SipaType, string>;
