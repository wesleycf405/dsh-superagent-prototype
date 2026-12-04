# AI Platform Test Coverage Intelligence Engine

**Status:** planned design, not implemented runtime functionality.

## Purpose

The Test Coverage Intelligence Engine measures which parts of the codebase and product behavior are exercised by automated tests. It helps the team find meaningful gaps, prioritize risk, and track whether changes preserve test coverage.

Coverage is evidence about the test suite, not proof that the software is defect-free. A high percentage can still hide weak assertions, unrealistic fixtures, missing failure paths, or tests that repeat the same scenario.

## Repository baseline

The host repository is the `dsh-superagent` research prototype. Its current development contract in `package.json` is:

- `pnpm typecheck`: TypeScript validation.
- `pnpm test`: Vitest test suite.
- `pnpm build`: package build.
- `pnpm check`: runs typecheck, tests, and build in sequence.

Vitest is configured in `vitest.config.ts` to include `tests/**/*.spec.{ts,tsx}`. The repository already contains a substantial test suite covering areas such as the core engine, store, sources, runtime, deployment, policy, tools, views, and panel components.

This document describes the intended coverage intelligence capability. It does not claim that coverage instrumentation, dashboards, thresholds, or automated recommendations currently exist.

## Responsibilities

1. Discover test files and associate them with source modules and features.
2. Identify source files, exported behaviors, and important branches that are not exercised.
3. Collect line, function, branch, and statement coverage when supported by the selected coverage provider.
4. Map domain scenarios to tests, including success, validation failure, permission denial, retries, recovery, concurrency, and boundary cases.
5. Detect likely redundant tests using overlap and scenario similarity; recommendations must be reviewable and must not delete tests automatically.
6. Recommend additional test cases with the risk and behavior gap they address.
7. Prioritize gaps based on impact, change frequency, security relevance, integration criticality, and failure history.
8. Track coverage and test-scenario changes over time and compare branches or releases.
9. Produce module-level and platform-level reports with evidence and collection timestamps.

## Coverage dimensions

| Dimension | What it measures | Important limitation |
| --- | --- | --- |
| Line | Executed source lines | Execution does not prove the assertion is useful |
| Function | Functions invoked by tests | A function can be called without testing meaningful outcomes |
| Branch | Conditional paths taken | Instrumentation may not capture every semantic state |
| Statement | Executed statements | Does not establish correctness |
| Feature/scenario | Defined behavior represented by tests | Requires a maintained scenario map and human review |
| Risk-weighted gap | Untested behavior weighted by potential impact | Weights are prioritization aids, not objective safety guarantees |

## Scenario quality review

The engine should evaluate whether tests verify outcomes, not merely execute code. Review signals include:

- meaningful assertions on observable behavior;
- both expected and rejected inputs;
- authorization boundaries and denied actions;
- error paths, retries, timeouts, and recovery;
- persistence and consistency after interruptions;
- idempotency and duplicate-event handling;
- concurrency and isolation boundaries;
- tests for data that is missing, stale, contradictory, or malformed;
- deterministic fixtures and cleanup;
- isolation from production credentials, live stores, and real customer data.

The engine may flag weak or suspicious tests, but it must explain the evidence and allow a developer to decide. It must not silently rewrite or remove tests.

## Reporting

Each report should include:

- repository revision and branch;
- collection time and command/provider configuration;
- totals for statements, branches, functions, and lines where available;
- covered, uncovered, and not-applicable counts;
- per-module and per-file details;
- newly introduced or reduced coverage compared with a selected baseline;
- important scenarios with no mapped test;
- redundant-test candidates, clearly marked as suggestions;
- prioritized recommendations, each tied to a concrete gap;
- collection errors, excluded files, and instrumentation limitations.

Never report an overall percentage without identifying the measured scope and exclusions. Do not compare percentages produced by materially different provider/configuration versions as though they were equivalent.

## Proposed integration

- **AI Platform Automated Testing Intelligence Engine:** supplies test runs and scenario results.
- **AI Platform Code Quality Intelligence Engine:** supplies code/module inventory and complexity signals.
- **AI Platform Dependency Intelligence Engine:** supplies dependency and integration criticality.
- **AI Platform Change Impact Intelligence Engine:** identifies affected modules after a change.
- **AI Platform Version Intelligence Engine:** records provider, tool, and baseline versions.
- **AI Platform Documentation Intelligence Engine:** keeps test maps and reports discoverable.
- **AI Operations Intelligence Center:** exposes collection health and trends.

## Safe operation and release gates

- Run instrumentation in isolated development or CI environments.
- Use fictitious or anonymized fixtures; never require production marketplace credentials for coverage collection.
- Do not execute destructive tests against live stores.
- A failed or incomplete coverage collection must be reported as incomplete, not converted into a zero or a misleading success.
- Coverage thresholds may be configured per module and risk tier. A threshold failure can block a release only when the release policy explicitly defines that gate.
- New critical code paths should have scenario tests or a documented, reviewed reason why they cannot be covered.
- No automatic deletion, suppression, or weakening of tests.
- Coverage is one input to release confidence; it does not replace code review, integration tests, security review, or independent audit.

