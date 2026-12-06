# patch-relay-merge-gate

A pull request into `main` merges only after ServiceNow approves it. Production deploys are a second, separate control point that goes through DevOps Change Velocity.

```
PR opened/updated ──► GitHub Action "merge-gate"
                          │ POST PR facts (repo, base, paths, labels, author, risk, head SHA)
                          ▼
              Scripted REST API  /api/x_coax_merge/merge_gate/merge-requests
                          │ creates x_coax_merge_request (extends task)
                          │ runs decision table "Merge Gate Policy" (sn_dt.DecisionTableAPI)
                          ▼
     auto ───────────────┬──────────── group ─────────────── deny
       │                 │   Flow: Ask for Approval            │
       │                 │   (approver group[s] from decision) │
       ▼                 ▼                                     ▼
  approval=approved   approved / rejected               approval=rejected
                          │
              async business rule ──► GitHub commit status  servicenow/approval
                                        success | failure | pending | error
                          ▼
     Ruleset: servicenow/approval + test required ── auto-merge ──► merged to main
                          ▼
     deploy-prod workflow ──► DevOps CV change (chg_policy_approval) ──► production
```

| Piece | Kind | Location |
|---|---|---|
| Decision table | configured (`sys_decision`) | `servicenow/decision_table/` |
| Merge request table | custom scoped table `x_coax_merge_request` | `servicenow/tables/` |
| Entry point | custom Scripted REST API | `servicenow/rest_api/` |
| Decision + GitHub callback logic | Script Include `MergeGateUtil` | `servicenow/script_includes/` |
| Callback trigger | async business rule | `servicenow/business_rules/` |
| Approval | configured Flow | `servicenow/flow/` |
| Installer (everything by code) | Node script + gh | `install/` |
| DevOps CV app on the existing GitHub tool | installer + workspace discovery | `install/install.mjs --only devops` |
| GitHub gate | workflow + ruleset + auto-merge | `.github/` , `scripts/apply-ruleset.sh` |
| Prod change | DevOps CV custom action | `.github/workflows/deploy-prod.yml` |

Setup: `install/github.sh` then `node install/install.mjs` — details in **[docs/SETUP.md](docs/SETUP.md)**.
