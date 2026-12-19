import { AppDataSource } from '../../infrastructure/db/data-source';
import { User } from '../../domain/entities/User';
import { Session } from '../../domain/entities/Session';
import { UserRole } from '../../domain/entities/UserRole';
import { Role } from '../../domain/entities/Role';
import { Project } from '../../domain/entities/Project';
import { ProjectMember } from '../../domain/entities/ProjectMember';
import { hashPassword, verifyPassword } from '../../infrastructure/security/password';
import { hashToken, randomToken } from '../../infrastructure/security/tokens';
import { IsNull } from 'typeorm';

function authError(statusCode: number, message: string) {
  const error: any = new Error(message);
  error.statusCode = statusCode;
  return error;
}

export class AuthService {
  private userRepo = AppDataSource.getRepository(User);
  private sessionRepo = AppDataSource.getRepository(Session);
  private roleRepo = AppDataSource.getRepository(Role);
  private userRoleRepo = AppDataSource.getRepository(UserRole);

  async register(email: string, password: string) {
    const existing = await this.userRepo.findOneBy({ email });
    if (existing) throw new Error('Email already registered');

    if (!(await this.isRegistrationAllowed())) {
      throw new Error('Public registration is disabled');
    }

    const passwordHash = await hashPassword(password);
    const user = await this.userRepo.save(this.userRepo.create({ email, passwordHash, active: true }));

    const defaultRoleName = await this.resolveDefaultRoleName();
    const defaultRole = await this.roleRepo.findOneBy({ name: defaultRoleName });
    if (defaultRole) {
      await this.userRoleRepo.save(this.userRoleRepo.create({ user, role: defaultRole }));
    }

    return user;
  }

  private async isRegistrationAllowed() {
    const usersCount = await this.userRepo.count();
    if (usersCount === 0) return true;
    return String(process.env.ALLOW_PUBLIC_REGISTRATION || 'true').toLowerCase() === 'true';
  }

  private async resolveDefaultRoleName() {
    if (process.env.DEFAULT_USER_ROLE) {
      return process.env.DEFAULT_USER_ROLE;
    }
    const adminRole = await this.roleRepo.findOneBy({ name: 'admin' });
    const superadminRole = await this.roleRepo.findOneBy({ name: 'superadmin' });
    const adminCount = adminRole ? await this.userRoleRepo.count({ where: { role: { id: adminRole.id } } }) : 0;
    const superadminCount = superadminRole ? await this.userRoleRepo.count({ where: { role: { id: superadminRole.id } } }) : 0;
    const privilegedCount = adminCount + superadminCount;

    if (privilegedCount === 0) {
      return 'admin';
    }

    return 'readonly';
  }

  async authenticate(email: string, password: string) {
    const user = await this.userRepo.findOneBy({ email });
    if (!user || !user.active) return null;
    return (await verifyPassword(user.passwordHash, password)) ? user : null;
  }

  async changeEmail(userId: string, currentPassword: string, email: string) {
    const user = await this.userRepo.findOneBy({ id: userId });
    if (!user) throw authError(404, 'user not found');
    if (!(await verifyPassword(user.passwordHash, currentPassword))) {
      throw authError(401, 'invalid current password');
    }

    const normalizedEmail = email.trim();
    const existing = await this.userRepo.findOneBy({ email: normalizedEmail });
    if (existing && existing.id !== user.id) {
      throw authError(409, 'email already registered');
    }

    user.email = normalizedEmail;
    return this.userRepo.save(user);
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    currentAccessToken?: string,
  ) {
    const user = await this.userRepo.findOneBy({ id: userId });
    if (!user) throw authError(404, 'user not found');
    if (!(await verifyPassword(user.passwordHash, currentPassword))) {
      throw authError(401, 'invalid current password');
    }

    user.passwordHash = await hashPassword(newPassword);
    await this.userRepo.save(user);
    await this.revokeUserSessions(user.id, currentAccessToken);
    return user;
  }

  async createUser(email: string, password: string, roleName = 'readonly') {
    const normalizedEmail = email.trim();
    const existing = await this.userRepo.findOneBy({ email: normalizedEmail });
    if (existing) throw authError(409, 'email already registered');

    const role = await this.roleRepo.findOneBy({ name: roleName });
    if (!role) throw authError(422, `role not found: ${roleName}`);

    const passwordHash = await hashPassword(password);
    const user = await this.userRepo.save(this.userRepo.create({
      email: normalizedEmail,
      passwordHash,
      active: true,
    }));
    await this.userRoleRepo.save(this.userRoleRepo.create({ user, role }));
    return user;
  }

