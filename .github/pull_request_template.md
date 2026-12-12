## Summary

<!-- What changed, and why? Link the issue if there is one. -->

## Changes

<!-- Bullet the important implementation, user-facing, and documentation changes. -->

## Safety impact

- [ ] No change to target containment, capability policy, approvals, sudo prompting, redaction, audit, or host-key verification.
- [ ] Safety behavior changed. Explain the change, its tests, and why it is safe.

<!-- If safety behavior changed, describe it here. -->

## Verification

- [ ] `npm run typecheck`
- [ ] `npx tsc -p tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters`
- [ ] `npm test`
- [ ] `npm run build` and `npm pack --dry-run` for packaging changes
- [ ] TUI checked at `80x24` and a wide terminal for UI changes

Commands and results:

```text
```

## Related issues

<!-- Closes #... -->
