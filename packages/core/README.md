# @withseam/core

Describe a state in a manifest, use it to set up fixtures, and assert that
your application leaves the expected state. The core includes the manifest
builder, expressions and rules, snapshots, and an in-process memory store.
It has no runtime dependencies.

Use `seam.assert(manifest, { before })` in tests where a failing verification
should throw. Pass a setup or verification snapshot as `before` to carry
observations forward into the next manifest.

- [Memory quickstart and local installation](https://github.com/withseam/seam/blob/main/docs/packages.md#run-the-quickstarts)
- [Concepts](https://github.com/withseam/seam/blob/main/docs/concepts.md)
- [API guide](https://github.com/withseam/seam/blob/main/docs/api.md)
- [Adapter protocol and `@withseam/core/testkit`](https://github.com/withseam/seam/blob/main/docs/adapters.md)
