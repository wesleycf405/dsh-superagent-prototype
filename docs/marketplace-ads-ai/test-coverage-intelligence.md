# AI Platform Test Coverage & Automated Test Intelligence Engines

**Status:** implemented on `feature/test-coverage-intelligence` and validated by GitHub Actions on 2026-12-04. The Pull Request remains a draft and has not been merged into `main`.

## Purpose

This document describes two complementary engines for the host repository:

- **Test Coverage Intelligence Engine:** measures which parts of source code are exercised, identifies gaps, compares coverage snapshots, and prioritizes uncovered code using explicit risk signals.
- **Automated Test Intelligence Engine:** analyzes each Vitest run, summarizes test and suite outcomes, compares complete runs to identify regressions/resolutions, and flags potentially flaky tests only after mixed outcomes across multiple runs.

Coverage measures execution, not correctness. A high percentage can still hide weak assertions, unrealistic fixtures, missing failure paths, or tests that repeat the same scenario.

Coverage is evidence about the test suite, not proof that the software is defect-free. A high percentage can still hide weak assertions, unrealistic fixtures, missing failure paths, or tests that repeat the same scenario.

## Repository baseline

The host repository is the `dsh-superagent` research prototype. Its current development contract in `package.json` is:

- `pnpm typecheck`: TypeScript validation.
- `pnpm test`: direct Vitest run.
- `pnpm test:coverage`: runs `scripts/run-tests-with-intelligence.mjs`, which invokes Vitest with V8 coverage and JSON reporting, then analyzes the JSON result.
- `pnpm build`: package build.
- `pnpm code-quality`: runs the TypeScript AST-based static code quality report.
- `pnpm dependencies`: analyzes the pnpm lockfile-backed dependency graph and source imports.
- `pnpm check`: runs typecheck, tests with coverage and intelligence, code quality, dependency analysis, and build in sequence.

Vitest is configured in `vitest.config.ts` to include `tests/**/*.spec.{ts,tsx}`, retain its normal reporters, write JSON to `.vitest/json/output.json`, and produce V8 coverage reports in `coverage/`. The runner writes its validated summary to `test-results/intelligence-summary.json`.

CI uploads `coverage/`, `.vitest/`, and `test-results/` as an artifact, including hidden files, with a 14-day retention period. The runner removes stale JSON output before each run, writes a new summary when the JSON reporter succeeds, and preserves the Vitest exit code so failed tests still fail CI.

The implementation includes coverage analysis, automated test-run intelligence, AST-based code quality analysis, and package dependency graph analysis. It does not add a dashboard, automatically retry or rewrite tests, automatically change dependency versions, or enforce numeric coverage/quality thresholds.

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

## Code Quality Intelligence Engine

The Code Quality Intelligence Engine performs deterministic static analysis over an explicit set of TypeScript/TSX source files using the TypeScript AST. It measures file/function size, cyclomatic complexity, nesting, parameter count, explicit `any`, non-null assertions, suppressions, console/debugger calls, follow-up markers, and possible repeated blocks.

Findings are grouped by source module and include location, evidence, severity, confidence, and a recommendation. Possible duplicate blocks use low confidence and are review prompts, not confirmed duplication. Quality scores are explainable weighted indicators; they are not proof of correctness, security, maintainability, or release readiness.

The repository runner `scripts/analyze-code-quality.mjs` scans `src/` recursively and writes `test-results/code-quality-report.json`. `pnpm code-quality` executes it, and `pnpm check` runs it after the complete test and coverage flow and before the build. The report is uploaded as part of the same 14-day CI artifact. A low score or static finding does not by itself fail CI; failure to complete analysis does.

## Dependency Intelligence Engine

The Dependency Intelligence Engine builds an explainable graph from the package manifest and pnpm's JSON dependency tree. It distinguishes direct dependencies by section from transitive edges, tracks resolved package identities and versions, computes reachability and dependent impact, and compares inventories between revisions.

It reports unresolved required references, multiple installed versions, mutable or non-registry specifiers, possible direct dependencies without a detected static source import, and dependency cycles. A missing static import is a low-confidence review signal only: scripts, configuration, dynamic runtime loading and optional integrations can use a package without appearing in source imports. It never removes, deduplicates, or upgrades packages automatically.

Registry lifecycle claims are not inferred from the lockfile. Deprecation, support status and latest-version findings require timestamped, sourced registry evidence within the configured freshness window. The CI runner does not query a registry; those fields remain explicitly unverified until a separate approved evidence source is connected.

