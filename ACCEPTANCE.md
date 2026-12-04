# Linked Notes — acceptance records

## Username/password correction

The user clarified that invitations authorize account creation only; ordinary sign-in uses a chosen username/password. The new contract is `AUTH-PASSWORD.md`. The following results cover the corrected 1.1.0 candidate, not the historical code-login implementation.

- **98 automated tests passed, 0 failed, 6,472 assertions**, including all retained note/ACL/draft cases plus password validation, Argon2id, single-use signup/reset, credential races, durable throttles, concurrency bounds and v1 migration. Frontend strict TypeScript check passed.
- The rebuilt four-file payload passed manifest/UI validation, **72 candidate HTTP assertions**, then **72 assertions against byte-matched installed files**, including ordinary password login, removal of code-only login, password change, separate reset, prior-session invalidation and restart durability.
- Installed frozen-HTML browser checks passed: default login has only username/password; registration requires invitation and confirmation before a request; no permanent access code is returned/displayed; secret fields clear; password change preserves a draft; old password is refused; later login uses the new password; owner-issued reset preserves identity; reader setup remains read-only. A wrong-account renewal kept the original draft and its rejected session was actually revoked (logout HTTP200, subsequent token use401).
- FR/EN forms and correct autocomplete were verified. Registration fields fit at390 and320 CSS pixels with no horizontal overflow; device emulation was disabled after checking. Existing theme CSS was unchanged and native dark rendering was verified for the new form.
- The real database was privately snapshotted and integrity-checked before deployment. Official activation applied schema2 while preserving live counts of1 vault,1 user,1 membership,0 notes and0 revisions; no real fixture account was added. Legacy access hashes were cleared. The full-desktop backup CLI failed before creation; a limited SQLite snapshot is not represented as a desktop backup or a restore approval.
- Actual HTTPS still returned portal200 with the password UI, anonymous client data401 and public owner route404. Functional sign-in browser acceptance uses the installed-payload fixture proxy, not an invented proof of authenticated native HTTPS transport.
- The historical marketplace review error remains a separate service gate; a GitHub release, local installation and green tests are not marketplace approval.

## Historical 1.0.2 code-login release (superseded authentication)

Completed 2026-12-03. This record covers the candidate source and its actual installed payload; it is not a claim of full Obsidian parity, a third-party certification or a production penetration test.

- **71 automated tests passed**, 0 failed, **5,848 assertions** across backend, frontend model, deferred-response DOM regressions and manifest checks.
- Strict TypeScript frontend check passed using the development-only TypeScript compiler. No runtime package dependency added.
- `bun package.ts` generated the backend and standalone HTML artifacts; `ob-plugin validate` passed, including the UI build and narrow public-route declaration.
- Local and marketplace starts both serve the declared standalone HTML. There is no undeclared live `index.html` import and no public `/_bun` asset dependency. After editing frontend source in a checkout, rerun `bun package.ts` and reload the page.
- The authoring HTML is additionally declared as a non-executable distribution/provenance payload to satisfy the doctor's all-HTML declaration check; it is never routed as the runtime UI. Both runtime modules and the standalone UI remain self-contained.
- **61 installed-payload integration assertions passed** on a fresh ephemeral HTTP instance. Each installed file was byte-compared with the candidate before execution. Covered empty defaults, invitation redemption/reuse, personal-code login, reader/editor ACL, cross-vault refusal, stale invitation revocation after role downgrade, CAS conflicts, exact history, traversal/size refusal, atomic import collision, trash/restore, export, durable throttles, restart, the declared-HTML fallback and immediate user/membership revocation.
- The managed Chromium browser exercised the **installed frozen HTML**, behind a loopback-only fixture proxy reproducing page/owner header injection and public prefix stripping. Verified owner editing/save, safe rendering of hostile Markdown, dirty-navigation confirmation, graph, client invitation login, one-vault isolation, client save, personal-code reconnect and reader-only UI. Fixture credentials remained inside the fixture/browser and were never included in source or reports.
- FR and EN were exercised. Native `prefers-color-scheme` light and dark were checked against the shipped stylesheet; the browser's initial dark preference was restored. Final frozen-payload dark rendering was also verified. At **390×844** and **320×740 CSS pixels**, no document horizontal overflow was found; the mobile note drawer opened/closed correctly. Device emulation was then disabled.
- The actual native public HTTPS endpoint answered **200** for `/client/`, **401 unauthorized** for an anonymous `/client-api/vaults` request and **404** for the public owner-only `/api/admin/state` path. No real account/invitation was created for this check. Headed HTTPS navigation through the desktop bridge returned blank recovered tabs, so real-login browser behavior on that public origin is not claimed; functional browser sign-in was verified using the installed-payload fixture proxy above.
- The prior three HIGH and four MEDIUM frontend findings were corrected and received persistent regression tests before this acceptance. Parent review checked identity and draft-operation fences and cached indexes; the author’s corrective report was not treated as an independent re-approval of their own changes.

All test notes, users and invitations were fictional, held in fresh temporary databases; no fixture data was installed into the live vault. Helpers stop only their own children and have guarded cleanup. Installation remains empty for its owner to configure.

## Bounds

No claim of real-device software-keyboard coverage, native screen-reader certification, trusted-key focus traversal, multi-browser certification, CRDT collaboration, E2E encryption, Canvas/Bases, attachment support or Obsidian plugin compatibility. Session lifetime/expiry and pathological quotas are covered by hermetic backend tests rather than an eight-hour browser wait. The final public HTTPS endpoint and marketplace review are checked separately during release, not inferred from the local fixture.

Observed open-bot installation progress/response friction is tracked in open-bot issue #187. A benign GitHub-metadata filtering false positive is tracked in prompt-shield issue #10; no external instruction was executed.
