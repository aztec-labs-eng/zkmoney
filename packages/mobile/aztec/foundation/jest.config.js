export default {
  preset: 'ts-jest/presets/default-esm',
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  testMatch: ['**/*.test.ts'],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.test.ts',
  ],
  testEnvironment: 'node',
  maxWorkers: process.env.JEST_MAX_WORKERS || 8,
  passWithNoTests: true,
  transformIgnorePatterns: [
    'node_modules/(?!bb-rn\\.js)'
  ],
  globals: {
    'ts-jest': {
      useESM: true,
    },
  },
  transform: {
    '^.+\\.ts$': ['ts-jest', {
      useESM: true,
      tsconfig: {
        module: 'ESNext',
        target: 'ES2022',
        moduleResolution: 'node',
        verbatimModuleSyntax: false,
        isolatedModules: true,
        allowSyntheticDefaultImports: true,
        esModuleInterop: true,
        allowImportingTsExtensions: false,
      },
    }],
  },
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
}; 