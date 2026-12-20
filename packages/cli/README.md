# @withseam/cli

The `seam` command. It captures the state of the stores your tests already
configure and shows the net changes between any two captures, so you can
declare the part you care about as a Seam manifest.

```sh
npm install -D @withseam/cli@0.2.0 @withseam/core@0.2.0 @withseam/sql@0.2.0 'pg@^8.23.1'
npx seam capture before
# operate the application
npx seam capture after
npx seam diff before after
```

MySQL and PostgreSQL stores from `@withseam/sql` can be captured. Captures
stay in `.seam/`, which git ignores, and credentials are stored only as keyed
digests. See the [capture guide](https://github.com/withseam/seam/blob/main/docs/capture.md).
