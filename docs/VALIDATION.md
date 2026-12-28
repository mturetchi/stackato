# Validation

Run `npm test`, `npm run build` and `npm run test:browser` to exercise the public fixtures. Browser tests require Chrome. Run `npm run test:integration` and `npm run test:quality` with a local Hermes runtime to exercise the Kanban handoffs and local Git delivery. These scripts create disposable repositories.

Use `STACKATO_PILOT=1 npm test` for optional discovery on locally registered checkouts. Keep results and artifacts on the workstation. The suite does not authorize remote publishing or model inference.
