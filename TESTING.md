# Release acceptance

All fixtures are fictional and live exclusively in fresh temporary directories. Never run a cleanup or a UI seed against the default database or the live plugin page port. No production invitation, account or vault is created by this suite.

The five release scenarios, defined before the installed-payload run:

1. **End to end / default configuration:** empty installation; owner creates two vaults, adds a note and invitation; client redeems once, receives a personal code, sees only assigned vault, writes and exports; second sign-in works with the personal code.
2. **Least privilege and isolation:** unauthenticated, page-token-only, forged owner, reader, cross-vault note/history/index/export/import and disabled identities are all refused as appropriate; public-route allowlist excludes administration.
3. **Hostile data and exhaustion:** invalid/Unicode/traversal paths, raw HTML and unsafe URLs, oversized bodies/notes, duplicate imports, quota and rate limits do not execute content, overwrite notes, leak credentials or partially commit.
4. **Failure and concurrency:** an offline/expired/forbidden/conflicting save leaves the draft available for download; navigation requires save/discard; late reads do not switch the current vault/note; a crashed/restarted process preserves the SQLite state. A missing owner proof in production fails closed.
5. **Repeatability and portability:** a consumed invitation cannot be reused; access revocation invalidates existing sessions; history/trash/restore remain correct; export ZIP contains exact UTF-8 .md bytes and folders; re-import collision remains atomic; installed frozen payload (prefixed module names) and both FR/EN/light/dark/mobile pages are exercised.

## Commands

```sh
bun test backend.test.ts frontend.test.ts
bun package.ts
bun test
bunx --package typescript tsc --noEmit --strict --target ES2022 --module ESNext --moduleResolution bundler --lib ES2022,DOM,DOM.Iterable server/app.ts
ob-plugin validate .
ob-plugin install --path .
bun release-test.ts
ob-plugin doctor .
```

The TypeScript compiler is an optional development-only checker invoked via Bun's cache, not a runtime dependency. `release-test.ts` starts the installed server with temporary data, random test credentials and an ephemeral port, then stops its own child. Browser verification uses only the managed thread browser, never a second Chromium/CDP process.
