"use client";

import { useEffect, useState, FormEvent } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { AppShell } from '../../../components/AppShell';
import { TokenReveal } from '../../../components/TokenReveal';
import { apiRequest } from '../../../lib/api';
import { clearEphemeralDatabaseToken, setEphemeralDatabaseToken } from '../../../lib/token-cache';
import { Database, Plus, ChevronRight, Activity, Users, HardDrive, X, RefreshCw, UserPlus, Trash2, Shield } from 'lucide-react';

type ProjectAccess = {
  level: 'viewer' | 'editor' | 'owner' | 'admin';
  canRead: boolean;
  canWrite: boolean;
  canManage: boolean;
  isOwner: boolean;
  isGlobalAdmin: boolean;
};

type ProjectMember = {
  id: string;
  accessLevel?: 'viewer' | 'editor' | 'owner' | string;
  isOwner?: boolean;
  user?: { id: string; email: string };
};

type ProjectDetail = {
  id: string;
  name: string;
  createdAt: string;
  owner?: { id: string; email: string };
  members?: ProjectMember[];
  access?: ProjectAccess | null;
  databases?: Array<{ id: string; name: string; type: string; effectiveType?: string; runtimeProvider?: string; status: string; subdomain?: string; createdAt: string; access?: ProjectAccess | null }>;
};

function getDatabaseTypeLabel(database: { type: string; effectiveType?: string }) {
  return (database.effectiveType || database.type || 'sqlite').toUpperCase();
}

