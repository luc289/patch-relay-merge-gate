# Merge gate FAQ

## Why is my PR waiting?

The `servicenow/approval` status stays `pending` until ServiceNow decides.
Open the MRQ record linked in the merge-gate run summary to see which rule applied.

## Which PRs skip human approval?

- Docs only, labelled `docs` and `risk:low` (rule R6).
- Low-risk bot patches (rule R5).