  async adminUpdateUser(
    userId: string,
    input: { email?: string; password?: string; active?: boolean },
  ) {
    const user = await this.userRepo.findOneBy({ id: userId });
    if (!user) throw authError(404, 'user not found');

    if (input.email) {
      const normalizedEmail = input.email.trim();
      const existing = await this.userRepo.findOneBy({ email: normalizedEmail });
      if (existing && existing.id !== user.id) {
        throw authError(409, 'email already registered');
      }
      user.email = normalizedEmail;
    }

    if (input.password) {
      user.passwordHash = await hashPassword(input.password);
    }

    if (typeof input.active === 'boolean') {
      user.active = input.active;
    }

    await this.userRepo.save(user);

    if (input.password || input.active === false) {
      await this.revokeUserSessions(user.id);
    }

    return user;
  }

  async deleteUser(userId: string) {
    return AppDataSource.transaction(async (manager) => {
      const user = await manager.getRepository(User).findOneBy({ id: userId });
      if (!user) throw authError(404, 'user not found');

      const ownedProjects = await manager.getRepository(Project).find({
        where: { owner: { id: userId } },
        select: ['id', 'name'],
      });
      if (ownedProjects.length > 0) {
        const error: any = authError(
          409,
          `Cannot delete user: owns ${ownedProjects.length} project(s). Delete or transfer those projects first.`,
        );
        error.code = 'USER_OWNS_PROJECTS';
        error.ownedProjectCount = ownedProjects.length;
        throw error;
      }

      // Remove dependent rows explicitly before the account. The schema also
      // declares cascades, but this keeps deletion correct even on connections
      // where SQLite foreign-key enforcement is unavailable.
      const memberRepo = manager.getRepository(ProjectMember);
      const memberships = await memberRepo.find({
        where: { user: { id: userId } },
        relations: ['user'],
      });
      if (memberships.length > 0) {
        await memberRepo.remove(memberships);
      }
      await manager.createQueryBuilder().delete().from(Session).where('userId = :userId', { userId }).execute();
      await manager.createQueryBuilder().delete().from(UserRole).where('userId = :userId', { userId }).execute();
      await manager.getRepository(User).delete({ id: userId });

      return { id: user.id, email: user.email };
    });
  }

  async getUserWithRoles(userId: string) {
    return this.userRepo.findOne({
      where: { id: userId },
      relations: ['roles', 'roles.role'],
    });
  }

  private async revokeUserSessions(userId: string, keepAccessToken?: string) {
    const query = this.sessionRepo
      .createQueryBuilder()
      .update()
      .set({ revokedAt: new Date() })
      .where('userId = :userId', { userId });

    if (keepAccessToken) {
      query.andWhere('accessTokenHash != :keepAccessTokenHash', {
        keepAccessTokenHash: hashToken(keepAccessToken),
      });
    }

    await query.execute();
  }

  async issueSession(user: User) {
    const accessToken = randomToken();
    const refreshToken = randomToken();
    const accessTokenHash = hashToken(accessToken);
    const refreshTokenHash = hashToken(refreshToken);

    await this.sessionRepo.save(this.sessionRepo.create({
      user,
      accessTokenHash,
      refreshTokenHash,
      expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 30),
    }));

    return { accessToken, refreshToken };
  }

  async refresh(refreshToken: string) {
    const refreshTokenHash = hashToken(refreshToken);
    const session = await this.sessionRepo.findOne({ where: { refreshTokenHash }, relations: ['user'] });
    if (!session || session.revokedAt) return null;
    if (session.expiresAt && session.expiresAt.getTime() < Date.now()) return null;
    const nextTokens = await this.issueSession(session.user);
    session.revokedAt = new Date();
    await this.sessionRepo.save(session);
    return { user: session.user, ...nextTokens };
  }

  async logout(refreshToken: string) {
    const refreshTokenHash = hashToken(refreshToken);
    const session = await this.sessionRepo.findOneBy({ refreshTokenHash });
    if (!session) return;
    session.revokedAt = new Date();
    await this.sessionRepo.save(session);
  }

  async validateAccessToken(accessToken: string) {
    const accessTokenHash = hashToken(accessToken);
    const session = await this.sessionRepo.findOne({ where: { accessTokenHash, revokedAt: IsNull() }, relations: ['user'] });
    if (!session || !session.user?.active) return null;
    if (session.expiresAt && session.expiresAt.getTime() < Date.now()) return null;
    return session.user;
  }
}
