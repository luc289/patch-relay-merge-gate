# Setup — end to end

## Installation by code (recommended)

Run from your laptop (Node 18+, `gh` logged in). Nothing is clicked in ServiceNow.

```bash
# 1. GitHub: create the repo, push, ruleset + auto-merge + labels
install/github.sh luc289/patch-relay-merge-gate

# 2. ServiceNow: preview, then install (admin on the PDI)
export SN_INSTANCE=https://devXXXXX.service-now.com SN_USER=admin SN_PASSWORD='***'
export GITHUB_STATUS_TOKEN=github_pat_xxx        # fine-grained PAT, repo access, "Commit statuses: Read and write"
export DEVOPS_TOOL_NAME='<your existing GitHub tool>'   # optional if you have only one GitHub tool
node install/install.mjs --dry-run
node install/install.mjs --github                # --github also sets the 3 merge-gate secrets on the repo

# 3. DevOps CV: in DevOps workspace, open your EXISTING GitHub tool > discover/track patch-relay-merge-gate,
#    push once to main (creates the deploy-prod pipeline), then link both to the new app:
node install/install.mjs --only devops
```

What the installer creates: app `x_coax_merge`, table, columns, choices, MRQ numbering, script include, 2 business rules,
Scripted REST API, properties, GitHub connection alias + credential, 3 groups, role, user `svc_merge_gate` (random password),
the **Merge Gate Policy** decision table with its 8 rows plus a self-test, and the DevOps CV app **Patch Relay Merge Gate**
attached to your existing GitHub tool (same connection; no new tool).

Approvals run in script by default (`x_coax_merge.approval_engine = script`): one approval request per group member,
"anyone from each group" rollup. To use the Flow instead, build it from `servicenow/flow/`, then set the property to `flow`.

If the PDI refuses scope `x_coax_merge` (vendor prefix check), re-run with `SCOPE=x_<your company code>_merge`
and update the API path in `.github/workflows/merge-gate.yml`.

The manual steps below are the same thing done by hand. `servicenow/devops_cv/create_tool_and_app.js` (new tool) is superseded
by the installer, which reuses your existing tool.

---

Order matters: ServiceNow first (so the API exists), then GitHub.

## A. ServiceNow (PDI) — manual alternative

| # | What | File / where |
|---|---|---|
| 1 | Create scoped app **Merge Gate**, scope `x_coax_merge` | Studio / App Engine Studio |
| 2 | Groups, properties, role, integration user `svc_merge_gate` | `servicenow/setup/00_groups_properties_role.js` |
| 3 | Table `x_coax_merge_request` (extends task, prefix MRQ) | `servicenow/tables/01_create_merge_request_table.js` |
| 4 | Script Include `MergeGateUtil` | `servicenow/script_includes/MergeGateUtil.js` |
| 5 | GitHub token: **Connection & Credential alias** `GitHub` (type Connection and Credential, connection type HTTP). HTTP connection URL `https://api.github.com`; credential type **API Key**, value = fine-grained PAT with *Commit statuses: Read and write* on the repo (or a GitHub App token). Put the alias sys_id in `x_coax_merge.github_alias_sys_id` | Connections & Credentials |
| 6 | Business rule *Merge Request - GitHub status callback* | `servicenow/business_rules/merge_request_github_callback.js` |
| 7 | Scripted REST API **Merge Gate** + 2 resources + ACL | `servicenow/rest_api/` |
| 8 | Decision table **Merge Gate Policy**, then put its sys_id in `x_coax_merge.decision_table_sys_id` | `servicenow/decision_table/merge_gate_policy.md` |
| 9 | Flow **Merge Request Approval**, activate | `servicenow/flow/merge_request_approval_flow.md` |
| 10 | DevOps CV tool + application (dry run first) | `servicenow/devops_cv/create_tool_and_app.js` |
| 11 | Connect the tool, discover repo + `deploy-prod` workflow, attach to the app | DevOps workspace |

Smoke test the API from your laptop before wiring GitHub:

```bash
curl -u svc_merge_gate:'***' -H 'Content-Type: application/json' \
  -X POST https://<instance>.service-now.com/api/x_coax_merge/merge_gate/merge-requests \
  -d '{"repo":"luc289/patch-relay-merge-gate","pr_number":1,"head_sha":"'$(printf 'a%.0s' {1..40})'","base_branch":"main","author":"renovate[bot]","labels":["patch"],"paths_changed":["pom.xml"],"risk":"low"}'
```

Expect `approval_mode: "auto"` (row R5). The GitHub callback will fail with 422 on a fake SHA, which is fine for this test.

## B. GitHub

1. Create the repo (e.g. `luc289/patch-relay-merge-gate`) and push this folder.
2. Repository secrets:
   - `SN_INSTANCE_URL`, `SN_MERGE_GATE_USER` (= `svc_merge_gate`), `SN_MERGE_GATE_PASSWORD`
   - `SN_DEVOPS_INTEGRATION_TOKEN`, `SN_ORCHESTRATION_TOOL_ID` (from step A10–A11)
3. Run `scripts/apply-ruleset.sh luc289/patch-relay-merge-gate` — creates the ruleset (requires `servicenow/approval` + `test`), turns on **Allow auto-merge**, creates the labels.
4. Open a test PR. The `merge-gate` job sets `servicenow/approval = pending`, calls ServiceNow and enables auto-merge. When the approver approves `MRQ…` in ServiceNow, the status flips to `success` and GitHub merges the PR.
5. The merge to `main` triggers `deploy-prod`, where DevOps CV creates the production change.

> Required check names must have run at least once before GitHub offers them in the ruleset UI; the API (step 3) accepts them immediately.

## Security notes

- **Who can set the status.** Anyone with write access can call the statuses API and fake `servicenow/approval = success`. To lock it down, post statuses from a **GitHub App** and set `integration_id` on the required check in the ruleset, so only that app's status counts. A PAT cannot be pinned this way.
- **Approval is per commit.** A new push creates a new `MRQ` and cancels the old one, so an approval never carries over to unreviewed code.
- **Fail closed.** No decision row → fallback group. GitHub never sees `success` without an approval (auto rows are explicit policy).
- **Forks.** `pull_request` from forks gets no secrets, so the gate cannot be requested and the PR cannot merge. That is intended.
- **Integration user** is web-service-only and holds only `x_coax_merge.integration`. Prefer OAuth (client credentials) over basic auth in production.
- **Labels after approval.** Adding `sn:block` after approval does not revoke it; push a commit or close the PR.