The runner `scripts/analyze-dependencies.mjs` reads `package.json`, runs `pnpm list --json --long --depth Infinity --lockfile-only --exclude-peers` without installing or updating packages, extracts import usage from TypeScript/TSX files under `src/`, and writes `test-results/dependency-report.json`. Peer requirements declared by the project are recorded separately from the transitive install graph, avoiding false cycle findings from peer-provider links. `pnpm dependencies` runs this analysis, and `pnpm check` executes it before the build. Incomplete required dependency resolution fails the analysis; low-confidence usage signals do not.

## Current implementation state

The implementation is on the feature branch; the Pull Request remains a draft and has not been merged into `main`.

- `@vitest/coverage-v8` is pinned to 4.1.8, matching Vitest, and the dependency/lockfile changes were generated together.
- Vitest includes TypeScript and TSX files under `src/`, emits text, JSON-summary, and HTML coverage reports, and writes the JSON test-run report to `.vitest/json/output.json`.
- `src/test-coverage.ts` validates and aggregates coverage summaries, maps files to configured modules, compares revisions, identifies missing scenario links, and ranks uncovered files by explainable risk signals.
- `src/test-intelligence.ts` parses Vitest JSON reports, keeps file-level results separate from nested suite counts, validates totals and statuses, compares complete runs for regressions/resolved failures, and detects potentially flaky tests only when a test has both passing and failing outcomes across at least the configured number of complete runs.
- `scripts/run-tests-with-intelligence.mjs` removes stale report output, runs Vitest with coverage, writes `test-results/intelligence-summary.json`, and preserves the test process exit code. A report can be created for a failed test run, but that run still fails CI.
- `src/code-quality.ts` analyzes the TypeScript AST and emits per-function, per-file, and per-module metrics plus evidence-linked static findings and recommendations.
- `tests/code-quality.spec.ts` contains nine tests for complexity, nesting, size thresholds, unsafe/suppressed patterns, possible duplication, syntax findings, deterministic output, and invalid inputs.
- `scripts/analyze-code-quality.mjs` scans `src/` recursively and writes `test-results/code-quality-report.json`; `pnpm code-quality` runs it as part of `pnpm check`.
- `src/dependency-intelligence.ts` builds a direct/transitive package graph, identifies version splits, cycles, unresolved paths and low-confidence possible unused dependencies, and compares inventories by revision.
- `scripts/analyze-dependencies.mjs` reads the manifest and pnpm's lockfile-backed JSON tree, counts source imports, and writes `test-results/dependency-report.json`; `pnpm dependencies` runs it as part of `pnpm check`.
- CI uploads coverage, raw JSON, the test-intelligence summary, and the code-quality report as a 14-day artifact, including hidden files.

## Measured coverage baseline

The successful GitHub Actions run for revision `80ef32a9ba38c30824e0eb0f38a7a342f9867f55` on 2026-12-04 covered 112 files under `src/`.

| Metric | Covered | Total | Coverage |
| --- | ---: | ---: | ---: |
| Lines | 6,235 | 6,409 | 97.28% |
| Statements | 8,330 | 8,831 | 94.32% |
| Functions | 2,495 | 2,652 | 94.07% |
| Branches | 6,613 | 7,666 | 86.26% |

Selected directory-level results from that run:

| Source area | Files | Lines | Statements | Functions | Branches |
| --- | ---: | ---: | ---: | ---: | ---: |
| `src/app/` | 38 | 97.31% | 94.42% | 94.16% | 87.58% |
| `src/client/` | 25 | 95.05% | 92.32% | 88.72% | 82.97% |
| `src/core/` | 15 | 99.71% | 98.08% | 99.62% | 92.68% |
| `src/executor/` | 2 | 98.98% | 94.70% | 97.24% | 89.02% |
| `src/infra/` | 5 | 98.65% | 97.29% | 95.24% | 89.34% |
| `src/root/` | 11 | 96.19% | 92.91% | 97.61% | 85.96% |
| `src/sources/` | 16 | 98.32% | 94.18% | 96.55% | 83.13% |

Coverage for the new static analyzer itself was 94.00% lines, 89.60% statements, 98.14% functions, and 76.71% branches. Its untested branch paths remain candidates for additional tests.

## Measured automated test run

The successful run for revision `80ef32a9ba38c30824e0eb0f38a7a342f9867f55` reported:

| Dimension | Passed | Total | Failed/Pending/Todo |
| --- | ---: | ---: | ---: |
| Test cases | 1,224 | 1,224 | 0 |
| Test files | 62 | 62 | 0 |
| Nested Vitest suites | 138 | 138 | 0 |

