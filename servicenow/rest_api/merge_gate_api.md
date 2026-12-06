# Scripted REST API: Merge Gate

| Field | Value |
|---|---|
| Name | Merge Gate |
| API ID | `merge_gate` |
| Scope | x_coax_merge |
| Base path | `/api/x_coax_merge/merge_gate` |
| Versioning | none (path is `/api/x_coax_merge/merge_gate/merge-requests`) |
| Authorization | *Requires authentication* = true, *Requires ACL authorization* = false; each resource checks role `x_coax_merge.integration` in script |

## Resources

| Name | Method | Relative path | Script |
|---|---|---|---|
| Create merge request | POST | `/merge-requests` | `post_merge_request.js` |
| Get merge request | GET | `/merge-requests` (query `repo`, `pr`) | `get_merge_request.js` |

Both resources return 403 if the caller lacks `x_coax_merge.integration` (admin passes).

## Contract — POST `/merge-requests`

Request:

```json
{
  "repo": "luc289/patch-relay-merge-gate",
  "pr_number": 12,
  "head_sha": "3f1c0d9b7a0e4c2f8e1a5b6c7d8e9f00112233aa",
  "title": "Bump log4j-core 2.24.1 -> 2.24.3",
  "author": "renovate[bot]",
  "base_branch": "main",
  "head_branch": "renovate/log4j",
  "pr_url": "https://github.com/luc289/patch-relay-merge-gate/pull/12",
  "run_url": "https://github.com/.../actions/runs/123",
  "event": "opened",
  "labels": ["patch", "risk:low"],
  "paths_changed": ["pom.xml"],
  "risk": "low"
}
```

Required: `repo`, `pr_number`, `head_sha`, `base_branch`. `risk` ∈ `low|moderate|high` (default `low`).

Responses:

| HTTP | When |
|---|---|
| 201 | Record created |
| 200 | Same repo + PR + SHA already exists (idempotent replay); existing record returned |
| 400 | Validation error (`errors[]`) |
| 401/403 | Auth / ACL |

```json
{
  "result": {
    "sys_id": "…",
    "number": "MRQ0001004",
    "record_url": "https://<instance>.service-now.com/nav_to.do?uri=x_coax_merge_request.do?sys_id=…",
    "approval_mode": "auto | group | deny | pending",
    "approval": "approved | requested | rejected | not requested",
    "approver_group": "Patch Relay Change Approvers",
    "secondary_group": "",
    "decision_rule": "R4 bot patch low risk",
    "created": true
  }
}
```

`approval_mode` is `pending` only when `x_coax_merge.decide_in_api=false` (the flow decides).

## Contract — GET `/merge-requests?repo=owner/name&pr=12`

Returns the latest record for that PR in the same shape (404 if none).
