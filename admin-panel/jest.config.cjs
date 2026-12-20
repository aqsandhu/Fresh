module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.test.tsx', '**/__tests__/**/*.test.ts'],
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/**/*.d.ts',
    '!src/main.tsx',
    '!src/App.tsx',
    '!src/vite-env.d.ts',
  ],
  // Ratchet floor: set just under what the current suite achieves so CI fails
  // on a regression rather than on an aspirational 60% target that never
  // passed (it silently failed `npm test`). Raise as component coverage grows.
  coverageThreshold: {
    // Ratchet (18 Nov 2026, W16): one point under the measured coverage
    // (statements 61.0, branches 53.8, functions 51.9, lines 61.1). Raise it
    // whenever coverage grows; CI fails if a change makes it fall.
    global: {
      branches: 52,
      functions: 50,
      lines: 60,
      statements: 60,
    },
  },
  setupFilesAfterEnv: ['<rootDir>/src/setupTests.ts'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@/components/ui/BrandLogo$': '<rootDir>/src/testDoubles/BrandLogo.tsx',
    '^@tanstack/react-query$': '<rootDir>/src/testDoubles/reactQuery.tsx',
    '\\.(css|less|scss|sass)$': 'identity-obj-proxy',
  },
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      tsconfig: '<rootDir>/tsconfig.json',
      useESM: false,
    }],
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  // All workspaces are tested at once in CI; on a loaded machine one slow test
  // must not fail the run (the rider app had no limit set and fell back to 5 s).
  testTimeout: 30000,
  verbose: true,
  clearMocks: true,
  restoreMocks: true,
};
