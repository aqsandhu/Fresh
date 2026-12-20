module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  // All workspaces are tested at once in CI; on a loaded machine one slow test
  // must not fail the run (the rider app had no limit set and fell back to 5 s).
  testTimeout: 30000,
  // tsconfig maps `react` → @types/react so `tsc` resolves a single @types/react
  // copy (fixes the React 18/19 skew from the shared monorepo). jest-expo turns
  // tsconfig paths into moduleNameMapper, which would wrongly point the RUNTIME
  // `react` import at the types folder — remap it back to the real package.
  moduleNameMapper: {
    '^react$': require.resolve('react'),
  },
  // Every source file counts — without this only files a test happens to
  // load were measured, which showed 2–3 times the real coverage.
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/**/*.d.ts'],
  // Ratchet (15 Nov 2026): one point under the measured coverage. Raise it
  // whenever coverage grows; CI fails if a change makes it fall.
  coverageThreshold: {
    global: {
      branches: 42,
      functions: 51,
      lines: 59,
      statements: 59,
    },
  },
};
