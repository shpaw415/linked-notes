# Linked Notes implementation contract

Original Markdown knowledge-base, inspired by Obsidian workflows, not an Obsidian fork or affiliated product. Shape: an app page plus a narrow authenticated public client surface; no MCP, AI, cron, provider, or dependencies. Bun + SQLite. Source UI is FR/EN and follows system theme.

## Ownership during construction
The authentication correction and exclusive editing split are specified in `AUTH-PASSWORD.md`. All tests use isolated temporary data; packaging, live data protection, installation and publication stay with the coordinator.

## Backend export
`createService({ dataDir: string, pageToken: string, ownerToken: string })` from `server/api.ts` returns `{fetch(req: Request): Promise<Response>, close(): void}`. It handles API routes only; all responses JSON, compact error `{error: string}` (stable English machine codes); no tokens or bodies logged. Expected errors use HTTP 400/401/403/404/409/413/429/503 as appropriate. JSON success objects below. Security headers no-store, nosniff, referrer-policy no-referrer, no CORS. Read request bodies with a real streamed byte limit (2 MiB max total; notes 256 KiB UTF-8). JSON writes require application/json. Synchronous SQLite transactions for redemption/import/notes revision+write+quota. Bind SQL parameters. Data directory 0700, database 0600 and private WAL/SHM via umask. Fail closed if real page token is configured but owner token is missing; dev open ONLY if pageToken is empty or dev-preview. No fixed dev incoming-header credential.

Page token (`x-open-bot-page-token`) proves proxy only and is REQUIRED in production. ALL `/api/*` routes additionally require the exact owner header `x-open-bot-owner-token`; public `/client-api/*` routes use `x-linked-notes-session` (never URL/cookie/Authorization because proxy strips those). Only register/login/reset-password are session-free. Invitations are single-use, expire after24h and authorize account creation with a chosen username/password; they are never normal login credentials. Passwords use salted Argon2id hashes, invitations/sessions use random32-byte secrets with SHA-256 hashes. No permanent access code is generated. Sessions expire after8h, max10/account, with immediate revocation. Login has persistent sliding limits60/minute globally and8/15min per normalized username; signup/reset have per-code throttles. Password work is asynchronously bounded with post-await credential/account rechecks. Owner revocation invalidates credential eligibility, sessions and pending invites. Max100 vaults,500 users,500 pending invites,2000 notes/vault,16MiB live+deleted+revision content/vault,30 revisions/note. Quota refusal remains atomic. Full credential, migration and race semantics are in `AUTH-PASSWORD.md`.

## Common routes (owner prefix `/api`, client prefix `/client-api`)
- GET `/vaults` -> `{vaults:[{id,name,role:"owner"|"editor"|"reader",noteCount,updatedAt}]}`. Owner sees all, clients only explicit active memberships.
- GET `/vaults/:vaultId/notes` -> `{notes:[{id,path,revision,updatedAt,deletedAt:null|number}],role}`. Includes trash metadata, not contents. Membership checked on EVERY request.
- GET `/vaults/:vaultId/notes/:noteId` -> `{note:{id,vaultId,path,content,revision,updatedAt,deletedAt:null|number}}`. Deny cross-vault IDs.
- POST `/vaults/:vaultId/notes` `{path,content}` -> `{note}` (201).
- PUT `/vaults/:vaultId/notes/:noteId` `{path,content,revision}` -> `{note}`. CAS revision, 409 `{error:"conflict"}`. Reader 403 for all mutations.
- DELETE `/vaults/:vaultId/notes/:noteId` `{revision}` -> `{note}` soft-delete; revision++, journal.
- POST `/vaults/:vaultId/notes/:noteId/restore` `{revision}` -> `{note}` restore; conflict on occupied path; revision++.
- GET `/vaults/:vaultId/notes/:noteId/history` -> `{revisions:[{id,path,revision,createdAt,actor}]}` (metadata).
- GET `/vaults/:vaultId/notes/:noteId/history/:revisionId` -> `{revision:{id,path,content,revision,createdAt,actor}}`.
- GET `/vaults/:vaultId/export` -> `{format:"linked-notes-v1",vault:{name},notes:[{path,content}]}` live Markdown only, no credentials, memberships or history. Limits guarantee <= 18 MiB. Client UI builds a standards-compliant ZIP of .md files locally.
- POST `/vaults/:vaultId/import` `{notes:[{path,content}]}` -> `{imported:number}`. Atomic, no overwrite; duplicate/colliding paths ->409. Max 100 files, 2 MiB total. `.md` only, canonical path validation no traversal, slash/backslash controls, absolute paths, duplicate normalized names, NUL, no browser HTML interpretation.
- GET `/vaults/:vaultId/index` -> `{notes:[{id,path,content,revision,updatedAt}]}` live notes for full-text search, tags, graph and backlinks; bounded by vault quota. Only after membership check. No server SSRF or arbitrary filesystem reads.

## Client auth
- POST `/client-api/register` `{code,username,password}` ->201 `{token,expiresAt,user:{id,label,username}}`. Consume a signup invitation once, atomically with unique username creation; invalid setup never consumes it.
- POST `/client-api/login` `{username,password}` -> same session object. Invalid credentials generic401. No invitation/access-code login.
- POST `/client-api/reset-password` `{code,username,password}` -> same session object; only a reset-purpose owner-issued invitation, preserving the existing username/identity.
- GET `/client-api/me` -> `{user:{id,label,username},expiresAt}`.
- POST `/client-api/logout` `{}` -> `{ok:true}`.
- POST `/client-api/change-password` `{currentPassword,newPassword}` -> `{ok:true}`; current session retained, other sessions and pending recovery invitations revoked. `/rotate-code` removed.

## Owner administration (`/api/admin`)
- GET `/state` -> `{vaults:[{id,name,noteCount,updatedAt}],users:[{id,label,disabled:boolean,username:null|string,needsSetup:boolean}],memberships:[{userId,vaultId,role}],invites:[{id,userId,label,vaultId,role,purpose:"signup"|"reset",expiresAt,usedAt:null|number,revoked:boolean}]}`. Never password hashes/secrets/session tokens.
- POST `/vaults` `{name}` -> `{vault}`201; PATCH `/vaults/:id` `{name}` -> `{vault}`.
- POST `/invites` `{label,vaultId,role:"reader"|"editor",userId?:string}` -> `{id,code,userId,expiresAt,purpose}`201. New/legacy unconfigured identities use signup; an existing username uses password reset. Optional existing userId preserves identity and memberships. Disabled users cannot be revived implicitly.
- DELETE `/invites/:id` `{}` -> `{ok:true}`.
- PATCH `/users/:id` `{disabled:boolean}` -> `{ok:true}`. Revocation immediate; re-enable does NOT restore old secrets; issue recovery invitation.
- PUT `/memberships` `{userId,vaultId,role:"reader"|"editor"}` -> `{ok:true}`; DELETE `/memberships` `{userId,vaultId}` -> `{ok:true}`.

All paths validated strictly and capped at 240 chars, UTF-8. Folder hierarchy represented by note paths, no empty folders. Rename retains stable ID and warns UI that links aren't auto-rewritten. Tags and wikilinks are parsed by frontend, missing/ambiguous links shown explicitly. Auth response no-store; no secret persistence in source/test reports. No user seed data on installation.
