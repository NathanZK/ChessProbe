# Task handoff template

Fill this in before `/clear` or before moving a task to a new session. Keep it under a screen.
Save it outside version control (for example `.agent-workflow/handoff.md`, which is ignored).

```markdown
# Handoff: <task, issue number>

Goal: <one sentence>
Done when: <observable check, and the command that proves it>
Branch: <name> at <commit>

## Done and verified
- <item> (verified by <command or observation>)

## Not done or not verified
- <item>

## Decisions already made (do not reopen)
- <decision>: <reason>

## Files that matter
- <path:line>: <why>

## Next step
<the single next action>
```

Start the next session with: `Read .agent-workflow/handoff.md and do the next step.`
