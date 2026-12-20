module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  // tsconfig maps `react` → @types/react so `tsc` resolves a single @types/react
  // copy (fixes the React 18/19 skew from the shared monorepo). jest-expo turns
  // tsconfig paths into moduleNameMapper, which would wrongly point the RUNTIME
  // `react` import at the types folder — remap it back to the real package.
  moduleNameMapper: {
    '^react$': require.resolve('react'),
  },
  // RN renders can exceed jest's 5s default when suites run in parallel
  // (turbo/CI) — a real hang still fails, just later.
  // All workspaces are tested at once in CI; on a loaded machine one slow test
  // must not fail the run (the rider app had no limit set and fell back to 5 s).
  testTimeout: 30000,
  // Every source file counts — without this only files a test happens to
  // load were measured, which showed 2–3 times the real coverage.
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/**/*.d.ts'],
  // Ratchet (18 Nov 2026, W15): about one point under the measured coverage
  // (lines 50.3 %). Raise it
  // whenever coverage grows; CI fails if a change makes it fall.
  coverageThreshold: {
    global: {
      branches: 42,
      functions: 38,
      lines: 49,
      statements: 48,
    },
  },
};
