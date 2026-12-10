'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  ChevronDown,
  Database,
  Download,
  FileText,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatBytes, formatNumber } from '../lib/format';

type ExportWarning = {
  code: string;
  message: string;
  object?: string;
};

type ExportJob = {
  id: string;
  status: 'queued' | 'preparing' | 'uploading' | 'converting' | 'validating' | 'ready' | 'failed' | 'expired';
  format: 'postgresql';
  downloadFormats: Array<'sql' | 'dump' | 'manifest'>;
  sourceBytes: number;
  sqlBytes: number;
  dumpBytes: number;
  sourceTables: number | null;
  sourceRows: number | null;
  warnings: ExportWarning[];
  errorMessage: string | null;
  expiresAt: string;
  createdAt: string;
  finishedAt: string | null;
};

type ExportCapabilities = {
  sqlite: { enabled: boolean; consistentSnapshot: boolean };
  postgresql: {
    enabled: boolean;
    available: boolean;
    reason: string | null;
    formats: string[];
    maxSourceBytes: number;
    retentionHours: number;
    limitations: string[];
  };
};

type DatabaseExportMenuProps = {
  databaseId: string;
  databaseName: string;
};

const ACTIVE_STATUSES = new Set(['queued', 'preparing', 'uploading', 'converting', 'validating']);

function isActive(status: ExportJob['status']) {
  return ACTIVE_STATUSES.has(status);
}

function statusLabel(status: ExportJob['status']) {
  switch (status) {
    case 'queued':
      return 'Export queued';
    case 'preparing':
      return 'Creating consistent snapshot';
    case 'uploading':
      return 'Sending snapshot to exporter';
    case 'converting':
      return 'Converting to PostgreSQL';
    case 'validating':
      return 'Validating restored dump';
    case 'ready':
      return 'PostgreSQL export ready';
    case 'failed':
      return 'PostgreSQL export failed';
    case 'expired':
      return 'PostgreSQL export expired';
    default:
      return 'Preparing export';
  }
}

function progressFor(status: ExportJob['status']) {
  switch (status) {
    case 'queued': return 10;
    case 'preparing': return 30;
    case 'uploading': return 50;
    case 'converting': return 70;
    case 'validating': return 90;
    case 'ready': return 100;
    default: return 0;
  }
}

