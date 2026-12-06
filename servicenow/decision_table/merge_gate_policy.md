# Decision table: Merge Gate Policy (`sys_decision`)

Build it in **Workflow Studio → Decision tables → New** (or Decision Builder), scope **Merge Gate**.
After saving, copy its sys_id from the URL into system property `x_coax_merge.decision_table_sys_id`.

## Inputs

Decision Builder prefixes the column names with `u_`. The script and the flow pass exactly these names.

| Label | Name | Type | Source on `x_coax_merge_request` |
|---|---|---|---|
| Repo | `u_repo` | String | `repo` |
| Base branch | `u_base_branch` | String | `base_branch` |
| Paths changed | `u_paths_changed` | String | `paths_changed` (newline-separated) |
| Labels | `u_labels` | String | `labels`, wrapped in commas: `,patch,risk:low,` |
| Author | `u_author` | String | `author` |
| Risk | `u_risk` | Choice: `low`, `moderate`, `high` | `risk` |

`u_labels` is wrapped in commas so a condition `contains ,patch,` never matches `patching`.
In the flow (if it runs **Make a decision** itself), build that value with an inline script:
`return ',' + (fd_data.trigger.current.labels || '') + ',';`

## Result columns (answer elements)

| Label | Name | Type |
|---|---|---|
| Approval mode | `u_approval_mode` | Choice: `auto`, `group`, `deny` |
| Approver group | `u_approver_group` | Reference → `sys_user_group` |
| Secondary group | `u_secondary_group` | Reference → `sys_user_group` |
| Rule name | `u_rule_name` | String |

## Rows (evaluated top to bottom, first match wins)

| # | Conditions | Mode | Approver group | Secondary group | Rule name |
|---|---|---|---|---|---|
| R1 | Labels contains `,sn:block,` | deny | | | R1 blocked by label |
| R2 | Base branch is not `main` | auto | | | R2 non-main base |
| R3 | Paths changed contains `.github/workflows/` | group | DevOps Platform Approvers | | R3 pipeline change |
| R4 | Risk is `high` | group | Patch Relay Change Approvers | Auto-Change CAB | R4 high risk |
| R5 | Author is one of `renovate[bot]`, `dependabot[bot]`, `snyk-bot` **and** Labels contains `,patch,` **and** Risk is `low` | auto | | | R5 bot patch low risk |
| R6 | Labels contains `,docs,` **and** Risk is `low` | auto | | | R6 docs only |
| R7 | Risk is `moderate` | group | Patch Relay Change Approvers | | R7 moderate risk |
| R8 | *(no condition — catch-all)* | group | Patch Relay Change Approvers | | R8 default |

Notes

- R8 keeps the gate **fail-closed**: nothing reaches `main` without a decision. The script also falls back to `x_coax_merge.fallback_group_sys_id` if no row matches.
- R2 exists only because the workflow filters on `main`; drop it if you gate other branches.
- Risk comes from the GitHub Action (label `risk:*` wins, otherwise derived from paths). Keep the derivation simple on the GitHub side and put policy here.
- To test a row without GitHub: Scripts - Background in scope Merge Gate:

```js
var r = new sn_dt.DecisionTableAPI().getDecision(gs.getProperty('x_coax_merge.decision_table_sys_id'), {
  u_repo: 'luc289/patch-relay-merge-gate', u_base_branch: 'main', u_paths_changed: 'pom.xml',
  u_labels: ',patch,risk:low,', u_author: 'renovate[bot]', u_risk: 'low'
});
gs.print(r ? r.result_elements.u_rule_name.getValue() + ' -> ' + r.result_elements.u_approval_mode.getValue() : 'no match');
```
