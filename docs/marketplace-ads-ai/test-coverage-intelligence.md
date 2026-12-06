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
7. Connect coverage, dependency, and test signals to change-impact and release workflows. **Configured:** the initial change-impact report is part of `pnpm check`; release policy integration remains future work.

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

## Version Intelligence Engine

The Version Intelligence Engine records the Node.js and pnpm versions pinned by CI, the versions observed during the run, the Node.js engine declaration, and each direct dependency's manifest specifier and lockfile-resolved version. It compares the base and current manifests and workflow pins so reviewers can see when project version choices changed.

When a historical resolved package inventory is unavailable, the comparison marks that item incomparable instead of guessing. The engine does not query a package registry, judge whether a release is current or supported, or make vulnerability claims.

The runner `scripts/analyze-versions.mjs` reads the current manifest, CI workflow and dependency report, then writes `test-results/version-intelligence-report.json`. `pnpm versions` runs it after dependency and change-impact analysis in `pnpm check`; the existing CI artifact upload includes the report.

## Documentation Intelligence Engine

The Documentation Intelligence Engine indexes Markdown documents and checks repository-local links to files and heading fragments. It reports broken paths and missing headings with the source document and target, while treating external links and deliberate template links separately.

The report measures link integrity only. It does not decide whether a document is complete, accurate, or current, and it does not rewrite files. Findings are review prompts rather than release gates.

The runner `scripts/analyze-documentation.mjs` scans tracked project Markdown and writes `test-results/documentation-report.json`. `pnpm analyze-docs` runs the analysis in `pnpm check`; the existing CI artifact upload makes the report available alongside the other engineering reports.

## AI Operations Intelligence Center

The Operations Intelligence Center combines the current CI run's coverage, test, code-quality, dependency, change-impact, version, and documentation reports into one health summary. Each collector is listed with its status, report path, revision metadata when available, and a small set of useful metrics.

The center marks missing, incomplete, or unsuccessful collection as attention required. Analyzer findings and quality scores remain review signals and do not become release decisions. Revision metadata from different tools is kept separate because a pull request run can analyze the PR head while CI itself executes a merge revision.

A trend is shown as unavailable until an earlier operations report is supplied. The runner `scripts/analyze-operations.mjs` writes `test-results/operations-intelligence-report.json`, and `pnpm analyze-operations` adds the summary to `pnpm check` and the existing CI artifact.

## Change Impact Intelligence Engine

The Change Impact Intelligence Engine compares two Git revisions, follows a reverse graph of statically resolved TypeScript/JavaScript imports, and reports source files, modules, and test files affected by the changed paths. It ranks changed files using line-count change, dependent-file count, measured line/branch coverage, and explicitly configured critical paths.

The report includes prioritized test targets, module summaries, evidence-linked review findings, and revision metadata. Scores and findings are review aids only: they do not claim that every runtime dependency was discovered, and they do not block a release based on a numeric score. Dynamic imports, unresolved aliases, generated code, and test relationships not expressed through static imports may be missed. The runner reads coverage evidence when available and never changes or automatically runs a selected subset of tests.

`scripts/analyze-change-impact.mjs` compares `CHANGE_IMPACT_BASE_SHA` and `CHANGE_IMPACT_HEAD_SHA`, scans `src/` and `tests/`, and writes `test-results/change-impact-report.json`. `pnpm change-impact` runs it directly; `pnpm check` runs it after dependency analysis and before the build. CI fetches complete Git history so the compared revisions are available and uploads the report with the existing 14-day test artifact.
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
- `src/dependency-intelligence.ts` builds a direct/transitive package graph, separates peer requirements from the install graph, identifies version splits, unresolved paths, low-confidence possible unused dependencies and dependency cycles, and compares inventories by revision.
- `scripts/analyze-dependencies.mjs` reads the manifest and pnpm's lockfile-backed JSON tree with peer-provider edges excluded, counts source imports, and writes `test-results/dependency-report.json`; `pnpm dependencies` runs it as part of `pnpm check`.
- `src/change-impact.ts` follows reverse static import edges from changed paths, ranks direct and dependent files using diff size, coverage evidence, fan-out, and configured critical paths, and groups affected modules and test targets.
- `tests/change-impact.spec.ts` covers reverse-import traversal, test suggestions, critical paths, coverage signals, fan-out, cycles, normalization, and invalid inputs.
- `scripts/analyze-change-impact.mjs` compares the configured base/head revisions, scans `src/` and `tests/`, reads coverage evidence, and writes `test-results/change-impact-report.json`; `pnpm change-impact` runs it as part of `pnpm check`.
- `src/version-intelligence.ts` compares configured and observed runtime/tool versions and direct dependency declarations; historical resolved versions without evidence are reported as incomparable.
- `scripts/analyze-versions.mjs` reads the current CI pins, Node.js/pnpm runtime, and dependency inventory, compares base and current manifests/workflow pins, and writes `test-results/version-intelligence-report.json`; `pnpm versions` runs as part of `pnpm check`.
- `src/documentation-intelligence.ts` inventories Markdown links and validates local file targets and heading fragments, keeping external and placeholder links distinct.
- `scripts/analyze-documentation.mjs` scans repository Markdown and writes `test-results/documentation-report.json`; `pnpm analyze-docs` runs it as part of `pnpm check`.
- `src/operations-intelligence.ts` aggregates report health, revision metadata, and selected metrics from all seven CI report families; historical trend comparison remains unavailable until a prior snapshot is supplied.
- `scripts/analyze-operations.mjs` writes `test-results/operations-intelligence-report.json` and runs as `pnpm analyze-operations` before the build.
- CI uploads coverage, raw JSON, the test-intelligence summary, the code-quality report, the dependency report, the change-impact report, the version-intelligence report, the documentation report, and the Operations Intelligence summary as a 14-day artifact, including hidden files.

