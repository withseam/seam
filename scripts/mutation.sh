#!/usr/bin/env bash
# Mutation testing of seam-core with StrykerJS, one file at a time, so a long
# run keeps the reports of the files it finished.
#
#   scripts/mutation.sh packages/core/src/match.ts packages/core/src/decide.ts
#   scripts/mutation.sh            # every core source file
#
# Reports: reports/mutation/<file>.json and <file>.log. Survivors:
#   node scripts/mutation-survivors.mjs match decide
#
# The tsconfig preprocessor is disabled (tsconfigFile points nowhere): the
# repository uses TypeScript 7, which has no JavaScript API for Stryker.
set -u
files=("$@")
[ ${#files[@]} -eq 0 ] && files=(packages/core/src/*.ts)
mkdir -p reports/mutation
for f in "${files[@]}"; do
  name=$(basename "$f" .ts)
  node -e '
    const fs = require("fs"); const [f, name] = process.argv.slice(1)
    const c = JSON.parse(fs.readFileSync("stryker.config.json", "utf8"))
    Object.assign(c, { mutate: [f], jsonReporter: { fileName: `reports/mutation/${name}.json` }, tempDirName: `.stryker-tmp-${name}` })
    fs.writeFileSync(`reports/mutation/stryker.${name}.json`, JSON.stringify(c, null, 2))
  ' "$f" "$name"
  start=$(date +%s)
  vp exec stryker run "reports/mutation/stryker.$name.json" > "reports/mutation/$name.log" 2>&1
  echo "$f: $(grep -E '^All files' "reports/mutation/$name.log" | tail -1) ($(( $(date +%s) - start ))s)"
done
