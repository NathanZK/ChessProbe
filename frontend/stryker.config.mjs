// @ts-check
// The weekly run passes --mutate per shard (config/mutation-shards.json) and MUTATION_TIER (logic | presentation).
// Run locally without --mutate and every production file is mutated, which takes hours: pass --mutate for one file.
const presentation = process.env.MUTATION_TIER === 'presentation';

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  packageManager: 'npm',
  reporters: ['html', 'clear-text', 'progress', 'json'],
  // The clear-text test listings (covering tests per mutant, all tests) bury the result in the CI log (#987);
  // mutation.json and the HTML report still carry them.
  clearTextReporter: { logTests: false, reportTests: false },
  testRunner: 'vitest',
  coverageAnalysis: 'perTest',
  // Mutants on hook lines that run every render are covered by ~200+ UI tests. Mutant runs share the CI
  // runner's CPUs across workers, so they take more than the default 1.5x of the uncontended dry run.
  // The factor scales with that slowdown; real infinite loops are still stopped by Stryker's hit limit.
  timeoutFactor: 3,
  mutate: ['src/**/*.ts', 'src/**/*.tsx', '!src/**/*.d.ts', '!src/__tests__/**', '!src/**/*.test.*'],
  mutator: {
    // Every mutator is on for logic code. Presentation code (components, pages) leaves out the two families whose mutants
    // are about markup rather than behaviour: StringLiteral (class names, copy and aria text that jsdom tests do not pin)
    // and ObjectLiteral (inline style and prop objects). ArrowFunction stays on, because a handler replaced by a no-op is
    // exactly what an interaction test must catch.
    excludedMutations: presentation ? ['StringLiteral', 'ObjectLiteral'] : [],
  },
  thresholds: {
    high: 80,
    low: 60,
    break: null,
  },
  cleanTempDir: true,
};

export default config;