## Measured change-impact report

The successful Pull Request CI run [47558006952](https://github.com/wesleycf405/dsh-superagent-prototype/actions/runs/47558006952) for revision `f83660cc4d40deb1013a7270b0729d4940607465` compared the feature branch with its base and reported:

| Measure | Result |
| --- | ---: |
| Changed files | 23 |
| Impacted files | 142 |
| Suggested test files | 50 |
| Impacted modules | 12 |

These counts come from static imports and the configured module map. Suggested tests are reviewable targets; the runner does not select or execute only those tests. Dynamic imports and relationships not represented in the scanned source graph may be missed.

## Measured coverage baseline

The successful GitHub Actions run for revision `81d271fda263423a3718cccdc0dd0f889d265c90` on 2026-12-04 covered 113 files under `src/`.

| Metric | Covered | Total | Coverage |
| --- | ---: | ---: | ---: |
| Lines | 6,519 | 6,728 | 96.89% |
| Statements | 8,659 | 9,218 | 93.93% |
| Functions | 2,544 | 2,701 | 94.18% |
| Branches | 6,878 | 8,019 | 85.77% |

Coverage measures execution of code paths, not whether assertions are strong or behavior is correct. A lower percentage does not automatically prove a defect, and a high percentage does not guarantee that the code is defect-free.

## Measured automated test run

The successful run for revision `81d271fda263423a3718cccdc0dd0f889d265c90` reported:

| Dimension | Passed | Total | Failed/Pending/Todo |
| --- | ---: | ---: | ---: |
| Test cases | 1,239 | 1,239 | 0 |
| Test files | 63 | 63 | 0 |
| Nested Vitest suites | 140 | 140 | 0 |

The summary was complete, marked successful, and contained zero diagnostics. File-result counts and nested Vitest suite counts are stored separately because they describe different levels of the report.

## Measured code quality baseline

The same successful CI revision (`81d271fda263423a3718cccdc0dd0f889d265c90`) analyzed 113 source files and 17,607 lines.

| Indicator | Result |
| --- | ---: |
| Weighted quality indicator | 79.47 / 100 |
| Total review findings | 190 |
| Critical | 0 |
| High | 27 |
| Medium | 98 |
| Low | 63 |
| Informational | 2 |

Selected module indicators:

| Source area | Files | Weighted indicator |
| --- | ---: | ---: |
| `src/app/` | 38 | 83.22 |
| `src/client/` | 25 | 89.34 |
| `src/core/` | 15 | 89.92 |
| `src/executor/` | 2 | 54.67 |
| `src/infra/` | 5 | 97.13 |
| `src/root/` | 12 | 53.12 |
| `src/sources/` | 16 | 83.12 |

These results are weighted static-analysis heuristics. They are review signals, not proof of defects, vulnerability status, or release readiness. No numeric quality threshold is used as an automatic release gate.

## Measured dependency baseline

The same successful CI run analyzed the pnpm lockfile-backed dependency tree and 113 source files.

| Dimension | Result |
| --- | ---: |
| Declared direct dependencies | 62 |
| Resolved direct dependencies | 62 |
| Resolved package nodes | 297 |
| Reachable packages | 297 |
| Transitive edges | 426 |
| Unresolved required direct references | 0 |
| Unresolved required transitive references | 0 |
| Unresolved peer requirements | 0 |
| Package names with multiple installed versions | 5 |
| Additional installed versions across those names | 5 |
| Source files scanned for imports | 113 |
| Packages with detected source imports | 30 |

The five version-split packages were `@deepseek-ai/cosmokit` (1.8.5 and 1.8.6-alpha.1), `js-tokens` (4.0.0 and 10.0.2), `negotiator` (0.6.4 and 1.1.0), `undici` (7.29.1 and 8.11.2), and `undici-types` (6.21.0 and 7.29.1). These are medium-severity review findings; they are not automatic instructions to deduplicate or upgrade.

Four development tools had no static import detected under `src/`: `@vitest/coverage-v8`, `jsdom`, `tsdown`, and `vitest`. This is a low-confidence signal only because test files, build scripts, configuration and command-line tooling can use packages outside application source imports.

The dependency inventory supplied no timestamped registry evidence and did not query a package registry. Therefore this run makes no claims that any package is deprecated, unsupported, vulnerable, or behind the latest release. Peer-provider edges are excluded from the transitive installation graph and peer requirements are accounted separately to avoid reporting peer-contract relationships as ordinary dependency cycles.

Both the push and Pull Request workflows for this revision passed locked installation, typecheck, all 1,239 tests, coverage collection, static code-quality analysis, dependency analysis, build, and report upload. The CI artifact contains coverage HTML/JSON, the raw Vitest report, the structured test summary, the code-quality report, and the dependency report.

This baseline describes the existing `dsh-superagent` research prototype, not a completed Marketplace Ads AI application. The analyzers do not automatically rewrite, retry, delete, suppress, deduplicate, or upgrade tests or dependencies, and they do not approve releases.
