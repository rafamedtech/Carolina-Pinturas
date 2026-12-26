#!/usr/bin/env bash
# Exits 0 only when the `ci` workflow passed for the files in GITHUB_SHA.
#
# Vercel publishes about 75 s after a merge, so running the whole CI again here
# would apply migrations after the new code is already live. Instead:
#   1. If the merged PR's head has the same git tree as this commit, its CI run
#      tested these exact files: accept it right away.
#   2. Otherwise (main moved, direct push) wait for this commit's own CI run.
#
# If this fails, the code is live without its migration: get `ci` green on main,
# then re-run `db-migrate`. Later pushes do not retry it unless they touch
# supabase/migrations.
set -euo pipefail

: "${GITHUB_REPOSITORY:?}" "${GITHUB_SHA:?}"
attempts="${CI_GATE_ATTEMPTS:-90}"
interval="${CI_GATE_INTERVAL:-10}"

tree_of() {
  gh api "repos/$GITHUB_REPOSITORY/git/commits/$1" --jq '.tree.sha'
}

# Latest push run of ci.yml for a commit: "success", "failure", "in_progress"… or "none".
ci_state() {
  gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?head_sha=$1&event=push&per_page=1" \
    --jq '.workflow_runs[0] | if . == null then "none" elif .status == "completed" then .conclusion else .status end'
}

pr_head="$(gh api "repos/$GITHUB_REPOSITORY/commits/$GITHUB_SHA/pulls" \
  --jq "[.[] | select(.merge_commit_sha == \"$GITHUB_SHA\")][0].head.sha // empty")"

if [[ -n "$pr_head" ]]; then
  pr_tree="$(tree_of "$pr_head")"
  own_tree="$(tree_of "$GITHUB_SHA")"
  if [[ "$pr_tree" == "$own_tree" && "$(ci_state "$pr_head")" == "success" ]]; then
    echo "ci passed on PR head $pr_head with identical files."
    exit 0
  fi
fi

echo "No green ci run on identical files; waiting for ci on $GITHUB_SHA."
for ((i = 1; i <= attempts; i++)); do
  # A transient API error must not end the wait.
  state="$(ci_state "$GITHUB_SHA")" || state=pending
  case "$state" in
    success)
      echo "ci passed on $GITHUB_SHA."
      exit 0
      ;;
    none | queued | in_progress | waiting | requested | pending)
      sleep "$interval"
      ;;
    *)
      echo "::error::ci finished as '$state' on $GITHUB_SHA. Migrations were not applied."
      exit 1
      ;;
  esac
done

echo "::error::Timed out waiting for ci on $GITHUB_SHA. Migrations were not applied."
exit 1