function triggerDownload(url: string) {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export function DatabaseExportMenu({ databaseId, databaseName }: DatabaseExportMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [capabilities, setCapabilities] = useState<ExportCapabilities | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState('');
  const [job, setJob] = useState<ExportJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;

    apiRequest<ExportCapabilities>(`/databases/${databaseId}/export-capabilities`)
      .then((result) => {
        if (!cancelled) setCapabilities(result);
      })
      .catch((err: any) => {
        if (!cancelled) setCapabilitiesError(err?.message || 'Export options unavailable');
      });

    apiRequest<{ exports: ExportJob[] }>(`/databases/${databaseId}/exports`)
      .then((result) => {
        if (cancelled) return;
        const current = result.exports.find((entry) => isActive(entry.status))
          || result.exports.find((entry) => entry.status === 'ready' && new Date(entry.expiresAt).getTime() > Date.now());
        if (current) setJob(current);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [databaseId]);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointer = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('keydown', handleKey);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!job || !isActive(job.status)) return;
    let cancelled = false;
    let timer: number | null = null;
    const exportId = job.id;

    const poll = async () => {
      try {
        const result = await apiRequest<{ export: ExportJob }>(
          `/databases/${databaseId}/exports/${exportId}`,
        );
        if (cancelled) return;
        setJob(result.export);
        setError('');
        if (result.export.status === 'ready') {
          setMenuOpen(true);
          setNotice('PostgreSQL export ready. Choose .sql or .dump to download.');
          return;
        }
        if (isActive(result.export.status)) timer = window.setTimeout(poll, 2500);
      } catch (err: any) {
        if (cancelled) return;
        // A transient poll error must not hide a healthy worker job. Keep
        // polling until the backend reports a terminal state.
        setError(err?.message || 'Could not refresh export status');
        timer = window.setTimeout(poll, 5000);
      }
    };

    timer = window.setTimeout(poll, 1200);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [databaseId, job?.id, job?.status]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const startPostgresExport = async (format: 'sql' | 'dump') => {
    if (starting) return;
    setStarting(true);
    setError('');
    setNotice('');
    try {
      const result = await apiRequest<{ export: ExportJob }>(`/databases/${databaseId}/exports`, {
        method: 'POST',
        body: JSON.stringify({ format: 'postgresql' }),
      });
      setJob(result.export);
      setMenuOpen(false);
      setNotice(`PostgreSQL ${format === 'sql' ? '.sql' : '.dump'} export started. This can take a few minutes.`);
    } catch (err: any) {
      setError(err?.message || 'Could not start PostgreSQL export');
    } finally {
      setStarting(false);
    }
  };

  const downloadSqlite = () => {
    setError('');
    setNotice('SQLite download started. The file is generated from a consistent snapshot.');
    triggerDownload(`/api/v1/databases/${databaseId}/download`);
    setMenuOpen(false);
  };

  const downloadPostgres = (format: 'sql' | 'dump' | 'manifest') => {
    if (!job || job.status !== 'ready') return;
    if (new Date(job.expiresAt).getTime() <= Date.now()) {
      setError('This export has expired. Generate a new PostgreSQL export.');
      return;
    }
    setError('');
    setNotice(`Download started (${format === 'manifest' ? 'manifest' : `.${format}`}).`);
    triggerDownload(`/api/v1/databases/${databaseId}/exports/${job.id}/download?format=${format}`);
  };

  const postgresEnabled = Boolean(capabilities?.postgresql.enabled && capabilities?.postgresql.available);
  const postgresReason = capabilities?.postgresql.reason
    || (capabilities?.postgresql.enabled ? 'The PostgreSQL export worker is not available.' : '');
  const active = Boolean(job && isActive(job.status));
  const busy = starting || active;

  let buttonLabel = 'Download';
  if (starting) buttonLabel = 'Starting...';
  else if (active) buttonLabel = 'Preparing PostgreSQL...';
  else if (job?.status === 'ready') buttonLabel = 'Download';

  return (
    <div className="relative flex flex-col items-end" ref={menuRef}>
      <button
        type="button"
        onClick={() => setMenuOpen((open) => !open)}
        disabled={starting}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-busy={busy}
        className="flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-700 disabled:cursor-wait disabled:opacity-60"
      >
        <RefreshCw size={16} className={busy ? 'animate-spin' : 'hidden'} />
        {!busy && <Download size={16} />}
        {buttonLabel}
        <ChevronDown size={14} className={`transition-transform ${menuOpen ? 'rotate-180' : ''}`} />
      </button>

      {(notice || error || job?.status === 'failed' || job?.status === 'ready') && (
        <div className="mt-1 max-w-[20rem] text-right text-[11px]" aria-live="polite">
          {error || job?.status === 'failed' ? (
            <span className="text-red-400">{error || job?.errorMessage || 'PostgreSQL export failed'}</span>
          ) : notice ? (
            <span className="text-zinc-500">{notice}</span>
          ) : job?.status === 'ready' ? (
            <span className="text-emerald-400">
              PostgreSQL ready{job.warnings.length ? ` · ${job.warnings.length} warning(s)` : ''}
            </span>
          ) : null}
        </div>
      )}

      {menuOpen && (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-2 w-[21rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-zinc-700 bg-[#0f0f0f] shadow-2xl shadow-black/60"
        >
          <div className="border-b border-zinc-800 px-4 py-3">
            <p className="text-sm font-medium text-zinc-100">Download database</p>
            <p className="mt-0.5 text-xs text-zinc-500">{databaseName}</p>
          </div>

          <div className="p-2">
            <button
              type="button"
              role="menuitem"
              onClick={downloadSqlite}
              className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-zinc-800/80"
            >
              <Database size={17} className="mt-0.5 shrink-0 text-blue-400" />
              <span className="min-w-0">
                <span className="block text-sm text-zinc-200">SQLite database</span>
                <span className="mt-0.5 block text-xs text-zinc-500">
                  .db · consistent snapshot, safe while the database is live
                </span>
              </span>
            </button>
          </div>

          <div className="border-t border-zinc-800 px-4 pb-2 pt-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">PostgreSQL logical dump</p>
              {job?.status === 'ready' && (
                <span className="rounded border border-emerald-500/20 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-400">
                  validated
                </span>
              )}
            </div>

            {active ? (
              <div className="mt-3 rounded-lg border border-blue-500/20 bg-blue-500/5 p-3">
                <div className="flex items-center gap-2 text-xs text-blue-300">
                  <RefreshCw size={13} className="animate-spin" />
                  <span>{statusLabel(job!.status)}</span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-blue-400 transition-all duration-500"
                    style={{ width: `${progressFor(job!.status)}%` }}
                  />
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">
                  The export continues if you close this menu. SQLite remains available.
                </p>
              </div>
            ) : job?.status === 'ready' ? (
              <div className="mt-2 space-y-2">
                <div className="flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-300">
                  <CheckCircle2 size={14} />
                  <span>
                    Restore-validated
                    {job.sourceTables ? ` · ${formatNumber(job.sourceTables)} tables` : ''}
                    {job.sourceRows ? ` · ${formatNumber(job.sourceRows)} rows` : ''}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => downloadPostgres('sql')}
                    className="flex items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <FileText size={14} /> .sql
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => downloadPostgres('dump')}
                    className="flex items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <Archive size={14} /> .dump
                  </button>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => downloadPostgres('manifest')}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-400 hover:bg-zinc-900"
                >
                  <FileText size={12} /> Manifest and warnings
                </button>
                {job.warnings.length > 0 && (
                  <p className="text-[11px] leading-relaxed text-amber-400/90">
                    {job.warnings.length} warning(s). Review the manifest before using this dump in production.
                  </p>
                )}
                {(job.sqlBytes > 0 || job.dumpBytes > 0) && (
                  <p className="text-[11px] text-zinc-500">
                    {job.sqlBytes > 0 ? `${formatBytes(job.sqlBytes)} .sql` : ''}
                    {job.sqlBytes > 0 && job.dumpBytes > 0 ? ' · ' : ''}
                    {job.dumpBytes > 0 ? `${formatBytes(job.dumpBytes)} .dump` : ''}
                  </p>
                )}
              </div>
            ) : job?.status === 'failed' || job?.status === 'expired' ? (
              <div className="mt-2 space-y-2">
                <div className="flex items-start gap-2 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">
                  <XCircle size={14} className="mt-0.5 shrink-0" />
                  <span className="break-words">{job.errorMessage || statusLabel(job.status)}</span>
                </div>
                {postgresEnabled && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => startPostgresExport('sql')}
                    disabled={starting}
                    className="flex w-full items-center justify-center gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50"
                  >
                    <RefreshCw size={14} /> Try again
                  </button>
                )}
              </div>
            ) : postgresEnabled ? (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => startPostgresExport('sql')}
                  disabled={starting}
                  className="flex items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                >
                  <FileText size={14} /> .sql
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => startPostgresExport('dump')}
                  disabled={starting}
                  className="flex items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                >
                  <Archive size={14} /> .dump
                </button>
              </div>
            ) : (
              <div className="mt-2 rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-xs leading-relaxed text-zinc-500">
                {capabilitiesError || postgresReason || 'Checking PostgreSQL export availability...'}
              </div>
            )}

            {postgresEnabled && !active && job?.status !== 'ready' && (
              <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">
                Generated with pgloader, then restored into a clean PostgreSQL instance before download.
              </p>
            )}
          </div>

          <div className="border-t border-zinc-800 px-4 py-2.5">
            <p className="text-[10px] leading-relaxed text-zinc-600">
              Downloads are private to this panel and generated from the live database without changing it.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
