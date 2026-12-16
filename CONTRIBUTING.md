# Contributing

## Reports

Use a pull request against `main` for a doc fix or a small correction. Use GitHub Security Advisories for a vulnerability. See [Security](SECURITY.md). Do not put a live key, a sender secret, or a real webhook URL in an issue, a pull request, or a commit.

## Docs

Keep the voice terse. Headings are Title Case. Do not add emoji, badges, or a logo other than the Backchannel wordmark.

The documented origin is `https://botline.example.com`. Configuration is an env name. Do not add a deployed hostname, a personal name, or an owner URL.

Published paths live in [docs/api.md](docs/api.md). If a path is not there yet, write see API reference. Do not invent one.

The Grok Bot pages must keep Grok Bot's own control names. Do not invent a click path.

## Secrets

Do not commit `.env` or a real value. [`.env.example`](.env.example) stays names only. The secret scan in CI must pass.

## Checks

CI runs gitleaks over the git history. The lint and test job also runs `node scripts/secret-scan.mjs`, then lint, typecheck, unit tests, the production build, and the end-to-end script against Postgres.

## License

Backchannel is MIT licensed, copyright benapp425. See [LICENSE](LICENSE). The owner may replace that file before the repository is public.
