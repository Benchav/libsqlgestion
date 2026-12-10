"use client";

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { AppShell } from '../../../components/AppShell';
import { TokenReveal } from '../../../components/TokenReveal';
import { SnapshotsCard } from '../../../components/SnapshotsCard';
import { DatabaseProtectionCard } from '../../../components/DatabaseProtectionCard';
import { DatabaseDangerZone } from '../../../components/DatabaseDangerZone';
import { apiRequest } from '../../../lib/api';
import { formatBytes, formatNumber, formatRatio } from '../../../lib/format';
import { clearEphemeralDatabaseToken, consumeEphemeralDatabaseToken, setEphemeralDatabaseToken } from '../../../lib/token-cache';
import { Database, Table2, Terminal, RefreshCw, Key, ChevronRight, HardDrive, CheckCircle2, XCircle, Pencil, X, Copy, Check, Zap, Eye, Network } from 'lucide-react';

type DatabaseDetail = {
  id: string;
  name: string;
  type: string;
  effectiveType?: string;
  runtimeProvider?: string;
  status: string;
  subdomain?: string;
  blockReads?: boolean;
  blockWrites?: boolean;
  deleteProtection?: boolean;
  gatewayEnabled?: boolean;
  gatewayMode?: 'path' | 'root' | 'none';
  gatewayHttpsUrl?: string;
  gatewayLibsqlUrl?: string;
  url?: string;
  connectionUrl?: string;
  publicConnectionUrl?: string;
  publicHttpsUrl?: string;
  publicLibsqlUrl?: string;
  syncUrl?: string;
  embeddedReplicaSupported?: boolean;
  internalConnectionUrl?: string;
  internalLibsqlUrl?: string;
  backendConnectionUrl?: string;
  backendReachableUrl?: string;
  runtimeStatus?: string;
  exposureMode?: string;
  runtimeHealth?: {
    checkedAt?: string;
    internalOk?: boolean;
    backendOk?: boolean;
    publicOk?: boolean;
    publicChecked?: boolean;
    internalError?: string;
    backendError?: string;
    publicError?: string;
  };
  metadata?: Record<string, unknown>;
  createdAt: string;
  project?: { id: string; name: string };
};

type DatabaseUsage = {
  storage: {
    bytes: number;
    available: boolean;
    checkedAt: string;
  };
  io: {
    windowDays: number;
    from: string;
    to: string;
    queries: number;
    readQueries: number;
    writeQueries: number;
    readWriteRatio: number | null;
  } | null;
  ioDenied: boolean;
};

function getRuntimeLabel(metadata?: Record<string, unknown>) {
  const runtime = metadata?.runtime as { provider?: unknown } | undefined;
  if (!runtime || typeof runtime.provider !== 'string') return 'unknown';
  return runtime.provider;
}

function getDatabaseTypeLabel(database?: Pick<DatabaseDetail, 'type' | 'effectiveType'> | null) {
  return (database?.effectiveType || database?.type || 'sqlite').toUpperCase();
}

