#!/usr/bin/env bash
# Applies the ADR 0032 issue reorganization to withseam/seam.
# Re-running reuses issues already created with the same title.
set -euo pipefail

repo=withseam/seam
base=https://raw.githubusercontent.com/withseam/seam/cursor/capture-issue-drafts-dfdb/issue-drafts
dir=$(mktemp -d)
for f in new-cli new-config new-coverage 19 92 165 166 167 168 169 170 171 181; do
  curl -fsSL "$base/$f.md" -o "$dir/$f.md"
done

create() { # title labels file
  local existing
  existing=$(gh issue list -R "$repo" --state all --search "\"$1\" in:title" --json number,title \
    --jq ".[] | select(.title == \"$1\") | .number" | head -n1)
  if [ -n "$existing" ]; then echo "$existing"; return; fi
  gh issue create -R "$repo" --title "$1" --label "$2" --body "(draft)" | sed 's#.*/##'
}

cli=$(create 'Capture CLI: one-shot seam capture and seam diff' "enhancement,priority: top" new-cli)
config=$(create "Load one store configuration in tests and the capture CLI" "enhancement,priority: top" new-config)
coverage=$(create "Report captured changes outside verification coverage" "enhancement,priority: A" new-coverage)
echo "CLI #$cli, config #$config, coverage #$coverage"

for f in "$dir"/*.md; do
  sed -i.bak -e "s/{{CLI}}/#$cli/g" -e "s/{{CONFIG}}/#$config/g" -e "s/{{COVERAGE}}/#$coverage/g" "$f"
done

gh issue edit "$cli" -R "$repo" --body-file "$dir/new-cli.md"
gh issue edit "$config" -R "$repo" --body-file "$dir/new-config.md"
gh issue edit "$coverage" -R "$repo" --body-file "$dir/new-coverage.md"

gh issue edit 19 -R "$repo" --body-file "$dir/19.md"
gh issue edit 92 -R "$repo" --body-file "$dir/92.md" \
  --title "Capture. Declare. Resume.: CLI-first capture with Skill support" \
  --add-label "priority: top" --remove-label "priority: A,research"
gh issue edit 165 -R "$repo" --body-file "$dir/165.md" \
  --title "Capture and diff MySQL and PostgreSQL in the capture CLI" \
  --add-label "enhancement,priority: top" --remove-label "priority: A,research"
gh issue edit 166 -R "$repo" --body-file "$dir/166.md"
gh issue edit 167 -R "$repo" --body-file "$dir/167.md" \
  --title "Capture Skill: draft typed Manifests from CLI captures" \
  --add-label "enhancement" --remove-label "research"
gh issue edit 168 -R "$repo" --body-file "$dir/168.md"
gh issue edit 169 -R "$repo" --body-file "$dir/169.md" \
  --title "Capture beyond SQL: per-store capture through the CLI, including receipt files" \
  --add-label "enhancement"
gh issue edit 170 -R "$repo" --body-file "$dir/170.md"
gh issue edit 171 -R "$repo" --body-file "$dir/171.md" \
  --title "Evaluate the CLI + Skill capture workflow in a blinded Snipe-IT study"
gh issue edit 181 -R "$repo" --body-file "$dir/181.md"
echo "done"
