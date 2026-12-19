# Contributing

This repository follows [AGENTS.md](AGENTS.md). Read that file, [README.md](README.md), and [docs/architecture.md](docs/architecture.md) before changing code.

## Workflow

1. Search existing issues. Open a new issue only for legitimate outstanding work.
2. Branch from the latest `main`.
3. Use `feat/`, `fix/`, `refactor/`, `docs/`, `test/`, `perf/`, `ci/`, or `build/` plus the issue number and a short description.
4. Keep commits small. Use `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `ci`, or `build`.
5. Run the checks below.
6. Open a focused pull request with the repository template.
7. Do not merge without maintainer permission.

Never develop directly on `main`. Never force-push shared history.

## Local setup

Requirements:

- Node.js 22, pinned in `.nvmrc`
- pnpm 10.33.4, pinned in `package.json`
- Python 3.12, pinned in `.python-version`

```bash
pnpm install
python3 -m venv .venv
. .venv/bin/activate
pip install -e "./ml/[dev]" -e "./media/[dev]"
```

The media tests also need FFmpeg and ffprobe on `PATH`.

## Checks

TypeScript:

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Python:

```bash
ruff format --check ml
ruff check ml
mypy ml
pytest ml
```

Media:

```bash
ruff format --check media
ruff check media
mypy media
pytest media
```

CI runs the same commands.

## Issues and pull requests

Issues need a problem statement, context, proposed behavior, acceptance criteria, labels, and dependencies.

Pull requests need a summary, motivation, implementation details, linked issue, tests executed and results, known limitations, and breaking changes if any.

## What not to commit

Secrets, local environment files, private user data, fabricated metrics, and placeholder product logic.

## Media and experiments

Do not add catalog titles without a documented license. Do not publish benchmark, shadow, or A/B numbers that were not produced by a real run.
