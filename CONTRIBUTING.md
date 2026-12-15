# Contributing

## Reports

Use a pull request against `main` for a doc fix or a small correction. Use GitHub Security Advisories for a vulnerability. See [Security](SECURITY.md). Do not put a live key, a sender secret, or a real webhook URL in an issue, a pull request, or a commit.

## Docs

Keep the voice terse. Headings are Title Case. Do not add emoji, badges, or a logo other than the Botline wordmark.

The documented origin is `https://botline.example.com`. Configuration is an env name. Do not add a deployed hostname, a personal name, or an owner URL.

If you do not know an endpoint path, write see API reference. Add the path to [docs/api.md](docs/api.md) only when the server has that path. Update the Open Points list in the same change.

The Grok Bot pages must keep Grok Bot's own control names. Do not invent a click path.

## Secrets

Do not commit `.env` or a real value. [`.env.example`](.env.example) stays names only. The secret scan in CI must pass.

## Checks

CI runs a gitleaks scan. The lint and test job exits cleanly when the tree has no `package.json`. When a `package.json` is present, that job installs dependencies, runs `lint` if the script exists, and runs `npm test`.

## License

Contributions are under the [MIT license](LICENSE). The copyright line may be updated by the owner before the repository is made public.
