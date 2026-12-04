import { configDefaults, defineConfig } from 'vitest/config'

// Keep Vitest's environment-specific reporters (including GitHub Actions
// annotations) and also write the machine-readable JSON report for analysis.
export default defineConfig({
  resolve: { dedupe: ['react', 'react-dom'] },
  test: {
    include: ['tests/**/*.spec.{ts,tsx}'],
    reporters: [...configDefaults.reporters, 'json'],
    outputFile: { json: './.vitest/json/output.json' },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text', 'json-summary', 'html'],
      reportsDirectory: './coverage',
    },
  },
})
