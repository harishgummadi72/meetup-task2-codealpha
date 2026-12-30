/**
 * @meetup/server
 * Entrypoint bridging the Meetup Express API router, auth middleware,
 * security helpers, and PostgreSQL workspace seeding utilities.
 */

export { createApiRouter } from '../../../src/server/routes.ts';
export {
  resolveUserFromToken,
  requireAuth,
  requireAdmin,
} from '../../../src/server/auth.ts';
export type { AppUser, AuthRequest } from '../../../src/server/auth.ts';
export {
  hashPassword,
  verifyPassword,
  createOpaqueToken,
  hashToken,
  UPLOAD_ROOT,
  ensureUploadRoot,
  resolveSafeUploadPath,
  logAudit,
  sanitizeCsvOrFilename,
} from '../../../src/server/security.ts';
export {
  DEMO_AVATARS,
  seedDemoPeers,
  ensureDemoWorkspaceData,
} from '../../../src/server/seed.ts';
