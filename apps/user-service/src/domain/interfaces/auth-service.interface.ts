export interface IAuthService {
  deleteUserRoles(userId: string): void;
  assignRole(userId: string, roleName: string): Promise<void>;
  banUser(userId: string): Promise<void>;
  unbanUser(userId: string): Promise<void>;
  /** Best effort: never throws, the auth cache entry still expires by its TTL. */
  invalidateCachedUser(userId: string): Promise<void>;
}
