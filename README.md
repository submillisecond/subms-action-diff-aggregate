# subms-action-diff-aggregate GitHub Action

Roll multiple `subms-action-diff` artifacts (one per matrix entry) into a single
report: one sticky PR comment, one job-summary table, one status-check verdict
across the whole matrix. Standard pairing with
[`subms-action-diff`](../subms-action-diff/README.md) when you run a wide
16 recipes x 2 languages matrix (32 jobs) and don't want 32 PR comments.

## Inputs

| input | required | default | description |
|---|---|---|---|
| `diff-glob` | no | `subms-diffs/*` | Glob (relative to the working dir) pointing at downloaded subms-action-diff artifacts. Each match should contain a `subms-diff.json`. |
| `top-n` | no | `10` | How many worst-regressing stages to list in the summary table. |
| `fail-on-regression` | no | `true` | Exit non-zero when any component regressed (status-check gate across the matrix). |
| `comment` | no | `true` | Post / update a sticky PR comment. Needs `permissions: pull-requests: write`. |
| `comment-marker` | no | `subms-action-diff-aggregate` | Opaque tag embedded in the sticky comment. Override when running multiple aggregations in the same PR (e.g. one for Rust, one for Java). |

## Outputs

| output | description |
|---|---|
| `has-regression` | `"true"` if any component regressed. |
| `worst-component` | `"<recipe> (<lang>) <stage>"` of the worst regression; empty when none. |
| `worst-pct` | Worst regression percent across the matrix. |

## Typical workflow

```yaml
jobs:
  diff:
    strategy:
      matrix:
        recipe: [<workload>, subms-<workload>, ...]
        lang: [rust, java]
    steps:
      - uses: ./.github/actions/subms-action-diff
        with:
          baseline: baseline.json
          candidate: candidate.json
          comment: "false"            # quiet per entry; aggregator posts the rollup
          artifact-name: subms-diff-${{ matrix.recipe }}-${{ matrix.lang }}

  aggregate:
    needs: diff
    if: always()
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/download-artifact@v4
        with:
          pattern: subms-diff-*
          path: subms-diffs
      - uses: ./.github/actions/subms-action-diff-aggregate
        with:
          diff-glob: "subms-diffs/*"
          top-n: "12"
          fail-on-regression: "true"
```

The aggregator's status check is a typical headline gate: if any of the
32 matrix entries regressed beyond its (global or per-stage) threshold, the
aggregate run fails, the PR can't merge, and the comment lists which
recipes blew past which thresholds.

## Aggregated JSON

The action uploads a `subms-action-diff-aggregate` artifact containing the JSON
rollup:

```json
{
  "comment_marker": "subms-diff-aggregate",
  "has_regression": true,
  "component_count": 32,
  "regressed_component_count": 2,
  "top": [
    {
      "component": "<workload> (rust)",
      "stage": "put",
      "worst_regression_pct": 25.3,
      "threshold": 15.0,
      "regressed": true
    },
    {
      "component": "<workload> (java)",
      "stage": "add",
      "worst_regression_pct": 4.0,
      "threshold": 10.0,
      "regressed": false
    }
  ]
}
```

Downstream Slack notifiers and Grafana dashboards can subscribe to that
artifact for organisation-wide perf tracking.