The summary was complete, marked successful, and contained zero diagnostics. File-result counts and nested Vitest suite counts are stored separately because they describe different levels of the report.

## Measured code quality baseline

The same successful CI revision (`80ef32a9ba38c30824e0eb0f38a7a342f9867f55`) analyzed 112 source files and 16,754 lines.

| Indicator | Result |
| --- | ---: |
| Weighted quality indicator | 82.50 / 100 |
| Total review findings | 178 |
| Critical | 0 |
| High | 25 |
| Medium | 89 |
| Low | 62 |
| Informational | 2 |

Selected module indicators:

| Source area | Files | Weighted indicator |
| --- | ---: | ---: |
| `src/app/` | 38 | 83.22 |
| `src/client/` | 25 | 89.34 |
| `src/core/` | 15 | 89.92 |
| `src/executor/` | 2 | 54.67 |
| `src/infra/` | 5 | 97.13 |
| `src/root/` | 11 | 67.30 |
| `src/sources/` | 16 | 83.12 |

The largest review signals include high decision complexity in functions such as `observe` in `src/app/retry-health.ts`, `answer` in `src/core/replies.ts`, and `pollThread` in `src/sources/feishu-loops.ts`. These findings identify candidates for human review; they do not prove defects. The overall and module indicators are weighted heuristics and must not be used as guarantees or as automatic release gates.

Both push and Pull Request CI runs for the code-quality revision passed installation, typecheck, 1,224 tests, coverage collection, static code-quality analysis, build, and artifact upload. The artifact contained coverage HTML/JSON, raw Vitest JSON, the test-intelligence summary, and the code-quality report.

This baseline describes the existing `dsh-superagent` research prototype, not a completed Marketplace Ads AI application. No numeric coverage or quality threshold has been introduced; thresholds should be considered only after scenario quality, rule calibration, and human review. The analyzers do not automatically rewrite, retry, delete, suppress, or weaken tests or source code, and they do not approve releases.


## Dependency Intelligence measured baseline

The successful GitHub Actions run for revision `81d271fda263423a3718cccdc0dd0f889d265c90` on 2026-12-04 generated a dependency graph from `package.json` and the pnpm lockfile. It scanned 113 TypeScript/TSX source files and detected 30 package names in static source imports.

| Graph measure | Result |
| --- | ---: |
| Resolved package versions (nodes) | 297 |
| Direct declarations | 62 |
| Direct declarations resolved | 62 |
| Transitive dependency edges | 426 |
| Reachable package nodes | 297 |
| Unresolved required direct references | 0 |
| Unresolved required transitive references | 0 |
| Unresolved peer references | 0 |
| Package names with multiple installed versions | 5 |
| Additional installed versions in those groups | 5 |

The analyzer produced nine review findings: **five medium** and **four low**, with no high or critical findings.

The five version-split findings were:

| Package | Installed versions |
| --- | --- |
| `@deepseek-ai/cosmokit` | `1.8.5`, `1.8.6-alpha.1` |
| `js-tokens` | `4.0.0`, `10.0.2` |
| `negotiator` | `0.6.4`, `1.1.0` |
| `undici` | `7.29.1`, `8.11.2` |
| `undici-types` | `6.21.0`, `7.29.1` |

The four low-confidence static-import review signals were `@vitest/coverage-v8`, `jsdom`, `tsdown`, and `vitest`. The import scanner only examines `src/`; these packages may be used through tests, configuration, scripts, or build tooling. The result is not a recommendation to uninstall them.

**Registry lifecycle checks were not performed.** The report contains zero timestamped registry-evidence items. Therefore it does not claim that any version is currently latest, deprecated, unsupported, vulnerable, or safe. The five version splits are observations of the lockfile, not proof that deduplication is possible or desirable.

The dependency analyzer itself had 89.02% line, 85.01% statement, 100% function, and 75.07% branch coverage in this run. Its untested paths remain candidates for additional tests.

The same successful revision passed both push and Pull Request CI: locked install, typecheck, 1,239 tests, coverage collection, code quality, dependency graph analysis, build, and report artifact upload. The resulting artifact includes `test-results/dependency-report.json`, alongside the coverage and test intelligence reports.

This report describes the dependency tree of the `dsh-superagent` research prototype used as the host repository. It is not a Marketplace Ads AI production dependency inventory. No package was upgraded, removed, deduplicated, or otherwise changed by the analyzer.
