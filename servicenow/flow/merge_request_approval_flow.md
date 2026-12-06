# Flow: Merge Request Approval

Workflow Studio → New flow, scope **Merge Gate**, run as **System user**.

## Trigger

- **Created** on `x_coax_merge_request`
- Condition: `Active is true`

## Variant A — decision already made by the REST API (default, `x_coax_merge.decide_in_api = true`)

The record arrives with `approval_mode`, `approver_group`, `secondary_group` set, and `approval` already `approved` / `rejected` for auto / deny. The business rule has already told GitHub. The flow only handles the group path.

1. **If** `Trigger ▸ Merge Request ▸ Approval mode` is `group`
   1. **If** `Secondary group` is empty
      - **Ask for Approval** — Record: trigger record, Table: `x_coax_merge_request`, Approval field: `Approval`
        - Rules: *Approve when* **Anyone approves** from **Group** = `Approver group` (data pill)
        - *Reject when* **Anyone rejects**
        - Due date: optional, e.g. 3 days → action on timeout: Reject
   2. **Else**
      - **Ask for Approval** — same record/field
        - Rules: **Anyone approves** from `Approver group` **AND** **Anyone approves** from `Secondary group`
        - *Reject when* **Anyone rejects**
   3. **Update Record** — trigger record: `State` = Closed Complete (approved) or Closed Incomplete (rejected), using the *Approval State* output of the step above.
2. **Else** (auto / deny) — **Update Record**: `State` = Closed Complete if Approval is approved, otherwise Closed Incomplete.

Ask for Approval writes `approval` on the record → the async business rule posts `success` / `failure` to GitHub.

## Variant B — decision in the flow (`x_coax_merge.decide_in_api = false`)

Insert before step 1:

0. **Make a decision** — Decision table: *Merge Gate Policy*. Inputs:
   - Repo = `Trigger ▸ Repo`
   - Base branch = `Trigger ▸ Base branch`
   - Paths changed = `Trigger ▸ Paths changed`
   - Labels = inline script `return ',' + (fd_data.trigger.current.labels || '') + ',';`
   - Author = `Trigger ▸ Author`
   - Risk = `Trigger ▸ Risk`
0b. **Update Record** (trigger record): `Approval mode`, `Approver group`, `Secondary group` from the decision outputs; `Approval` = approved if mode is auto, rejected if deny, requested if group.
   - If the decision returns nothing, set Approval mode = group, Approver group = *Patch Relay Change Approvers* (fail closed).

Then continue with step 1 using the decision outputs instead of the record fields.

## Optional: Flow-native callback instead of the business rule

If you prefer the GitHub call inside Flow, create action **Set GitHub Commit Status**:

- Inputs: `repo`, `sha`, `state`, `description`, `target_url`
- **REST step**: Connection alias = *GitHub* (`x_coax_merge.GitHub`), Method POST,
  Resource path `/repos/${repo}/statuses/${sha}`,
  Headers `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`,
  Body `{"state":"${state}","context":"servicenow/approval","description":"${description}","target_url":"${target_url}"}`
- Call it after each approval outcome and deactivate the business rule — keep only one callback path.
