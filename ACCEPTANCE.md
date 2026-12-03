# Linked Notes 1.0.1 — acceptance record

Completed 2026-12-03. This record covers the candidate source and its actual installed payload; it is not a claim of full Obsidian parity, a third-party certification or a production penetration test.

- **71 automated tests passed**, 0 failed, **5,847 assertions** across backend, frontend model, deferred-response DOM regressions and manifest checks.
- Strict TypeScript frontend check passed using the development-only TypeScript compiler. No runtime package dependency added.
- `bun package.ts` generated the backend and standalone HTML artifacts; `ob-plugin validate` passed, including the UI build and narrow public-route declaration.
- Local and marketplace starts both serve the declared standalone HTML. There is no undeclared live `index.html` import and no public `/_bun` asset dependency. After editing frontend source in a checkout, rerun `bun package.ts` and reload the page.
- **61 installed-payload integration assertions passed** on a fresh ephemeral HTTP instance. Each installed file was byte-compared with the candidate before execution. Covered empty defaults, invitation redemption/reuse, personal-code login, reader/editor ACL, cross-vault refusal, stale invitation revocation after role downgrade, CAS conflicts, exact history, traversal/size refusal, atomic import collision, trash/restore, export, durable throttles, restart, the declared-HTML fallback and immediate user/membership revocation.
- The managed Chromium browser exercised the **installed frozen HTML**, behind a loopback-only fixture proxy reproducing page/owner header injection and public prefix stripping. Verified owner editing/save, safe rendering of hostile Markdown, dirty-navigation confirmation, graph, client invitation login, one-vault isolation, client save, personal-code reconnect and reader-only UI. Fixture credentials remained inside the fixture/browser and were never included in source or reports.
- FR and EN were exercised. Native `prefers-color-scheme` light and dark were checked against the shipped stylesheet; the browser's initial dark preference was restored. Final frozen-payload dark rendering was also verified. At **390×844** and **320×740 CSS pixels**, no document horizontal overflow was found; the mobile note drawer opened/closed correctly. Device emulation was then disabled.
- The actual native public HTTPS endpoint answered **200** for `/client/`, **401 unauthorized** for an anonymous `/client-api/vaults` request and **404** for the public owner-only `/api/admin/state` path. No real account/invitation was created for this check. Headed HTTPS navigation through the desktop bridge returned blank recovered tabs, so real-login browser behavior on that public origin is not claimed; functional browser sign-in was verified using the installed-payload fixture proxy above.
- The prior three HIGH and four MEDIUM frontend findings were corrected and received persistent regression tests before this acceptance. Parent review checked identity and draft-operation fences and cached indexes; the author’s corrective report was not treated as an independent re-approval of their own changes.

All test notes, users and invitations were fictional, held in fresh temporary databases; no fixture data was installed into the live vault. Helpers stop only their own children and have guarded cleanup. Installation remains empty for its owner to configure.

## Bounds

No claim of real-device software-keyboard coverage, native screen-reader certification, trusted-key focus traversal, multi-browser certification, CRDT collaboration, E2E encryption, Canvas/Bases, attachment support or Obsidian plugin compatibility. Session lifetime/expiry and pathological quotas are covered by hermetic backend tests rather than an eight-hour browser wait. The final public HTTPS endpoint and marketplace review are checked separately during release, not inferred from the local fixture.

Observed open-bot installation progress/response friction is tracked in open-bot issue #187. A benign GitHub-metadata filtering false positive is tracked in prompt-shield issue #10; no external instruction was executed.
