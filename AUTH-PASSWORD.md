# Correction utilisateur — invitation pour inscription, puis identifiant/mot de passe

This contract supersedes the credential sections in API.md. The owner/dashboard proof, all vault ACL, note data, revisions, session transport and async UI ownership fences remain unchanged.

## Exclusive work split
- Backend worker: server/api.ts, server/store.ts, server/security.ts, backend.test.ts, plus new server/credentials.ts and password.test.ts as needed. No other files.
- Frontend worker: server/login.ts, server/admin.ts, server/app.ts, server/ui.ts, ui.test.ts, ui-test-dom.ts. No other files.
- Parent: packaging, manifest, docs, source entry, release/browser integration helpers, backup/deployment, Git/release and final verification. No worker installs, builds runtime artifacts, touches live data, commits/publishes, uses a browser or starts more workers.

## Public authentication
- POST `/client-api/register` `{code,username,password}` -> 201 `{token,expiresAt,user:{id,label,username}}`. Code is a single-use 24h signup invitation. User chooses the username/password at account creation. There is NEVER a generated personal access code.
- POST `/client-api/login` `{username,password}` -> 200 same session object. Code-only login is removed/refused. Generic 401 `unauthorized` for wrong, missing, disabled or revoked credentials, no username enumeration in login.
- POST `/client-api/reset-password` `{code,username,password}` -> 200 same session object, only an owner-issued reset-purpose invitation, correct existing username. Preserve identity and memberships, invalidate old sessions/password and consume the reset code once. Signup codes cannot reset an existing credentialed account; reset codes cannot create or rename one.
- POST `/client-api/change-password` `{currentPassword,newPassword}` -> `{ok:true}` with current authenticated session; verify current password, replace the hash, increment credential version, revoke OTHER sessions and pending reset/signup invitations for that account. Wrong current password -> generic401, no mutation. Remove `/rotate-code`.
- `/me` user now includes username. Session stays in module memory, SHA-256 hash only in DB, `x-linked-notes-session`, 8h lifetime, no cookies or persistent browser secrets. Account switching/renewal must remain identity safe.

## Validation and password security
- Username: trim, ASCII lowercase, 3–40 characters, `[a-z0-9][a-z0-9._-]{2,39}`. Case-insensitive global unique name, canonical lowercase returned. Invalid ->400 `invalid_username`; duplicate at signup ->409 `username_unavailable`, invitation remains usable with another username.
- Password: preserve exact input (never trim), well-formed Unicode, 12–256 Unicode characters and <=1024 UTF-8 bytes. Invalid ->400 `invalid_password`. No arbitrary composition rules.
- Use Bun.password async Argon2id with memoryCost=65536 KiB, timeCost=3 (explicit); salted encoded hashes only. Unknown usernames follow a dummy-hash verification path. Limit concurrent hash/verify work (at most 2, bounded queue or fail429) to prevent memory exhaustion. No new dependency.
- Keep existing persistent sliding global limit60/minute before body parsing; per-username login limit8/15min and per-invitation enrollment/reset limit8/15min. Hash throttle keys; never record passwords/request bodies. Password changes also need bounded attempts by account.
- All async verification/hashing uses snapshots and authoritative rechecks after await and inside the final SQL transaction: account status, credential version/hash, code validity/purpose, current session and memberships. No async hash inside a SQLite transaction. Revocation/reset/change during a pending verify must not issue a new stale session. Duplicate username and single-use code races must roll back atomically.

## Owner invitations and migration
- Keep existing POST `/api/admin/invites` fields `{label,vaultId,role,userId?}`. New/legacy unconfigured identity gets `purpose:"signup"`; an existing username gets `purpose:"reset"`. Return/store purpose in invite metadata, never a password. Username is chosen by the client at signup, not by the administrator.
- Admin state users add `{username:null|string,needsSetup:boolean}`; invites add purpose. Owner UI labels new invitation as account creation and existing account invitation as password reset. Disabled users must first be explicitly re-enabled.
- Nondestructive SQLite v1 -> v2 migration: add username/passwordHash/credentialVersion and invite purpose without losing users, vaults, memberships, notes/history/trash. Null usernames remain valid legacy/pending identities. Invalidate old accessHash credentials and sessions; do not delete note data or old users. Existing unconfigured identities need a new signup invitation, retaining their ID and memberships. Old unused invitations can remain signup-purpose if otherwise valid; previously consumed codes cannot be reused.
- Disabling invalidates sessions, credential eligibility, pending invitations and credential version; preserve the reserved username, and require a reset after re-enabling. Membership changes still revoke pending invitations for that exact user/vault, as before.

## Frontend
- Default screen: Connexion / Sign in with username + password (autocomplete username/current-password). Separate explicit Créer mon compte / Create account form: invitation code + chosen username + password + confirmation (autocomplete new-password). No personal-code popup/copy/download and no invitation field in ordinary login.
- A password-reset form accepts an owner-issued single-use recovery code, existing username, new password + confirmation. Explain contact administrator; no email integration required.
- My access: signed-in username, reauthentication with username/password, password change with current/new/confirmation, logout. Do not persist secrets or expose them in DOM summaries/logs. Clear successful form secrets. Preserve draft/identity/late-response protections.
- Update FR/EN labels and admin account statuses. Preserve theme/mobile behavior, invitation pagination and all non-auth note features.

## Acceptance
Existing backend/UI tests must be updated to the new explicit protocol, not deleted or weakened. Add Argon2 format/no-plaintext persistence, password validation, case normalization/uniqueness, atomic failed signup, replay/expiry/purpose mismatch, normal re-login, wrong password, reset/change/revocation races, v1 migration preserving existing data, legacy-code rejection, throttles/concurrency bounds and registration/login/reset/change frontend regressions. All data temporary; no live user/secret in source or tests. Parent alone backs up and installs after source tests pass.