function suggestSubdomain(name: string) {
  const slug = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${slug || 'database'}-db`;
}

export default function DatabaseDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = params?.id as string;

  const queryClient = useQueryClient();
  const [database, setDatabase] = useState<DatabaseDetail | null>(null);
  const [error, setError] = useState('');
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [testMessage, setTestMessage] = useState('');
  const [revealedToken, setRevealedToken] = useState('');
  const [tokenStatus, setTokenStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [tokenMessage, setTokenMessage] = useState('');
  const [healthStatus, setHealthStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [healthMessage, setHealthMessage] = useState('');
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [downloadState, setDownloadState] = useState<'idle' | 'working' | 'success'>('idle');
  const downloadResetTimer = useRef<number | null>(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [isConvertOpen, setIsConvertOpen] = useState(false);
  const [convertSubdomain, setConvertSubdomain] = useState('');
  const [isConverting, setIsConverting] = useState(false);
  const [convertError, setConvertError] = useState('');
  const [usage, setUsage] = useState<DatabaseUsage | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState('');
  const usageAbortRef = useRef<AbortController | null>(null);
  const usageLoadedAtRef = useRef(0);

  async function loadDatabase() {
    try {
      const result = await apiRequest<{ database: DatabaseDetail }>(`/databases/${id}`);
      setDatabase(result.database);
      const entry = consumeEphemeralDatabaseToken(id);
      setRevealedToken(entry?.token || '');
    } catch (err: any) {
      setError(err.message);
    }
  }

  const loadUsage = useCallback(async () => {
    if (!id) return;

    usageAbortRef.current?.abort();
    const controller = new AbortController();
    usageAbortRef.current = controller;
    setUsageLoading(true);
    setUsageError('');

    try {
      const result = await apiRequest<DatabaseUsage>(`/databases/${id}/usage`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setUsage(result);
      usageLoadedAtRef.current = Date.now();
    } catch (err: any) {
      if (controller.signal.aborted) return;
      setUsageError(err?.message || 'Usage unavailable');
    } finally {
      if (!controller.signal.aborted) setUsageLoading(false);
    }
  }, [id]);

  useEffect(() => {
    if (id) loadDatabase();
  }, [id]);

  useEffect(() => {
    if (!id) return;
    setUsage(null);
    setUsageError('');
    void loadUsage();
  }, [id, loadUsage]);

  useEffect(() => () => {
    usageAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - usageLoadedAtRef.current < 5 * 60_000) return;
      void loadUsage();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [loadUsage]);

  useEffect(() => {
    if (!database || database.status !== 'provisioning') return;
    const interval = setInterval(() => {
      loadDatabase();
    }, 2500);
    return () => clearInterval(interval);
  }, [id, database?.status]);

  useEffect(() => () => {
    if (downloadResetTimer.current !== null) {
      window.clearTimeout(downloadResetTimer.current);
    }
  }, []);

  async function handleTestConnection() {
    setTestStatus('testing');
    try {
      const result = await apiRequest<{ ok: boolean; details: string }>(`/databases/${id}/test-connection`, { method: 'POST' });
      setTestStatus(result.ok ? 'success' : 'error');
      setTestMessage(result.details);
    } catch (err: any) {
      setTestStatus('error');
      setTestMessage(err.message);
    }
  }

  async function handleRefreshHealth() {
    setHealthStatus('loading');
    setHealthMessage('');
    try {
      const result = await apiRequest<{ database: DatabaseDetail }>(`/databases/${id}/health-check`, { method: 'POST' });
      setDatabase(result.database);
      setHealthStatus('success');
      setHealthMessage('Runtime health refreshed.');
      queryClient.invalidateQueries({ queryKey: ['databases'] });
    } catch (err: any) {
      setHealthStatus('error');
      setHealthMessage(err.message);
    }
  }

  async function handleConvertToPublic(event: React.FormEvent) {
    event.preventDefault();
    setConvertError('');
    setIsConverting(true);
    try {
      const result = await apiRequest<{ database: DatabaseDetail; token: string }>(`/databases/${id}/convert-to-public`, {
        method: 'POST',
        body: JSON.stringify({ subdomain: convertSubdomain.trim() || undefined }),
      });
      setDatabase(result.database);
      setEphemeralDatabaseToken(id, result.token, result.database.name);
      setRevealedToken(result.token);
      setIsConvertOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['databases'] });
    } catch (err: any) {
      setConvertError(err.message || 'failed to convert database');
    } finally {
      setIsConverting(false);
    }
  }

  async function handleRevealToken() {
    setTokenStatus('loading');
    setTokenMessage('Revealing current token...');
    try {
      const result = await apiRequest<{ database: DatabaseDetail; token: string }>(`/databases/${id}/reveal-token`, { method: 'POST' });
      setDatabase(result.database);
      setEphemeralDatabaseToken(id, result.token, result.database.name);
      setRevealedToken(result.token);
      setTokenStatus('success');
      setTokenMessage('Current token revealed. Copy it now.');
    } catch (err: any) {
      setTokenStatus('error');
      setTokenMessage(err.message || 'failed to reveal token');
    }
  }

  async function handleRotateToken() {
    const message = database?.runtimeProvider === 'sqld-namespace'
      ? 'Create a new token? The panel token will stop working immediately. Tokens issued directly against the sqld URL may remain valid until they expire.'
      : 'Create a new token? The current token will stop working immediately.';
    if (!confirm(message)) return;
    setTokenStatus('loading');
    setTokenMessage('Creating a new token...');
    try {
      const result = await apiRequest<{ database: DatabaseDetail; token: string }>(`/databases/${id}/rotate-token`, { method: 'PATCH' });
      setEphemeralDatabaseToken(id, result.token, result.database.name);
      setRevealedToken(result.token);
      setDatabase(result.database);
      setTokenStatus('success');
      setTokenMessage('New token created. Copy it now; the previous token is no longer valid.');
    } catch (err: any) {
      setTokenStatus('error');
      setTokenMessage(err.message || 'failed to rotate token');
    }
  }

  async function handleDatabaseDeleted() {
    queryClient.setQueryData(['databases'], (old: any) =>
      Array.isArray(old) ? old.filter((d: any) => d.id !== id) : old
    );
    await queryClient.invalidateQueries({ queryKey: ['databases'] });
    queryClient.removeQueries({ queryKey: ['database', id] });
    await queryClient.invalidateQueries({ queryKey: ['metrics'] });
    router.replace('/databases');
  }

  function handleTokenInvalidated(token: string, updated: DatabaseDetail) {
    setDatabase(updated);
    setEphemeralDatabaseToken(updated.id, token, updated.name);
    setRevealedToken(token);
    setTokenStatus('success');
    setTokenMessage('New token generated. Copy it now; the previous panel token is no longer valid.');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleDownloadDatabase() {
    if (downloadState === 'working') return;

    if (downloadResetTimer.current !== null) {
      window.clearTimeout(downloadResetTimer.current);
      downloadResetTimer.current = null;
    }

    setError('');
    setDownloadState('working');
    try {
      const response = await fetch(`/api/v1/databases/${id}/download`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) {
        let details = '';
        try {
          const payload = await response.json();
          details = typeof payload?.error === 'string' ? payload.error : '';
        } catch {
          // The error response may not be JSON.
        }
        throw new Error(details || `Failed to download database file (${response.status})`);
      }
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${database?.name || 'database'}.db`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setDownloadState('success');
      downloadResetTimer.current = window.setTimeout(() => {
        setDownloadState('idle');
        downloadResetTimer.current = null;
      }, 3000);
    } catch (err: any) {
      setDownloadState('idle');
      setError(err?.message || 'Error downloading database');
    }
  }

  async function copyText(value: string, key: string) {
    if (!value) return;
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(''), 1500);
  }

  const directClientProvider = database?.runtimeProvider === 'docker-libsql'
    || database?.runtimeProvider === 'sqld-namespace';
  const readsProtectionBadge = directClientProvider
    ? (database?.gatewayEnabled ? 'GATEWAY READS BLOCKED' : 'PANEL READS BLOCKED')
    : 'READS BLOCKED';
  const writesProtectionBadge = directClientProvider
    ? (database?.gatewayEnabled ? 'GATEWAY WRITES BLOCKED' : 'PANEL WRITES BLOCKED')
    : 'WRITES BLOCKED';
  const publicUrl = database?.publicHttpsUrl || database?.publicConnectionUrl || '';
  const publicLibsqlUrl = database?.publicLibsqlUrl || '';
  const syncUrl = database?.syncUrl || '';
  const internalUrl = database?.internalLibsqlUrl || database?.internalConnectionUrl || database?.url || '';
  const backendUrl = database?.backendReachableUrl || database?.backendConnectionUrl || internalUrl || database?.url || '';
  const runtimeInternalFailed = database?.runtimeHealth?.internalOk === false;
  const runtimePublicFailed = Boolean(database?.runtimeHealth?.publicChecked && database.runtimeHealth.publicOk === false);
  const serverUrl = publicLibsqlUrl || publicUrl || backendUrl;
  const preferredServerUrl = database?.gatewayLibsqlUrl || serverUrl;
  const runtimeLabel = getRuntimeLabel(database?.metadata);
  const envSnippet = preferredServerUrl && revealedToken
    ? `# Preferred libSQL connection${database?.gatewayEnabled ? ' (policy gateway)' : ''}\nDATABASE_URL=${preferredServerUrl}\nDATABASE_AUTH_TOKEN=${revealedToken}\n\n# Turso-compatible aliases\nTURSO_DATABASE_URL=${preferredServerUrl}\nTURSO_AUTH_TOKEN=${revealedToken}${publicUrl ? `\n\n# HTTPS fallback\nDATABASE_HTTPS_URL=${database?.gatewayHttpsUrl || publicUrl}` : ''}`
    : '';
  const localReplicaName = (database?.name || 'database')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'database';
  const embeddedSnippet = database?.embeddedReplicaSupported && syncUrl
    ? `# Embedded replica (ERP)\nTURSO_DATABASE_URL=file:/persistent/${localReplicaName}.db\nTURSO_SYNC_URL=${syncUrl}\nTURSO_AUTH_TOKEN=${revealedToken || '<JWT>'}\nTURSO_SYNC_INTERVAL=60`
    : '';
  const storageValue = usage
    ? (usage.storage.available ? formatBytes(usage.storage.bytes) : '—')
    : usageLoading ? 'Loading...' : '—';
  const storageDetail = usage
    ? (usage.storage.available ? 'Live file size' : 'Not available for this database')
    : usageError ? 'Usage unavailable' : '';
  const usageIo = usage?.io || null;
  const ioValue = usageIo && usageIo.queries > 0 ? formatRatio(usageIo.readWriteRatio) : '—';
  let ioDetail = '';
  if (usageIo) {
    ioDetail = usageIo.queries > 0
      ? `${formatNumber(usageIo.readQueries)} reads · ${formatNumber(usageIo.writeQueries)} writes (${usageIo.windowDays}d)`
      : `No queries recorded (${usageIo.windowDays}d)`;
  } else if (usage?.ioDenied) {
    ioDetail = 'Requires analytics permission';
  } else if (usage) {
    ioDetail = 'Not available';
  } else if (usageLoading) {
    ioDetail = 'Loading...';
  } else if (usageError) {
    ioDetail = 'Usage unavailable';
  }

  if (!database && !error) {
    return (
      <AppShell>
        <div className="p-6 max-w-7xl mx-auto w-full animate-fadeIn">
          <div className="mb-8">
            <div className="flex items-center gap-2 mb-4">
              <div className="skeleton w-16 skeleton-text"></div>
              <div className="skeleton w-4 skeleton-text-sm"></div>
              <div className="skeleton w-24 skeleton-text"></div>
            </div>
            <div className="flex items-center gap-4">
              <div className="skeleton w-12 h-12 rounded-xl"></div>
              <div className="flex flex-col gap-2">
                <div className="skeleton w-48 h-6 rounded"></div>
                <div className="skeleton w-32 skeleton-text"></div>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 space-y-6">
              <div className="border border-zinc-800/80 rounded-xl bg-[#0f0f0f] overflow-hidden">
                <div className="px-6 py-4 border-b border-zinc-800/80 bg-zinc-900/30">
                  <div className="skeleton w-40 skeleton-text"></div>
                </div>
                <div className="p-6 space-y-4">
                  <div className="skeleton w-full h-10 rounded-lg"></div>
                  <div className="skeleton w-full h-10 rounded-lg"></div>
                </div>
              </div>
            </div>
            <div>
              <div className="border border-zinc-800/80 rounded-xl bg-[#0f0f0f] overflow-hidden">
                <div className="px-6 py-4 border-b border-zinc-800/80 bg-zinc-900/30">
                  <div className="skeleton w-36 skeleton-text"></div>
                </div>
                <div className="p-6 space-y-4">
                  <div className="skeleton w-full h-8 rounded"></div>
                  <div className="skeleton w-full h-8 rounded"></div>
                  <div className="skeleton w-full h-8 rounded"></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="p-6 max-w-7xl mx-auto w-full">
        {/* Header */}
        <div className="mb-8">
          <div className="flex items-center text-sm text-zinc-400 mb-4">
            <span className="cursor-pointer hover:text-zinc-200" onClick={() => router.push('/databases')}>Databases</span>
            <ChevronRight size={14} className="mx-2" />
            <span className="text-zinc-100">{database?.name}</span>
          </div>

          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 bg-blue-500/10 border border-blue-500/20 rounded-xl flex items-center justify-center">
                <Database className="text-blue-500" size={24} />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-zinc-100 flex items-center gap-3">
                  {database?.name}
                  <span className={`px-2 py-0.5 rounded text-xs font-medium border ${
                    database?.status === 'active' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 
                    database?.status === 'error' ? 'bg-red-500/10 text-red-400 border-red-500/20' : 
                    'bg-amber-500/10 text-amber-400 border-amber-500/20'
                  }`}>
                    {database?.status}
                  </span>
                  {database?.blockReads && (
                    <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                      {readsProtectionBadge}
                    </span>
                  )}
                  {database?.blockWrites && (
                    <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                      {writesProtectionBadge}
                    </span>
                  )}
                  {database?.deleteProtection && (
                    <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                      PROTECTED
                    </span>
                  )}
                  {database?.gatewayEnabled && (
                    <span className="rounded border border-blue-500/30 bg-blue-500/10 px-2 py-0.5 text-[11px] font-medium text-blue-300">
                      GATEWAY
                    </span>
                  )}
                </h1>
                <div className="text-sm text-zinc-400 mt-1 flex items-center gap-2">
                  <span className="uppercase tracking-wider font-semibold text-[11px] bg-zinc-800 text-zinc-300 px-1.5 py-0.5 rounded">
                     {getDatabaseTypeLabel(database)}
                  </span>
                  <span className="uppercase tracking-wider font-semibold text-[11px] bg-zinc-800 text-zinc-300 px-1.5 py-0.5 rounded">
                    runtime: {runtimeLabel}
                  </span>
                  <span>Created {new Date(database?.createdAt || '').toLocaleDateString()}</span>
                  {database?.project && (
                    <>
                      <span>·</span>
                      <span>Project: <strong className="text-zinc-300">{database.project.name}</strong></span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              {database?.runtimeProvider === 'local-file' && (
                <button
                  onClick={() => {
                    setConvertSubdomain(suggestSubdomain(database.name));
                    setConvertError('');
                    setIsConvertOpen(true);
                  }}
                  className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-sm font-medium text-emerald-300 transition-colors hover:bg-emerald-500/20"
                >
                  <Zap size={16} /> Make public libSQL
                </button>
              )}
              <button
                onClick={() => setIsEditOpen(true)}
                className="flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-700"
              >
                <Pencil size={16} /> Edit Database
              </button>
              <button
                onClick={handleDownloadDatabase}
                disabled={downloadState === 'working'}
                aria-busy={downloadState === 'working'}
                className="flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-700 disabled:cursor-wait disabled:opacity-60"
              >
                <RefreshCw size={16} className={downloadState === 'working' ? 'animate-spin' : ''} />
                {downloadState === 'working' ? 'Downloading...' : 'Download'}
              </button>
              <button
                onClick={() => router.push(`/databases/${id}/diagrams`)}
                className="flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-700"
              >
                <Network size={16} /> Diagrams
              </button>
              <button 
                onClick={() => router.push(`/databases/${id}/studio`)}
                className="bg-zinc-100 hover:bg-white text-zinc-900 font-medium px-4 py-2 rounded-lg text-sm flex items-center gap-2 transition-colors"
              >
                <Table2 size={16} /> Open Studio
              </button>
            </div>
          </div>
        </div>

        {downloadState !== 'idle' && (
          <div className="mb-6 flex items-center gap-2 text-sm" role="status" aria-live="polite">
            {downloadState === 'working' ? (
              <>
                <RefreshCw size={16} className="animate-spin text-zinc-400" />
                <span className="text-zinc-400">Preparing database file...</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={16} className="text-emerald-400" />
                <span className="text-emerald-400">Download started. Check your browser downloads.</span>
              </>
            )}
          </div>
        )}

        {error && (
          <div className="mb-6 bg-red-500/10 border border-red-500/20 text-red-400 px-4 py-3 rounded-lg text-sm">
            {error}
          </div>
        )}

        {directClientProvider && (database?.blockReads || database?.blockWrites) && (
          <div className="mb-6 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            {database?.gatewayEnabled && database.gatewayMode === 'root' ? (
              <>
                <strong>Enforcement scope:</strong> the direct URL is routed through the root
                gateway. These switches apply to the ERP and the panel. Do not use the runtime
                IP:port or an alternate direct route.
              </>
            ) : database?.gatewayEnabled ? (
              <>
                <strong>Enforcement scope:</strong> these switches protect the panel and the
                <strong> Gateway URL</strong>. The direct public URL still bypasses them. If the
                ERP still uses the direct URL, it will continue reading/writing normally.
              </>
            ) : (
              <>
                <strong>Enforcement scope:</strong> these switches only protect the panel and its
                HTTP pipeline. Clients connected directly to the public libSQL URL are not
                affected.
              </>
            )}
          </div>
        )}

        {Boolean(database?.metadata?.runtimeError) && (
          <div className="mb-6 bg-red-500/10 border border-red-500/20 text-red-400 p-4 rounded-xl text-sm flex flex-col gap-2">
            <div className="flex items-center gap-2 font-medium text-red-300">
              <XCircle size={18} />
              <span>Runtime Provisioning Error</span>
            </div>
            <code className="text-xs bg-black/40 p-2.5 rounded-lg border border-red-500/20 break-all font-mono text-red-300">
              {String(database?.metadata?.runtimeError)}
            </code>
            <p className="text-xs text-zinc-400">
              The container failed to initialize or accept queries. Check container logs or test connection again.
            </p>
          </div>
        )}

        {database?.status === 'provisioning' && (
          <div className="mb-6 bg-blue-500/10 border border-blue-500/20 text-blue-300 p-4 rounded-xl text-sm flex items-center justify-between">
            <div className="flex items-center gap-3">
              <RefreshCw size={18} className="animate-spin text-blue-400" />
              <div>
                <p className="font-medium text-blue-200">Provisioning in Progress</p>
                <p className="text-xs text-blue-400/80 mt-0.5">Spawning isolated libSQL Docker container and verifying route health...</p>
              </div>
            </div>
            <span className="text-xs px-2.5 py-1 rounded bg-blue-500/20 border border-blue-500/30 text-blue-200 animate-pulse font-mono">
              polling active
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            {/* Connection Info */}
            <div className="border border-zinc-800/80 rounded-xl bg-[#0f0f0f] overflow-hidden">
              <div className="px-6 py-4 border-b border-zinc-800/80 bg-zinc-900/30 flex justify-between items-center">
                <div className="flex items-center gap-2">
                  <Terminal size={16} className="text-zinc-400" />
                  <h2 className="font-medium text-zinc-200">Connection Details</h2>
                </div>
                <button 
                  onClick={handleTestConnection}
                  disabled={testStatus === 'testing'}
                  className="text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-300 px-3 py-1.5 rounded-md transition-colors"
                >
                  {testStatus === 'testing' ? 'Testing...' : 'Test Connection'}
                </button>
              </div>

              {testStatus !== 'idle' && (
                <div className={`px-6 py-3 border-b border-zinc-800/80 flex items-center gap-2 text-sm ${testStatus === 'success' ? 'bg-emerald-500/5 text-emerald-400' : 'bg-red-500/5 text-red-400'}`}>
                  {testStatus === 'success' ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
                  {testMessage}
                </div>
              )}

              <div className="p-6 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-2">Public URL</label>
                  <div className="flex items-center gap-3 border border-zinc-800 bg-[#050505] rounded-lg p-3 font-mono text-xs text-zinc-300 overflow-x-auto custom-scrollbar">
                    <code className="flex-1 break-all whitespace-normal">{publicUrl || 'Configure DATABASE_PUBLIC_DOMAIN, DATABASE_PUBLIC_BASE_URL, or DATABASE_PUBLIC_URL_TEMPLATE'}</code>
                    <button
                      type="button"
                      onClick={() => copyText(publicUrl, 'public-url')}
                      disabled={!publicUrl}
                      className="shrink-0 inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-900 text-xs font-medium transition-colors disabled:opacity-40"
                    >
                      {copiedKey === 'public-url' ? <Check size={14} /> : <Copy size={14} />}
                      {copiedKey === 'public-url' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  {publicUrl && /localhost|127\.0\.0\.1/.test(publicUrl) && (
                    <p className="mt-2 text-xs text-amber-400">
                      {database?.runtimeProvider === 'local-file' ? (
                        <>
                          This URL is not reachable from another server. Set the public Base URL in{' '}
                          <a href="/settings" className="underline hover:text-amber-300">Settings</a>.
                        </>
                      ) : (
                        <>
                          This runtime URL is still using localhost. Set the <strong>Wildcard domain</strong>{' '}
                          in <a href="/settings" className="underline hover:text-amber-300">Settings</a>, then
                          recreate the runtime (rotate its token) so Traefik receives the new host and TLS labels.
                        </>
                      )}
                    </p>
                  )}
                </div>

                {publicLibsqlUrl && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-2">Public libSQL URL</label>
                    <div className="flex items-center gap-3 border border-zinc-800 bg-[#050505] rounded-lg p-3 font-mono text-xs text-zinc-300 overflow-x-auto custom-scrollbar">
                      <code className="flex-1 break-all whitespace-normal">{publicLibsqlUrl}</code>
                      <button
                        type="button"
                        onClick={() => copyText(publicLibsqlUrl, 'public-libsql-url')}
                        className="shrink-0 inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-900 text-xs font-medium transition-colors"
                      >
                        {copiedKey === 'public-libsql-url' ? <Check size={14} /> : <Copy size={14} />}
                        {copiedKey === 'public-libsql-url' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}

                {database?.gatewayEnabled && (database.gatewayLibsqlUrl || database.gatewayHttpsUrl) && (
                  <div>
                    <label className="block text-xs font-medium text-emerald-400 uppercase tracking-wider mb-2">
                      {database.gatewayMode === 'root'
                        ? 'Gateway URL · direct URL enforced'
                        : 'Gateway URL · full enforcement'}
                    </label>
                    <div className="flex items-center gap-3 border border-emerald-500/30 bg-emerald-500/5 rounded-lg p-3 font-mono text-xs text-zinc-200 overflow-x-auto custom-scrollbar">
                      <code className="flex-1 break-all whitespace-normal">
                        {database.gatewayLibsqlUrl || database.gatewayHttpsUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyText(
                          database.gatewayLibsqlUrl || database.gatewayHttpsUrl || '',
                          'gateway-url',
                        )}
                        className="shrink-0 inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-900 text-xs font-medium transition-colors"
                      >
                        {copiedKey === 'gateway-url' ? <Check size={14} /> : <Copy size={14} />}
                        {copiedKey === 'gateway-url' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    {database.gatewayHttpsUrl && database.gatewayLibsqlUrl && (
                      <p className="mt-2 text-xs text-zinc-500 font-mono break-all">
                        HTTPS fallback: {database.gatewayHttpsUrl}
                      </p>
                    )}
                    <p className="mt-2 text-xs text-amber-300">
                      {database.gatewayMode === 'root'
                        ? 'The ERP can keep using this same URL; root traffic is routed through the gateway. Do not use the runtime IP:port directly.'
                        : 'Use this URL in the ERP to enforce Block Reads/Writes. If the ERP also has a TURSO_SYNC_URL, update it too. The direct public URL still bypasses these switches until the runtime is internalized.'}
                    </p>
                  </div>
                )}

                {syncUrl && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-2">Sync URL (TURSO_SYNC_URL)</label>
                    <div className="flex items-center gap-3 border border-zinc-800 bg-[#050505] rounded-lg p-3 font-mono text-xs text-zinc-300 overflow-x-auto custom-scrollbar">
                      <code className="flex-1 break-all whitespace-normal">{syncUrl}</code>
                      <button
                        type="button"
                        onClick={() => copyText(syncUrl, 'sync-url')}
                        className="shrink-0 inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-900 text-xs font-medium transition-colors"
                      >
                        {copiedKey === 'sync-url' ? <Check size={14} /> : <Copy size={14} />}
                        {copiedKey === 'sync-url' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <p className="mt-2 text-xs text-zinc-500">
                      Use this URL with <code className="text-zinc-400">TURSO_DATABASE_URL=file:...</code> in the ERP.
                    </p>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-2">Internal URL</label>
                  <div className="flex items-center gap-3 border border-zinc-800 bg-[#050505] rounded-lg p-3 font-mono text-xs text-zinc-300 overflow-x-auto custom-scrollbar">
                    <code className="flex-1 break-all whitespace-normal">{internalUrl || 'Managed SQLite file'}</code>
                    <button
                      type="button"
                      onClick={() => copyText(internalUrl, 'internal-url')}
                      disabled={!internalUrl}
                      className="shrink-0 inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-900 text-xs font-medium transition-colors disabled:opacity-40"
                    >
                      {copiedKey === 'internal-url' ? <Check size={14} /> : <Copy size={14} />}
                      {copiedKey === 'internal-url' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-2">Backend URL</label>
                  <div className="flex items-center gap-3 border border-zinc-800 bg-[#050505] rounded-lg p-3 font-mono text-xs text-zinc-300 overflow-x-auto custom-scrollbar">
                    <code className="flex-1 break-all whitespace-normal">{backendUrl || 'Use internal URL'}</code>
                    <button
                      type="button"
                      onClick={() => copyText(backendUrl, 'backend-url')}
                      disabled={!backendUrl}
                      className="shrink-0 inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-900 text-xs font-medium transition-colors disabled:opacity-40"
                    >
                      {copiedKey === 'backend-url' ? <Check size={14} /> : <Copy size={14} />}
                      {copiedKey === 'backend-url' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>

                {database?.runtimeHealth && (
                  <div>
                    <div className="mb-2 flex items-center justify-between gap-3">
                      <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">Runtime Health</label>
                      {database.runtimeProvider === 'docker-libsql' && (
                        <button
                          type="button"
                          onClick={handleRefreshHealth}
                          disabled={healthStatus === 'loading'}
                          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-50"
                        >
                          <RefreshCw size={12} className={healthStatus === 'loading' ? 'animate-spin' : ''} />
                          {healthStatus === 'loading' ? 'Checking...' : 'Re-check'}
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {[
                        ['Internal', database.runtimeHealth.internalOk],
                        ['Backend', database.runtimeHealth.backendOk],
                        ['Public', database.runtimeHealth.publicChecked ? database.runtimeHealth.publicOk : undefined],
                      ].map(([label, ok]) => (
                        <div key={String(label)} className="border border-zinc-800 bg-[#050505] rounded-lg px-3 py-2 text-xs text-zinc-300 flex items-center justify-between gap-3">
                          <span>{label}</span>
                          <span className={ok === undefined ? 'text-zinc-500' : ok ? 'text-emerald-400' : 'text-red-400'}>
                            {ok === undefined ? 'Skipped' : ok ? 'OK' : 'Fail'}
                          </span>
                        </div>
                      ))}
                    </div>
                    {database.runtimeHealth.checkedAt && (
                      <p className="mt-2 text-xs text-zinc-500">Checked {new Date(database.runtimeHealth.checkedAt).toLocaleString()}</p>
                    )}
                    {healthMessage && (
                      <p className={`mt-1 text-xs ${healthStatus === 'error' ? 'text-red-400' : 'text-emerald-400'}`}>
                        {healthMessage}
                      </p>
                    )}
                    {(runtimeInternalFailed || runtimePublicFailed) && (
                      <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200 space-y-1">
                        {runtimeInternalFailed && (
                          <p>
                            <strong>Internal: Fail</strong> — the runtime is not reachable by container name.
                            Set <code className="text-amber-100">LIBSQL_RUNTIME_NETWORK</code> (usually{' '}
                            <code className="text-amber-100">coolify</code>) so it shares the backend network,
                            redeploy, then use <strong>Create new token</strong> to recreate the runtime.
                          </p>
                        )}
                        {runtimePublicFailed && (
                          <p>
                            <strong>Public: Fail</strong> — check the wildcard domain, DNS and{' '}
                            <code className="text-amber-100">TRAEFIK_CERT_RESOLVER</code>. After fixing the route,
                            press <strong>Re-check</strong>. If labels changed, use <strong>Create new token</strong>.
                          </p>
                        )}
                        {database.runtimeHealth.publicError && (
                          <p className="break-words rounded-md bg-black/20 px-2 py-1.5 font-mono text-[11px] text-amber-100/90">
                            {database.runtimeHealth.publicError}
                          </p>
                        )}
                        <p className="text-amber-300/80">
                          This is the last stored health check. Use <strong>Re-check</strong> to refresh it
                          without rotating the token.
                        </p>
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-2">Auth Token</label>
                  {revealedToken ? (
                    <TokenReveal
                      token={revealedToken}
                      badge="current token"
                      description="This token remains valid until you create a new one. Copy it now if you need it."
                      onDismiss={() => {
                        clearEphemeralDatabaseToken(id);
                        setRevealedToken('');
                        setTokenStatus('idle');
                        setTokenMessage('');
                      }}
                    />
                  ) : (
                    <div className="border border-zinc-800 bg-[#050505] rounded-lg p-4 space-y-3">
                      <p className="text-xs text-zinc-400">
                        The token is not stored in the browser. Reveal the current token or create a new one.
                      </p>
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          onClick={handleRevealToken}
                          disabled={tokenStatus === 'loading'}
                          className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 font-sans text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                        >
                          <Eye size={14} /> Show current token
                        </button>
                        <button
                          onClick={handleRotateToken}
                          disabled={tokenStatus === 'loading'}
                          className="inline-flex items-center gap-1.5 rounded-md border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 font-sans text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50"
                        >
                          <RefreshCw size={14} /> Create new token
                        </button>

                      </div>
                      {tokenStatus === 'loading' && (
                        <p className="text-xs text-zinc-400">{tokenMessage || 'Working...'}</p>
                      )}
                      {tokenStatus === 'error' && (
                        <p className="text-xs text-red-400">{tokenMessage}</p>
                      )}
                      {tokenStatus === 'success' && (
                        <p className="text-xs text-emerald-400">{tokenMessage}</p>
                      )}
                      <p className="text-xs text-zinc-500">
                        Creating a new token immediately invalidates the current one for active clients.
                      </p>
                    </div>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between gap-3 mb-2">
                    <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">API connection snippet</label>
                    <button
                      type="button"
                      onClick={() => copyText(envSnippet, 'env-snippet')}
                      disabled={!envSnippet}
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-900 text-xs font-medium transition-colors disabled:opacity-40"
                    >
                      {copiedKey === 'env-snippet' ? <Check size={14} /> : <Copy size={14} />}
                      {copiedKey === 'env-snippet' ? 'Copied' : 'Copy snippet'}
                    </button>
                  </div>
                  <pre className="bg-[#050505] border border-zinc-800 rounded-lg p-4 overflow-x-auto text-xs font-mono text-zinc-300 custom-scrollbar whitespace-pre-wrap">
{envSnippet || 'Reveal the token and configure the public URL from the panel to generate a copy-ready snippet.'}
                  </pre>
                  <p className="mt-2 text-xs text-zinc-500">
                     Prefer the public libSQL URL only when the effective type is `LIBSQL`. If the runtime shows `local-file`, the base is still operating as a local SQLite database.
                  </p>
                </div>

                {database?.embeddedReplicaSupported && syncUrl && (
                  <div>
                    <div className="flex items-center justify-between gap-3 mb-2">
                      <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider">Embedded replica snippet (ERP)</label>
                      <button
                        type="button"
                        onClick={() => copyText(embeddedSnippet, 'embedded-snippet')}
                        disabled={!embeddedSnippet}
                        className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-900 text-xs font-medium transition-colors disabled:opacity-40"
                      >
                        {copiedKey === 'embedded-snippet' ? <Check size={14} /> : <Copy size={14} />}
                        {copiedKey === 'embedded-snippet' ? 'Copied' : 'Copy snippet'}
                      </button>
                    </div>
                    <pre className="bg-[#050505] border border-zinc-800 rounded-lg p-4 overflow-x-auto text-xs font-mono text-zinc-300 custom-scrollbar whitespace-pre-wrap">
{embeddedSnippet}
                    </pre>
                    <p className="mt-2 text-xs text-zinc-500">
                      This keeps a local file in the ERP and syncs against this self-hosted libSQL primary. Reveal the token to fill in the JWT.
                    </p>
                    {database?.gatewayEnabled && (
                      <p className="mt-2 text-xs text-amber-300">
                        The policy gateway does not cover embedded replica sync. Use the direct
                        remote client if Block Reads/Writes must apply to the ERP.
                      </p>
                    )}
                  </div>
                )}

                {database?.runtimeProvider === 'local-file' && (
                  <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs text-amber-300">
                    This database is <strong>LOCAL-FILE</strong>. It only exposes the HTTP pipeline and does
                    not implement libSQL replication, so it cannot be used as <code>TURSO_SYNC_URL</code>.
                    Convert it to a libSQL namespace/runtime to use an embedded replica.
                  </div>
                )}
              </div>
            </div>

            {/* Quick Actions / Tips */}
            <div className="border border-zinc-800/80 rounded-xl bg-[#0f0f0f] p-6">
              <h3 className="font-medium text-zinc-200 mb-4 flex items-center gap-2">
                <Key size={16} className="text-zinc-400" /> Connecting to your database
              </h3>
              <p className="text-sm text-zinc-400 mb-4">
                Use the <code className="text-blue-400 bg-blue-400/10 px-1 rounded">@libsql/client</code> package in your Next.js API or server actions, and prefer the public libSQL URL generated by the panel when it is available.
              </p>
              <pre className="bg-[#050505] border border-zinc-800 p-4 rounded-lg overflow-x-auto text-xs font-mono text-zinc-300 custom-scrollbar">
{`import { createClient } from '@libsql/client';

const client = createClient({
  url: "${preferredServerUrl || 'YOUR_CONNECTION_URL'}",
  authToken: "${revealedToken || 'YOUR_AUTH_TOKEN'}",
});

const rs = await client.execute("SELECT * FROM users");
console.log(rs.rows);`}
              </pre>
            </div>

            {/* ERP & High-Concurrency Performance Tuning */}
            <div className="border border-zinc-800/80 rounded-xl bg-[#0f0f0f] overflow-hidden">
              <div className="px-6 py-4 border-b border-zinc-800/80 bg-zinc-900/30 flex items-center gap-2">
                <Zap size={16} className="text-amber-400 animate-pulse" />
                <h3 className="font-medium text-zinc-200">ERP & High-Concurrency Performance Tuning</h3>
              </div>
              <div className="p-6 space-y-4">
                <p className="text-sm text-zinc-400">
                  SQLite/libSQL is blazingly fast but requires active connection tuning under concurrent loads (like an ERP). LibSQLite has optimized the database server with WAL and synchronous NORMAL modes, but your ERP client connection should also run the following recommended settings:
                </p>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="bg-[#050505] border border-zinc-800/60 rounded-lg p-3">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400"></span>
                      <h4 className="text-xs font-semibold text-zinc-300 uppercase tracking-wider">Busy Timeout (Critical)</h4>
                    </div>
                    <p className="text-xs text-zinc-500">
                      Prevents immediate <code className="text-amber-400 bg-amber-400/5 px-1 rounded font-mono">SQLITE_BUSY</code> failures by telling the client to wait up to 10s for other writes to finish.
                    </p>
                  </div>
                  
                  <div className="bg-[#050505] border border-zinc-800/60 rounded-lg p-3">
                    <div className="flex items-center gap-2 mb-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                      <h4 className="text-xs font-semibold text-zinc-300 uppercase tracking-wider">Synchronous Normal</h4>
                    </div>
                    <p className="text-xs text-zinc-500">
                      Reduces disk I/O bottlenecks by syncing transactions in WAL chunks, speeding up writes by up to 100x safely.
                    </p>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-500 uppercase tracking-wider mb-2">Recommended Connection Hook (Node.js)</label>
                  <pre className="bg-[#050505] border border-zinc-800 p-4 rounded-lg overflow-x-auto text-xs font-mono text-zinc-300 custom-scrollbar whitespace-pre">
{`import { createClient } from '@libsql/client';

const client = createClient({
  url: "${preferredServerUrl || 'YOUR_CONNECTION_URL'}",
  authToken: "${revealedToken || 'YOUR_AUTH_TOKEN'}",
});

// Optimization: Apply concurrency settings on connection startup
await client.execute(\`
  PRAGMA busy_timeout = 10000;
  PRAGMA synchronous = NORMAL;
  PRAGMA cache_size = -20000;
  PRAGMA temp_store = MEMORY;
\`);`}
                  </pre>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-6">
            {/* Storage / Meta info */}
            <div className="border border-zinc-800/80 rounded-xl bg-[#0f0f0f] overflow-hidden">
              <div className="px-6 py-4 border-b border-zinc-800/80 bg-zinc-900/30 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <HardDrive size={16} className="text-zinc-400" />
                  <h2 className="font-medium text-zinc-200">Storage Information</h2>
                </div>
                <button
                  type="button"
                  onClick={() => { void loadUsage(); }}
                  disabled={usageLoading}
                  className="p-1 text-zinc-500 hover:text-zinc-300 hover:bg-zinc-800 rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                  title="Refresh storage information"
                  aria-label="Refresh storage information"
                >
                  <RefreshCw size={14} className={usageLoading ? 'animate-spin' : ''} />
                </button>
              </div>
              <div className="p-6 space-y-4">
                <div className="flex items-start justify-between gap-4 border-b border-zinc-800/50 pb-3">
                  <span className="text-sm text-zinc-500">Storage Used</span>
                  <div className="text-right">
                    <div className="text-sm font-medium text-zinc-200">{storageValue}</div>
                    {storageDetail && (
                      <div className="text-[11px] text-zinc-500" title={usageError || undefined}>
                        {storageDetail}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-start justify-between gap-4 border-b border-zinc-800/50 pb-3">
                  <span className="text-sm text-zinc-500">Read / Write Ratio</span>
                  <div className="text-right">
                    <div className="text-sm font-medium text-zinc-200">{ioValue}</div>
                    {ioDetail && <div className="text-[11px] text-zinc-500">{ioDetail}</div>}
                  </div>
                </div>
                <div className="flex justify-between items-center border-b border-zinc-800/50 pb-3">
                  <span className="text-sm text-zinc-500">Database ID</span>
                  <span className="text-xs font-mono text-zinc-400">{database?.id}</span>
                </div>
                <p className="text-[11px] leading-relaxed text-zinc-600">
                  Read/write metrics count only queries routed through the panel or policy gateway.
                </p>
              </div>
            </div>
          </div>
        </div>

        {database && (
          <div className="mt-6">
            <DatabaseProtectionCard
              database={database}
              onUpdated={(updated) => setDatabase(updated)}
            />
          </div>
        )}

        {database && (
          <div className="mt-6">
            <SnapshotsCard
              database={database}
              onRestored={(newDatabaseId, newToken, newDatabaseName) => {
                setEphemeralDatabaseToken(
                  newDatabaseId,
                  newToken,
                  newDatabaseName || database.name,
                );
                router.push(`/databases/${newDatabaseId}`);
              }}
            />
          </div>
        )}

        {database && (
          <div className="mt-6">
            <DatabaseDangerZone
              database={database}
              onTokenInvalidated={handleTokenInvalidated}
              onDeleted={handleDatabaseDeleted}
            />
          </div>
        )}
      </div>

      {isEditOpen && database && (
        <EditDatabaseModal
          database={database}
          onClose={() => setIsEditOpen(false)}
          onSaved={async () => {
            setIsEditOpen(false);
            await loadDatabase();
          }}
        />
      )}

      {isConvertOpen && database && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px] modal-backdrop">
          <div className="w-full max-w-[560px] rounded-xl border border-zinc-800/80 bg-[#0f0f0f] p-6 shadow-2xl modal-content">
            <div className="mb-6 flex items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold text-zinc-100">Make database public libSQL</h2>
                <p className="mt-1 text-sm text-zinc-400">
                  Creates a dedicated libsql-server, returns a libsql:// URL and JWT, and keeps the current local file as a backup.
                </p>
              </div>
              <button onClick={() => setIsConvertOpen(false)} className="rounded-md p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300">
                <X size={20} />
              </button>
            </div>

            {convertError && (
              <div className="mb-4 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-400">
                {convertError}
              </div>
            )}

            <form onSubmit={handleConvertToPublic} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">Subdomain</label>
                <input
                  type="text"
                  value={convertSubdomain}
                  onChange={(e) => setConvertSubdomain(e.target.value)}
                  placeholder="mydb-db"
                  className="w-full rounded-lg border border-zinc-800 bg-[#050505] px-3 py-2 text-sm text-zinc-100 focus:border-zinc-600 focus:outline-none"
                />
                <p className="mt-2 text-xs text-zinc-500">
                  The final URL is built by the backend: a shared sqld namespace host under
                  <code className="mx-1 text-zinc-400">DATABASE_PUBLIC_DOMAIN</code>, or a dedicated
                  runtime host. The first DNS label must match the namespace for embedded replicas.
                </p>
              </div>

              <div className="rounded-lg border border-zinc-800 bg-[#050505] p-3 text-xs text-zinc-400">
                <p className="font-medium text-zinc-300">Before converting:</p>
                <ul className="mt-2 list-disc space-y-1 pl-4">
                  <li>Configure the public routing and TLS for the resulting URL.</li>
                  <li>The current local file is kept as a backup.</li>
                  <li>Clients must switch to the new sync URL and JWT.</li>
                </ul>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsConvertOpen(false)}
                  className="rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-sm text-zinc-200 hover:bg-zinc-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isConverting}
                  className="rounded-lg bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-white disabled:opacity-50"
                >
                  {isConverting ? 'Creating public libSQL endpoint...' : 'Convert to libSQL'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}

function EditDatabaseModal({
  database,
  onClose,
  onSaved,
}: {
  database: DatabaseDetail;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState(database.name);
  const [status, setStatus] = useState(database.status);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;

    setError('');
    setSaving(true);
    try {
      await apiRequest(`/databases/${database.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: name.trim(), status }),
      });
      await onSaved();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px] modal-backdrop">
      <div className="w-full max-w-[520px] rounded-xl border border-zinc-800/80 bg-[#0f0f0f] p-6 shadow-2xl modal-content">
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-zinc-100">Edit Database</h2>
            <p className="mt-1 text-sm text-zinc-400">Update the database name or status.</p>
          </div>
          <button onClick={onClose} className="rounded-md p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300">
            <X size={20} />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-400">
            {error}
          </div>
        )}

        <form onSubmit={handleSave} className="space-y-4">
          <div className="flex items-center gap-4">
            <label className="w-20 text-sm font-medium text-zinc-300">Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="flex-1 rounded-lg border border-zinc-800 bg-[#050505] px-3 py-2 text-sm text-zinc-100 focus:border-zinc-600 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-4">
            <label className="w-20 text-sm font-medium text-zinc-300">Status</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="flex-1 rounded-lg border border-zinc-800 bg-[#050505] px-3 py-2 text-sm text-zinc-100 focus:border-zinc-600 focus:outline-none"
            >
              <option value="active">active</option>
              <option value="inactive">inactive</option>
              <option value="error">error</option>
            </select>
          </div>

          <div className="mt-8 flex justify-end gap-3 border-t border-zinc-800/60 pt-4">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-zinc-200">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="rounded-lg bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 transition-colors hover:bg-white disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
