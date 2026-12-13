# Final verification after all phases

Use throwaway Git repositories, scratch BUDDY_DATA_DIR and isolated CLI settings. Keep real projects, credentials and raw transcripts out of test artifacts. Record platform, versions and results here. Live model tests need separate authorization under the offline rule.

## Phase 1 - Codex signals

- [ ] Compare the running CLI daemon with a separate stdio server. Check whether the local proxy can observe an existing thread without starting, resuming or changing it.
- [ ] Test absent, disabled, untrusted, trusted and modified hooks. Verify monitoring still works without hooks and BuildSpace never grants trust or answers a prompt.
- [ ] Observe a real permission request. Test approval and denial separately, including denial without a post-tool event. Check one amber alert, terminal focus and prompt clearing.
- [ ] Ask a question requiring user input. Verify its wording and status differ from a permission request and clear after answering.
- [ ] Run a successful edit and command, a failure, and an interruption. Compare the activity timeline, last reply, review flag and notifications. Save only sanitized event shapes.
- [ ] Start and finish a helper. Check parent association and no extra top-level row.
- [ ] Run two sessions in one folder, then reconnect to one. Verify distinct identities, quiet turns, duplicate resume attempts and behavior with and without the daemon.
- [ ] Check merged sidebar rows, closed-tab and app-quit warnings, reopening during an update prompt and long-idle history.
- [ ] Repeat the protocol probe and live checks on a real Mac, including process matching and login shell behavior.

## Phase 2 - Shared sessions

- [ ] Compare Claude interactive, Claude background and Codex sessions in the same project. Check action availability as each starts, waits, finishes and stops.
- [ ] Test each CLI alone, both installed and neither installed. Interrupt one provider's monitoring, then restore it. Confirm the other stays usable and no stale controls remain.
- [ ] Verify that missing status data is neutral in the sidebar, tabs and constellation. Verify existing manual confirmation cards and review reset behavior.
