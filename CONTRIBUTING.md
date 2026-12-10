# Contributing

## Requirements for a change

- `npm test` must pass. It builds, type-checks the tests, lints with Biome, and runs the suite.
- Formatting and lint rules come from [biome.json](./biome.json). Run `npm run lint:fix` before opening a pull request.
- TypeScript runs in `strict` mode. New code type-checks without suppressions.
- Every change in behaviour ships with a test in `test/`.
- `npm run test:browser` must pass too. It runs the library in a headless Chrome page with workers.
- A buffer made by one version must stay readable by every later version.
- Changes that affect users are recorded in [CHANGELOG.md](./CHANGELOG.md).
- Commit messages are short and plain, like the existing history.

## Reporting

Bugs and proposals go to [GitHub issues](https://github.com/finom/multithread-object/issues).

Security reports follow [SECURITY.md](./SECURITY.md).
