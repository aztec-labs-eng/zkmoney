// The SIPA types by their seed names, and the name-core contract that is the factory of each. A factory deploys one
// implementation in its constructor, so a new implementation is a new factory. Every SIPA address commits to its
// factory. Each factory pins its forwarding table, and the table keys the fees of a row by factory.
export const sipaFactoryContracts = {
  deposit: 'depositSIPAFactory',
  registration: 'registrationSIPAFactory',
  add_passkey: 'addPasskeySIPAFactory',
} as const;
export type SipaType = keyof typeof sipaFactoryContracts;
export const sipaTypes = Object.keys(sipaFactoryContracts) as SipaType[];
export type SipaFactories = Record<SipaType, string>;

// The implementation that each factory creates, by the name that name-core records it under.
export const sipaImplementationContracts = {
  deposit: 'depositSIPA',
  registration: 'registrationSIPA',
  add_passkey: 'addPasskeySIPA',
} as const satisfies Record<SipaType, string>;