export default function ProjectDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = params?.id as string;

  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState('');
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [generatedToken, setGeneratedToken] = useState('');
  const [generatedDatabaseName, setGeneratedDatabaseName] = useState('');
  const [generatedDatabaseId, setGeneratedDatabaseId] = useState('');
  const [isAddMemberOpen, setIsAddMemberOpen] = useState(false);
  const [memberBusy, setMemberBusy] = useState('');
  const [memberError, setMemberError] = useState('');

  const canWrite = Boolean(project?.access?.canWrite);
  const canManage = Boolean(project?.access?.canManage);

  async function loadProject() {
    try {
      const result = await apiRequest<{ project: ProjectDetail }>(`/projects/${id}`);
      setProject(result.project);
    } catch (err: any) {
      setError(err.message);
    }
  }

  useEffect(() => {
    if (id) loadProject();
  }, [id]);

  async function handleUpdateMember(userId: string, accessLevel: 'viewer' | 'editor') {
    setMemberError('');
    setMemberBusy(`update:${userId}`);
    try {
      const result = await apiRequest<{ project: ProjectDetail }>(`/projects/${id}/members/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ accessLevel }),
      });
      setProject(result.project);
    } catch (err: any) {
      setMemberError(err.message || 'No se pudo actualizar el acceso del miembro.');
    } finally {
      setMemberBusy('');
    }
  }

  async function handleRemoveMember(member: ProjectMember) {
    const userId = member.user?.id;
    if (!userId) return;
    if (!confirm(`¿Quitar a ${member.user?.email || 'este usuario'} del proyecto?`)) return;
    setMemberError('');
    setMemberBusy(`remove:${userId}`);
    try {
      const result = await apiRequest<{ project: ProjectDetail }>(`/projects/${id}/members/${userId}`, {
        method: 'DELETE',
      });
      setProject(result.project);
    } catch (err: any) {
      setMemberError(err.message || 'No se pudo quitar al miembro.');
    } finally {
      setMemberBusy('');
    }
  }

  async function handleTransferOwnership(member: ProjectMember) {
    const userId = member.user?.id;
    if (!userId) return;
    if (!confirm(`¿Transferir la propiedad del proyecto a ${member.user?.email || 'este usuario'}? Pasarás a tener acceso de edición.`)) return;
    setMemberError('');
    setMemberBusy(`transfer:${userId}`);
    try {
      const result = await apiRequest<{ project: ProjectDetail }>(`/projects/${id}/transfer-ownership`, {
        method: 'POST',
        body: JSON.stringify({ userId }),
      });
      setProject(result.project);
    } catch (err: any) {
      setMemberError(err.message || 'No se pudo transferir la propiedad.');
    } finally {
      setMemberBusy('');
    }
  }

  if (!project && !error) {
    return (
      <AppShell>
        <div className="flex items-center justify-center h-full text-zinc-500">Loading project details...</div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="p-6 max-w-7xl mx-auto w-full">
        {/* Header */}
        <div className="mb-8">
          <div className="flex items-center text-sm text-zinc-400 mb-4">
            <span className="cursor-pointer hover:text-zinc-200" onClick={() => router.push('/projects')}>Projects</span>
            <ChevronRight size={14} className="mx-2" />
            <span className="text-zinc-100">{project?.name}</span>
          </div>

          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-emerald-500/10 border border-emerald-500/20 rounded-xl flex items-center justify-center">
                <Activity className="text-emerald-500" size={24} />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-zinc-100">{project?.name}</h1>
                <div className="text-sm text-zinc-400 mt-1 flex items-center gap-2">
                  <span>Created {new Date(project?.createdAt || '').toLocaleDateString()}</span>
                  <span>·</span>
                  <span>Owner: <strong className="text-zinc-300">{project?.owner?.email || '—'}</strong></span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              {canWrite && (
                <button
                  onClick={() => setIsCreateModalOpen(true)}
                  className="bg-zinc-100 hover:bg-white text-zinc-900 font-medium px-4 py-2 rounded-lg text-sm flex items-center gap-2 transition-colors"
                >
                  <Plus size={16} /> New Database
                </button>
              )}
            </div>
          </div>
        </div>

        {error && (
          <div className="mb-6 bg-red-500/10 border border-red-500/20 text-red-400 px-4 py-3 rounded-lg text-sm">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            {/* Databases List */}
            <div className="border border-zinc-800/80 rounded-xl bg-[#0f0f0f] overflow-hidden">
              <div className="px-6 py-4 border-b border-zinc-800/80 bg-zinc-900/30 flex justify-between items-center">
                <div className="flex items-center gap-2">
                  <Database size={16} className="text-zinc-400" />
                  <h2 className="font-medium text-zinc-200">Databases</h2>
                </div>
                <span className="bg-zinc-800 text-zinc-300 px-2 py-0.5 rounded-full text-xs font-medium">
                  {project?.databases?.length || 0}
                </span>
              </div>

              {!project?.databases?.length ? (
                <div className="p-12 text-center flex flex-col items-center justify-center">
                  <div className="w-12 h-12 bg-zinc-800/50 rounded-full flex items-center justify-center mb-4">
                    <HardDrive className="text-zinc-500" size={24} />
                  </div>
                  <h3 className="text-zinc-200 font-medium mb-1">No databases</h3>
                  <p className="text-zinc-500 text-sm mb-6 max-w-md">
                    {canWrite
                      ? "This project doesn't have any databases yet. Create one to get started."
                      : 'This project does not have any databases yet, and your access is read-only.'}
                  </p>
                  {canWrite && (
                    <button
                      onClick={() => setIsCreateModalOpen(true)}
                      className="bg-zinc-100 hover:bg-white text-zinc-900 font-medium px-4 py-2 rounded-lg text-sm flex items-center gap-2 transition-colors"
                    >
                      <Plus size={16} /> Create Database
                    </button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-zinc-800/80 text-zinc-400 text-xs font-medium">
                        <th className="py-3 px-6">Name</th>
                        <th className="py-3 px-6">Type</th>
                        <th className="py-3 px-6">Status</th>
                        <th className="py-3 px-6">Created</th>
                      </tr>
                    </thead>
                    <tbody>
                      {project.databases.map((db) => (
                        <tr 
                          key={db.id} 
                          className="border-b border-zinc-800/40 hover:bg-zinc-800/20 transition-colors cursor-pointer group"
                          onClick={() => router.push(`/databases/${db.id}`)}
                        >
                          <td className="py-3 px-6">
                            <span className="font-medium text-zinc-200 group-hover:text-blue-400 transition-colors">{db.name}</span>
                          </td>
                          <td className="py-3 px-6">
                            <span className="bg-zinc-800 text-zinc-300 border border-zinc-700/50 px-2 py-0.5 rounded text-[11px] font-medium uppercase tracking-wider">
                              {getDatabaseTypeLabel(db)}
                            </span>
                          </td>
                          <td className="py-3 px-6">
                            <span className={`px-2 py-0.5 rounded text-xs font-medium border ${
                              db.status === 'active' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 
                              db.status === 'error' ? 'bg-red-500/10 text-red-400 border-red-500/20' : 
                              'bg-amber-500/10 text-amber-400 border-amber-500/20'
                            }`}>
                              {db.status}
                            </span>
                          </td>
                          <td className="py-3 px-6 text-zinc-500 text-xs">
                            {new Date(db.createdAt).toLocaleDateString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-6">
            {/* Members */}
            <div className="border border-zinc-800/80 rounded-xl bg-[#0f0f0f] overflow-hidden">
              <div className="px-6 py-4 border-b border-zinc-800/80 bg-zinc-900/30 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Users size={16} className="text-zinc-400" />
                  <h2 className="font-medium text-zinc-200">Project Members</h2>
                </div>
                {canManage && (
                  <button
                    type="button"
                    onClick={() => setIsAddMemberOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 border border-zinc-700 transition-colors hover:bg-zinc-700"
                  >
                    <UserPlus size={13} /> Add member
                  </button>
                )}
              </div>
              <div className="p-4">
                {!project?.members?.length ? (
                  <p className="text-sm text-zinc-500 text-center py-4">No additional members.</p>
                ) : (
                  <div className="space-y-3">
                    {project.members.map((m) => {
                      const isOwner = Boolean(m.isOwner || (m.user?.id && m.user.id === project.owner?.id));
                      const level = isOwner ? 'owner' : (m.accessLevel === 'viewer' ? 'viewer' : 'editor');
                      const userId = m.user?.id || '';
                      return (
                        <div key={m.id || userId} className="flex items-start gap-3 p-2 hover:bg-zinc-800/30 rounded-lg transition-colors">
                          <div className="w-8 h-8 rounded-full bg-zinc-800 flex items-center justify-center overflow-hidden shrink-0 border border-zinc-700">
                            <img src={`https://api.dicebear.com/7.x/avataaars/svg?seed=${m.user?.email || 'User'}&backgroundColor=27272a`} alt="User" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <p className="text-sm font-medium text-zinc-200 truncate">{m.user?.email || '—'}</p>
                              {isOwner && (
                                <span className="inline-flex items-center gap-1 rounded border border-amber-500/20 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                  <Shield size={10} /> Owner
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-zinc-500 font-mono truncate">{m.user?.id || '—'}</p>
                            {canManage && !isOwner && (
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <select
                                  value={level}
                                  disabled={Boolean(memberBusy)}
                                  onChange={(event) => {
                                    const next = event.target.value as 'viewer' | 'editor';
                                    if (next !== level) void handleUpdateMember(userId, next);
                                  }}
                                  className="rounded-md border border-zinc-700 bg-[#050505] px-2 py-1 text-[11px] text-zinc-300 focus:border-zinc-500 focus:outline-none disabled:opacity-50"
                                  title="Nivel de acceso en este proyecto"
                                >
                                  <option value="viewer">Lectura</option>
                                  <option value="editor">Edición</option>
                                </select>
                                <button
                                  type="button"
                                  onClick={() => void handleTransferOwnership(m)}
                                  disabled={Boolean(memberBusy)}
                                  className="rounded-md border border-zinc-700 px-2 py-1 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-zinc-700 disabled:opacity-50"
                                  title="Transferir la propiedad del proyecto a este miembro"
                                >
                                  Transferir propiedad
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveMember(m)}
                                  disabled={Boolean(memberBusy)}
                                  className="rounded-md p-1 text-zinc-500 transition-colors hover:bg-red-500/10 hover:text-red-400 disabled:opacity-50"
                                  title="Quitar del proyecto"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            )}
                          </div>
                          {!isOwner && !canManage && (
                            <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${level === 'editor' ? 'border-blue-500/20 bg-blue-500/10 text-blue-300' : 'border-zinc-700 bg-zinc-800 text-zinc-300'}`}>
                              {level === 'editor' ? 'Edición' : 'Lectura'}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {memberError && (
                  <div className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                    {memberError}
                  </div>
                )}
                {!canManage && (
                  <p className="mt-4 text-[11px] leading-relaxed text-zinc-500">
                    Solo el propietario del proyecto o un administrador puede añadir, cambiar o quitar miembros.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {isCreateModalOpen && canWrite && (
        <CreateDatabaseModal 
          projectId={id}
          onClose={() => setIsCreateModalOpen(false)} 
          onSuccess={(token, databaseName, databaseId) => {
            setIsCreateModalOpen(false);
            if (token) {
              setGeneratedToken(token);
              setGeneratedDatabaseName(databaseName || 'database');
              setGeneratedDatabaseId(databaseId || '');
              if (databaseId) {
                setEphemeralDatabaseToken(databaseId, token, databaseName || 'database');
              }
            }
            loadProject();
          }}
        />
      )}

      {isAddMemberOpen && canManage && (
        <AddProjectMemberModal
          projectId={id}
          onClose={() => setIsAddMemberOpen(false)}
          onAdded={(updated) => {
            setProject(updated);
            setIsAddMemberOpen(false);
            setMemberError('');
          }}
        />
      )}

      {generatedToken && (
        <div className="px-6 pb-0 max-w-7xl mx-auto w-full">
          <div className="mb-6">
            <TokenReveal
              token={generatedToken}
              label={`Token for ${generatedDatabaseName}`}
              onDismiss={() => {
                clearEphemeralDatabaseToken(generatedDatabaseId);
                setGeneratedToken('');
                setGeneratedDatabaseName('');
                setGeneratedDatabaseId('');
              }}
            />
          </div>
        </div>
      )}
    </AppShell>
  );
}

function CreateDatabaseModal({ projectId, onClose, onSuccess }: { projectId: string, onClose: () => void, onSuccess: (token: string, databaseName: string, databaseId?: string) => void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState<'sqlite' | 'libsql' | 'remote'>('sqlite');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setError('');
    setCreating(true);
    try {
      const result = await apiRequest<{ database: { id: string; name: string }; token: string }>('/databases', {
        method: 'POST',
        body: JSON.stringify({ projectId, name, type, url: url || undefined, token: token || undefined }),
      });
      onSuccess(result.token, result.database.name, result.database.id);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-[2px]">
      <div className="bg-[#0f0f0f] border border-zinc-800/80 rounded-xl w-full max-w-[480px] p-6 shadow-2xl">
        <div className="flex justify-between items-start mb-6">
          <div>
            <h2 className="text-xl font-semibold text-zinc-100">Create Database</h2>
            <p className="text-sm text-zinc-400 mt-1">Add a new database to this project.</p>
          </div>
          <button onClick={onClose} disabled={creating} className="p-1 text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800 rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-40">
            <X size={20} />
          </button>
        </div>

        {error && (
          <div className="mb-4 bg-red-500/10 border border-red-500/20 text-red-400 px-3 py-2 rounded-lg text-sm">
            {error}
          </div>
        )}

        <form onSubmit={handleCreate} className="space-y-4" aria-busy={creating}>
          <div className="flex items-center gap-4">
            <label className="w-20 text-sm font-medium text-zinc-300">Name</label>
            <input 
              type="text" 
              placeholder="e.g. production-db" 
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={creating}
              className="flex-1 bg-[#050505] border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-zinc-600 disabled:cursor-not-allowed disabled:opacity-60"
            />
          </div>
          <div className="flex items-center gap-4">
            <label className="w-20 text-sm font-medium text-zinc-300">Engine</label>
            <select 
              value={type} 
              onChange={(e) => setType(e.target.value as any)}
              disabled={creating}
              className="flex-1 bg-[#050505] border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-zinc-600 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <option value="sqlite">Local SQLite</option>
              <option value="libsql">Local libsql</option>
              <option value="remote">Remote Connection</option>
            </select>
          </div>

          {type === 'remote' && (
            <>
              <div className="flex items-center gap-4">
                <label className="w-20 text-sm font-medium text-zinc-300">URL</label>
                <input 
                  type="text" 
                  placeholder="libsql://..." 
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  disabled={creating}
                  className="flex-1 bg-[#050505] border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-zinc-600 disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>
              <div className="flex items-center gap-4">
                <label className="w-20 text-sm font-medium text-zinc-300">Auth Token</label>
                <input 
                  type="password" 
                  placeholder="eyJh..." 
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  disabled={creating}
                  className="flex-1 bg-[#050505] border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-zinc-600 disabled:cursor-not-allowed disabled:opacity-60"
                />
              </div>
            </>
          )}

          {creating && (
            <div className="flex items-start gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 text-xs text-zinc-400" role="status" aria-live="polite">
              <RefreshCw size={14} className="mt-0.5 shrink-0 animate-spin text-zinc-200" />
              <span>
                Creating the database and generating credentials...
                <span className="block text-zinc-500">This can take a moment. Keep this window open.</span>
              </span>
            </div>
          )}

          <div className="mt-8 flex justify-end gap-3 border-t border-zinc-800/60 pt-4">
            <button type="button" onClick={onClose} disabled={creating} className="px-4 py-2 text-sm font-medium text-zinc-400 hover:text-zinc-200 transition-colors disabled:cursor-not-allowed disabled:opacity-40">Cancel</button>
            <button type="submit" disabled={creating || !name.trim()} className="inline-flex items-center gap-2 bg-zinc-100 hover:bg-white text-zinc-900 font-medium px-4 py-2 rounded-lg text-sm transition-colors disabled:cursor-wait disabled:opacity-50">
              {creating && <RefreshCw size={14} className="animate-spin" />}
              {creating ? 'Creating...' : 'Create Database'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function AddProjectMemberModal({ projectId, onClose, onAdded }: {
  projectId: string;
  onClose: () => void;
  onAdded: (project: ProjectDetail) => void;
}) {
  const [email, setEmail] = useState('');
  const [accessLevel, setAccessLevel] = useState<'viewer' | 'editor'>('viewer');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!email.trim() || saving) return;
    setError('');
    setSaving(true);
    try {
      const result = await apiRequest<{ project: ProjectDetail }>(`/projects/${projectId}/members`, {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), accessLevel }),
      });
      onAdded(result.project);
    } catch (err: any) {
      setError(err.message || 'No se pudo añadir al miembro.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-[2px]">
      <div className="bg-[#0f0f0f] border border-zinc-800/80 rounded-xl w-full max-w-[480px] p-6 shadow-2xl">
        <div className="flex justify-between items-start mb-6">
          <div>
            <h2 className="text-xl font-semibold text-zinc-100">Añadir miembro</h2>
            <p className="text-sm text-zinc-400 mt-1">
              La cuenta debe existir previamente en Settings → User Management. Se compartirán las bases de este proyecto, sin copiarlas.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1 text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800 rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-40"
          >
            <X size={20} />
          </button>
        </div>

        {error && (
          <div className="mb-4 bg-red-500/10 border border-red-500/20 text-red-400 px-3 py-2 rounded-lg text-sm">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-2 block text-sm font-medium text-zinc-300">Correo del usuario</label>
            <input
              autoFocus
              type="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                if (error) setError('');
              }}
              disabled={saving}
              placeholder="usuario@ejemplo.com"
              autoComplete="off"
              className="w-full rounded-lg border border-zinc-800 bg-[#050505] px-3 py-2 text-sm text-zinc-100 focus:border-zinc-600 focus:outline-none disabled:opacity-60"
            />
          </div>
          <div>
            <label className="mb-2 block text-sm font-medium text-zinc-300">Nivel de acceso</label>
            <select
              value={accessLevel}
              onChange={(event) => setAccessLevel(event.target.value as 'viewer' | 'editor')}
              disabled={saving}
              className="w-full rounded-lg border border-zinc-800 bg-[#050505] px-3 py-2 text-sm text-zinc-100 focus:border-zinc-600 focus:outline-none disabled:opacity-60"
            >
              <option value="viewer">Lectura — ver esquema, ejecutar SELECT y exportar</option>
              <option value="editor">Edición — crear y usar bases, ejecutar SQL de escritura</option>
            </select>
            <p className="mt-2 text-xs text-zinc-500">
              Los miembros con Edición no pueden eliminar bases ni el proyecto, ni gestionar miembros.
            </p>
          </div>
          <div className="flex justify-end gap-3 border-t border-zinc-800/60 pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 text-sm font-medium text-zinc-400 hover:text-zinc-200 disabled:opacity-40"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving || !email.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 transition-colors hover:bg-white disabled:cursor-wait disabled:opacity-50"
            >
              {saving && <RefreshCw size={14} className="animate-spin" />}
              {saving ? 'Añadiendo...' : 'Añadir miembro'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
