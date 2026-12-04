# Release acceptance

All fixtures are fictional and live exclusively in fresh temporary directories. Never run a cleanup or a UI seed against the default database or the live plugin page port. No production invitation, account or vault is created by this suite.

The five release scenarios, defined before the installed-payload run:

1. **End to end / default configuration:** empty installation; owner creates two vaults, a note and invitation; client creates an account with that one-time code plus a chosen username/password, sees only the assigned vault, writes and exports. Later sign-in uses username/password, never the invitation or a personal access code. Confirmation mismatch and unavailable username preserve the invitation.
2. **Least privilege and isolation:** unauthenticated, page-token-only, forged owner, reader, cross-vault note/history/index/export/import and disabled identities are all refused as appropriate; public-route allowlist excludes administration.
3. **Hostile data and exhaustion:** invalid/Unicode/traversal paths, raw HTML and unsafe URLs, oversized bodies/notes, duplicate imports, quota and rate limits do not execute content, overwrite notes, leak credentials or partially commit.
4. **Failure and concurrency:** an offline/expired/forbidden/conflicting save leaves the draft available for download; navigation requires save/discard; late reads do not switch the current vault/note; a crashed/restarted process preserves the SQLite state. A missing owner proof in production fails closed.
5. **Repeatability and portability:** a consumed signup/reset code cannot be reused; Argon2id hashes only; wrong/changed/disabled credentials refused; password change/reset invalidates prior sessions as documented; pending verification cannot outrun revocation. The v1 migration preserves identities, vaults, memberships and note history while removing legacy-code login. Existing history/trash/restore/ZIP/import semantics, prefixed installed modules and FR/EN/light/dark/mobile remain covered.

## Commands

```sh
bun test backend.test.ts password.test.ts frontend.test.ts ui.test.ts
bun package.ts
bun test
bun release-test.ts --source
bunx --package typescript tsc --noEmit --strict --target ES2022 --module ESNext --moduleResolution bundler --lib ES2022,DOM,DOM.Iterable server/app.ts
ob-plugin validate .
ob-plugin install --path .
bun release-test.ts
ob-plugin doctor .
```

The TypeScript compiler is an optional development-only checker invoked via Bun's cache, not a runtime dependency. `release-test.ts` starts the installed server with temporary data, random test credentials and an ephemeral port, then stops its own child. Browser verification uses only the managed thread browser, never a second Chromium/CDP process.
