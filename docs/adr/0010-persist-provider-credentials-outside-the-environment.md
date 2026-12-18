---
status: amended by ADR-0013, ADR-0031, ADR-0060 and ADR-0070
---

# Persist provider credentials outside the environment

Mitome stores provider Credentials in `<config-dir>/auth.json` with mode 0600, one Credential per provider id and a single account per provider. OAuth refresh tokens rotate, so every refresh rewrites the file atomically under a cross-process file lock; two concurrent `mitome` processes must never race a rotating refresh token. `mitome auth logout` deletes the provider's entry. Credential storage is independent of conversation and execution storage; [ADR-0056](0056-separate-history-compaction-and-execution-recovery.md) supersedes the original MVP's no-history-persistence scope. These credential guarantees remain required during the native redesign.

[ADR-0060](0060-load-one-configuration-and-keep-logins-out-of-it.md) moves the file from the config directory to the state directory; the guarantees above are unchanged.

[ADR-0070](0070-configure-credentials-per-provider-by-method.md) replaces the one provider-keyed file and `mitome auth logout` deleting an entry of it: a stored API key is a file of its own in `<state directory>/secrets/`, and the Codex sign-in is the `auth.json` of a Codex home in Codex's own shape, which `codex login` writes and `codex logout` removes. What still holds is the refresh: Mitome rewrites a file it refreshes atomically, readable by its owner only, under a cross-process lock, so two `mitome` processes never race a rotating refresh token.
