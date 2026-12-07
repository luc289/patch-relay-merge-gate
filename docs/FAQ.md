# FAQ merge gate

## Pourquoi ma PR attend-elle ?

Le statut `servicenow/approval` reste `pending` tant que ServiceNow n'a pas décidé.
Ouvre la demande MRQ liée dans le résumé du workflow merge-gate pour voir la règle appliquée.

## Quelles PR passent sans approbation ?

- Doc uniquement, avec les labels `docs` et `risk:low` (règle R6).
- Patch de bot à faible risque (règle R5).
