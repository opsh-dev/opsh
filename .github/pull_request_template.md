## Summary

<!-- What changed, in one or two sentences? -->

## Motivation

<!-- Why is this needed? Link the issue or describe the problem. -->

## Changes

<!-- Bullet the important implementation and user-facing changes. -->

## Safety impact

- [ ] No change to target containment, capability policy, approvals, sudo
      prompting, redaction, audit, or host-key verification.
- [ ] Safety behavior changed. Explain the change, the new tests, and why it is
      safe.

Safety details:

<!-- If safety behavior changed, describe it here. Otherwise, delete this section. -->

## Verification

- [ ] `npm run typecheck`
- [ ] `npx tsc -p tsconfig.json --noEmit --noUnusedLocals --noUnusedParameters`
- [ ] `npm test`
- [ ] `npm run build` (required for TypeScript, imports, or packaging changes)
- [ ] `npm pack --dry-run` (required for packaging changes)
- [ ] TUI verified in a real terminal (required for UI changes)

Commands and results:

```text
Paste the relevant output or describe the manual checks.
```

## TUI verification

<!-- Required for UI changes. Delete this section otherwise. -->

- [ ] `80x24`
- [ ] Wide terminal
- [ ] Focus, keyboard, and mouse behavior
- [ ] Overlays, scrolling, and empty/loading states
- [ ] Theme switching
- [ ] Approval dialogs and `/hosts` forms

## Screenshots or recording

<!-- Add a terminal capture for visible UI changes. -->

## Related issues

<!-- Closes #... -->
