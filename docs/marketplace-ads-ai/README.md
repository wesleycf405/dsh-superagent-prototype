# Marketplace Ads AI: engineering notes

This folder collects engineering research for the Marketplace Ads AI project. The current analyzers run in the dsh-superagent research prototype and report on its code, tests, dependencies, version setup, documentation, and CI report health.

## Documents

- [Coverage and automated test intelligence](./test-coverage-intelligence.md)

## CI reports

Each successful CI run uploads a 14-day artifact named test-coverage- plus the commit ID. It includes coverage output and the structured reports under test-results/, including the documentation link-integrity report and Operations Intelligence summary. Open the relevant Pull Request Actions run to download the artifact.

These reports help the team review engineering evidence. They do not evaluate marketplace listings or change how an advertisement is created.
