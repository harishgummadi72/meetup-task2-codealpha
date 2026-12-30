# Meetup

AI-powered real-time video conferencing and collaboration platform built with React, Vite, Express, Socket.IO, Cloud SQL PostgreSQL (Drizzle ORM), and Gemini.

## Monorepo Workspace Structure

```text
apps/
  web/        (@meetup/web)    — React + Vite frontend workspace entrypoint
  server/     (@meetup/server) — Express API, auth, security, and Socket.IO backend entrypoint
packages/
  shared/     (@meetup/shared) — Brand tokens (#CFFF74 / #2F3A1D), shared types, and pure logic
  db/         (@meetup/db)     — Drizzle ORM PostgreSQL client & schema (`users`, `sessions`, and 17 collaboration tables)
```

The root `package.json`, `vite.config.ts`, `server.ts`, and `src/` remain the active AI Studio runtime entrypoints so the hosted preview and production build run without interruption.

## Database & ORM

Cloud SQL in AI Studio uses **PostgreSQL with Drizzle ORM** (rather than Prisma). The active schema lives in `src/db/schema.ts` and is re-exported by `@meetup/db/schema`:

- **`users`**: UUID primary key, unique `uid`, unique `email`, `password_hash`, `name`, `title`, `department`, `avatar_url`, `role`, `status`, `auth_provider`, `email_verified`, verification/reset token columns, timestamps, and indexes.
- **`sessions`**: UUID primary key, `user_id` foreign key referencing `users.id` (cascade delete), unique `token_hash`, `user_agent`, `expires_at`, `created_at`, and user index.
- Plus 17 collaboration tables for meetings, participants, invitations, chat, whiteboards, shared files, transcripts, speakers, AI notes, action items, note shares, transcription consents, notifications, audit logs, and abuse reports.

## Connection & Security

- Database pooling in `src/db/index.ts` reads discrete `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME` parameters with lazy connections.
- Password hashing uses `scrypt` with timing-safe verification; opaque session tokens are stored hashed (`sha256`).
- Media paths use WebRTC DTLS-SRTP transport encryption (distinct from full multi-party end-to-end encryption).