## Delivery sequence

1. Inventory current test and source files and establish an explicit mapping.
2. Verify the repository's installed Vitest coverage provider and lockfile before adding dependencies. **Done:** V8 provider is pinned to the same 4.1.8 version as Vitest.
3. Add coverage collection with a reproducible command and machine-readable output. **Configured:** `pnpm test:coverage` uses V8 and writes text, JSON summary, and HTML reports to `coverage/`.
4. Generate and review a baseline report, confirm all source files are included, and inspect exclusions. **Done for the current host-repository revision; future revisions should produce comparable snapshots.**
5. Add scenario-to-test mapping and risk-based gap reporting.
6. Add trend comparison and reviewable recommendations.
7. Integrate reports into change-impact and release workflows after the standalone reports are reliable.

## Acceptance criteria

- Reports identify the exact revision and coverage configuration.
- Statement, line, function, and branch metrics are clearly distinguished.
- Per-file and per-module gaps can be traced to source paths.
- Missing scenarios are tied to explicit behavior definitions rather than guessed from names alone.
- Incomplete collection is visibly marked and cannot appear as a passing report.
- Recommendations are evidence-linked and never mutate the test suite automatically.
- The implementation's own parsing, aggregation, comparison, and reporting logic has tests.
- Baseline and current reports can be compared without silently mixing incompatible configurations.

## Current implementation state

The first implementation slice is now present on the feature branch:

- `@vitest/coverage-v8` is a pinned development dependency at 4.1.8, matching the repository's Vitest version; the manifest and pnpm lockfile were generated together.
- Vitest is configured to include TypeScript and TSX files under `src/` and emit text, JSON-summary, and HTML reports into the ignored `coverage/` directory.
- `pnpm test:coverage` is part of `pnpm check`, so the standard check runs typecheck, the complete test suite with coverage collection, and the build.
- CI uploads the generated coverage folder as a 14-day artifact when the JSON summary exists.
- The pure coverage report analyzer and risk prioritizer are present.
- The Automated Test Intelligence Engine parses Vitest's JSON reporter output, summarizes test and suite results, compares revisions, and flags potentially flaky tests only after mixed outcomes across multiple complete runs.
- `pnpm test:coverage` now invokes `scripts/run-tests-with-intelligence.mjs`: it clears stale output, runs Vitest, creates `.vitest/intelligence-summary.json` even after test failures when the JSON reporter output exists, and preserves the Vitest exit code.
- CI preserves the regular terminal/GitHub Actions reporters and uploads `.vitest/` together with `coverage/`.

## Measured baseline

The first successful full coverage run was produced by GitHub Actions for revision `e4e08695e2ca2ade0a9f18b31d7539ecec0ea103` on 2026-12-04. It covered 110 files under `src/`.

| Metric | Covered | Total | Coverage |
| --- | ---: | ---: | ---: |
| Lines | 5,882 | 6,030 | 97.54% |
| Statements | 7,909 | 8,363 | 94.57% |
| Functions | 2,399 | 2,554 | 93.93% |
| Branches | 6,261 | 7,239 | 86.48% |

Selected directory-level results from the same report:

| Source area | Files | Lines | Statements | Functions | Branches |
| --- | ---: | ---: | ---: | ---: | ---: |
| `src/core/` | 15 | 99.71% | 98.08% | 99.62% | 92.68% |
| `src/app/` | 38 | 97.31% | 94.42% | 94.16% | 87.58% |
| `src/client/` | 25 | 95.05% | 92.32% | 88.72% | 82.97% |
| `src/sources/` | 16 | 98.32% | 94.18% | 96.55% | 83.13% |
| `src/infra/` | 5 | 98.65% | 97.29% | 95.24% | 89.34% |

The new `src/test-coverage.ts` analyzer itself measured 100% line coverage, 94.78% statement coverage, 100% function coverage, and 85.41% branch coverage. Its branch and statement gaps should be reviewed before relying on it for release decisions.

The full text, JSON-summary, and HTML outputs were uploaded as the GitHub Actions artifact `test-coverage-e4e08695e2ca2ade0a9f18b31d7539ecec0ea103`, with a 14-day retention period. The CI run completed successfully, including the locked install, typecheck, coverage-enabled test suite, and build.

This baseline describes the existing `dsh-superagent` host repository, not a completed Marketplace Ads AI application. No numeric coverage threshold has been introduced; a threshold should be chosen only after scenario quality and risk are reviewed. The one-time lockfile-generation workflow was removed after the dependency and lockfile were committed. The test-run report is retained in the `.vitest/` artifact directory; no automatic retries, test deletions, or silent changes to test behavior are performed by this analyzer.
