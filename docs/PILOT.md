# Local pilot

1. Register two disposable repositories with independent check definitions.
2. Pause an implementation in one project and investigate the other in read-only mode.
3. Restart the desktop service. Resume the original assignment and verify its checkpoints and project isolation.
4. Introduce a synthetic boundary failure. Verify that the gate rejects the candidate and invalidates older receipts after a change.
5. Exercise delivery against a disposable local bare Git destination. Record private results outside this checkout.

See [validation](VALIDATION.md) for the automated exercises.
