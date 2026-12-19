export type ProjectMemberAccessLevel = 'viewer' | 'editor';
export type EffectiveProjectAccessLevel = ProjectMemberAccessLevel | 'owner' | 'admin';

export type ProjectAccess = {
  level: EffectiveProjectAccessLevel;
  canRead: boolean;
  canWrite: boolean;
  canManage: boolean;
  isOwner: boolean;
  isGlobalAdmin: boolean;
};

type AccessActor = {
  sub?: string;
  id?: string;
  roles?: string[] | null;
};

type AccessProject = {
  owner?: { id?: string | null } | null;
  members?: Array<{
    accessLevel?: string | null;
    user?: { id?: string | null } | null;
  }> | null;
};

export function isGlobalAdminRoles(roles?: string[] | null) {
  return Array.isArray(roles) && (roles.includes('admin') || roles.includes('superadmin'));
}

export function normalizeProjectMemberAccessLevel(value: unknown): ProjectMemberAccessLevel {
  return value === 'viewer' ? 'viewer' : 'editor';
}

export function resolveProjectAccess(
  project: AccessProject | null | undefined,
  actor: AccessActor | null | undefined,
): ProjectAccess | null {
  const userId = actor?.sub || actor?.id;
  if (!project || !userId) return null;

  if (isGlobalAdminRoles(actor?.roles)) {
    return {
      level: 'admin',
      canRead: true,
      canWrite: true,
      canManage: true,
      isOwner: false,
      isGlobalAdmin: true,
    };
  }

  if (project.owner?.id === userId) {
    return {
      level: 'owner',
      canRead: true,
      canWrite: true,
      canManage: true,
      isOwner: true,
      isGlobalAdmin: false,
    };
  }

  const membership = project.members?.find((member) => member.user?.id === userId);
  if (!membership) return null;

  const level = normalizeProjectMemberAccessLevel(membership.accessLevel);
  return {
    level,
    canRead: true,
    canWrite: level === 'editor',
    canManage: false,
    isOwner: false,
    isGlobalAdmin: false,
  };
}

export function hasRequiredProjectAccess(
  access: ProjectAccess | null | undefined,
  required: 'read' | 'write' | 'manage',
) {
  if (!access) return false;
  if (required === 'read') return access.canRead;
  if (required === 'write') return access.canWrite;
  return access.canManage;
}
