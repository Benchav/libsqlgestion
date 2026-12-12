'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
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

type ExportFormat = 'sqlite' | 'postgresql';
type ExportDownloadFormat = 'db' | 'sql' | 'dump' | 'manifest';
type ExportStatus = 'queued' | 'preparing' | 'uploading' | 'converting' | 'validating' | 'ready' | 'failed' | 'expired';

type ExportJob = {
  id: string;
  databaseId: string;
  status: ExportStatus;
  format: ExportFormat;
  phase: string | null;
  downloadFormats: ExportDownloadFormat[];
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
  sqlite: { enabled: boolean; consistentSnapshot: boolean; asynchronous?: boolean };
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

const ACTIVE_STATUSES = new Set<ExportStatus>([
  'queued',
  'preparing',
  'uploading',
  'converting',
  'validating',
]);

function isActive(status: ExportStatus) {
  return ACTIVE_STATUSES.has(status);
}

function isExpired(job: ExportJob) {
  return !Number.isFinite(new Date(job.expiresAt).getTime())
    || new Date(job.expiresAt).getTime() <= Date.now();
}

function sqlitePhaseLabel(job: ExportJob) {
  switch (job.phase) {
    case 'waiting': return 'Waiting for snapshot engine';
    case 'snapshot': return 'Creating SQLite snapshot';
    case 'dump': return 'Requesting libSQL dump';
    case 'replay': return 'Rebuilding consistent SQLite snapshot';
    case 'verify': return 'Verifying snapshot integrity';
    case 'queued': return 'Download queued';
    default:
      if (job.status === 'ready') return 'SQLite snapshot ready';
      if (job.status === 'failed') return 'SQLite download failed';
      if (job.status === 'expired') return 'SQLite download expired';
      return 'Preparing SQLite snapshot';
  }
}

function postgresPhaseLabel(status: ExportStatus) {
  switch (status) {
    case 'queued': return 'Export queued';
    case 'preparing': return 'Creating consistent snapshot';
    case 'uploading': return 'Sending snapshot to exporter';
    case 'converting': return 'Converting to PostgreSQL';
    case 'validating': return 'Validating restored dump';
    case 'ready': return 'PostgreSQL export ready';
    case 'failed': return 'PostgreSQL export failed';
    case 'expired': return 'PostgreSQL export expired';
    default: return 'Preparing export';
  }
}

function jobLabel(job: ExportJob) {
  return job.format === 'sqlite' ? sqlitePhaseLabel(job) : postgresPhaseLabel(job.status);
}

function progressFor(job: ExportJob) {
  if (job.format === 'sqlite') {
    if (job.status === 'ready') return 100;
    if (job.status === 'queued') return 5;
    switch (job.phase) {
      case 'waiting': return 10;
      case 'snapshot': return 20;
      case 'dump': return 35;
      case 'replay': return 60;
      case 'verify': return 85;
      default: return 15;
    }
  }
  switch (job.status) {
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

// Remember that the user already pressed Download so a reload during the
// (sometimes minutes-long) snapshot preparation does not lose the intent.
// The backend keeps a ready snapshot for 60 minutes and preparation times out
// after 30, so 65 minutes is a safe upper bound for a still-useful download.
const DOWNLOAD_INTENT_PREFIX = 'libsqlite.downloadIntent.v1:';
const DOWNLOAD_INTENT_TTL_MS = 65 * 60 * 1000;

function downloadIntentKey(databaseId: string) {
  return `${DOWNLOAD_INTENT_PREFIX}${databaseId}`;
}

function readDownloadIntent(databaseId: string) {
  if (typeof window === 'undefined') return false;
  try {
    const key = downloadIntentKey(databaseId);
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return false;
    const timestamp = Number(raw);
    if (!Number.isFinite(timestamp) || timestamp <= 0 || Date.now() - timestamp > DOWNLOAD_INTENT_TTL_MS) {
      window.sessionStorage.removeItem(key);
      return false;
    }
    return true;
  } catch {
    // Storage can be unavailable (private mode, quota, policy). Treat it as
    // "no persisted intent"; the in-memory flow still works.
    return false;
  }
}

function writeDownloadIntent(databaseId: string) {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(downloadIntentKey(databaseId), String(Date.now()));
  } catch {
    // The in-memory ref keeps the current page working even if storage fails.
  }
}

function clearDownloadIntent(databaseId: string) {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(downloadIntentKey(databaseId));
  } catch {
    // Ignore storage failures.
  }
}

function useExportJobPolling(
  databaseId: string,
  job: ExportJob | null,
  setJob: React.Dispatch<React.SetStateAction<ExportJob | null>>,
  onReady: (readyJob: ExportJob) => void,
  onError: (message: string) => void,
) {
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
        onError('');
        if (result.export.status === 'ready') {
          onReady(result.export);
          return;
        }
        if (isActive(result.export.status)) timer = window.setTimeout(poll, 2500);
      } catch (err: any) {
        if (cancelled) return;
        // A transient poll error must not hide a preparation that is still
        // running. Keep polling until the backend reports a terminal state.
        onError(err?.message || 'Could not refresh download status');
        timer = window.setTimeout(poll, 5000);
      }
    };

    timer = window.setTimeout(poll, 1000);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [databaseId, job?.id, job?.status, onReady, onError, setJob]);
}

export function DatabaseExportMenu({ databaseId, databaseName }: DatabaseExportMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [capabilities, setCapabilities] = useState<ExportCapabilities | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState('');
  const [sqliteJob, setSqliteJob] = useState<ExportJob | null>(null);
  const [postgresJob, setPostgresJob] = useState<ExportJob | null>(null);
  const [starting, setStarting] = useState<ExportFormat | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [downloadStarted, setDownloadStarted] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Latest databaseId for async callbacks that may outlive a route change.
  const databaseIdRef = useRef(databaseId);
  databaseIdRef.current = databaseId;
  // Polling callbacks must read the latest intent, so this is a ref and not
  // state. It is armed by the Download button and consumed exactly once.
  const autoDownloadArmedRef = useRef(false);
  const lastAutoDownloadedRef = useRef<string | null>(null);
  const downloadFeedbackTimerRef = useRef<number | null>(null);

  const armAutoDownload = useCallback(() => {
    autoDownloadArmedRef.current = true;
    writeDownloadIntent(databaseId);
  }, [databaseId]);

  const disarmAutoDownload = useCallback(() => {
    autoDownloadArmedRef.current = false;
    clearDownloadIntent(databaseId);
  }, [databaseId]);

  useEffect(() => {
    let cancelled = false;

    // Restore a download the user explicitly asked for before a reload. The
    // intent is scoped per database, so it never leaks across databases.
    autoDownloadArmedRef.current = readDownloadIntent(databaseId);
    lastAutoDownloadedRef.current = null;
    setSqliteJob(null);
    setPostgresJob(null);
    setStarting(null);
    setCapabilities(null);
    setCapabilitiesError('');
    setError('');
    setNotice('');
    setMenuOpen(false);
    if (downloadFeedbackTimerRef.current !== null) {
      window.clearTimeout(downloadFeedbackTimerRef.current);
      downloadFeedbackTimerRef.current = null;
    }
    setDownloading(false);
    setDownloadStarted(false);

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
        const latestFor = (format: ExportFormat) => {
          const entries = result.exports.filter((entry) => entry.format === format);
          return entries.find((entry) => isActive(entry.status))
            || entries.find((entry) => entry.status === 'ready' && !isExpired(entry))
            || null;
        };
        setSqliteJob((current) => current ?? latestFor('sqlite'));
        setPostgresJob((current) => current ?? latestFor('postgresql'));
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

  const beginSqliteDownload = useCallback((job: ExportJob) => {
    if (job.databaseId !== databaseId) return;
    if (isExpired(job)) {
      disarmAutoDownload();
      setDownloading(false);
      setError('This SQLite snapshot has expired. Press Download to generate a new one.');
      return;
    }

    disarmAutoDownload();
    setError('');
    setNotice('');
    setMenuOpen(false);
    setDownloadStarted(false);
    setDownloading(true);
    triggerDownload(`/api/v1/databases/${databaseId}/exports/${job.id}/download?format=db`);

    // The browser owns the transfer after this point. Keep a short animated
    // hand-off instead of pretending to know when the file reached the disk.
    if (downloadFeedbackTimerRef.current !== null) {
      window.clearTimeout(downloadFeedbackTimerRef.current);
    }
    downloadFeedbackTimerRef.current = window.setTimeout(() => {
      setDownloading(false);
      setDownloadStarted(true);
      downloadFeedbackTimerRef.current = window.setTimeout(() => {
        setDownloadStarted(false);
        downloadFeedbackTimerRef.current = null;
      }, 4000);
    }, 2500);
  }, [databaseId, disarmAutoDownload]);

  useEffect(() => {
    return () => {
      if (downloadFeedbackTimerRef.current !== null) {
        window.clearTimeout(downloadFeedbackTimerRef.current);
      }
    };
  }, []);

  const handleSqliteReady = useCallback((_readyJob: ExportJob) => {
    // When the user pressed Download, the effect below performs the final
    // step automatically. Otherwise keep the prepared artifact reachable.
    if (autoDownloadArmedRef.current) return;
    setMenuOpen(true);
    setNotice('SQLite snapshot ready. Download the .db below.');
  }, []);

  const handlePostgresReady = useCallback((readyJob: ExportJob) => {
    setMenuOpen(true);
    setNotice(
      readyJob.warnings.length
        ? `PostgreSQL export ready with ${readyJob.warnings.length} warning(s). Review the manifest.`
        : 'PostgreSQL export ready. Choose .sql or .dump to download.',
    );
  }, []);

  const handlePollError = useCallback((message: string) => {
    setError(message);
  }, []);

  useExportJobPolling(databaseId, sqliteJob, setSqliteJob, handleSqliteReady, handlePollError);
  useExportJobPolling(databaseId, postgresJob, setPostgresJob, handlePostgresReady, handlePollError);

  useEffect(() => {
    if (!autoDownloadArmedRef.current) return;
    const job = sqliteJob;
    if (!job || job.format !== 'sqlite' || job.databaseId !== databaseId) return;

    if (job.status === 'failed' || job.status === 'expired') {
      disarmAutoDownload();
      return;
    }
    if (job.status !== 'ready') return;
    if (isExpired(job)) {
      disarmAutoDownload();
      setError('This SQLite snapshot has expired. Press Download to generate a new one.');
      return;
    }
    if (lastAutoDownloadedRef.current === job.id) {
      disarmAutoDownload();
      return;
    }

    lastAutoDownloadedRef.current = job.id;
    beginSqliteDownload(job);
  }, [databaseId, sqliteJob, beginSqliteDownload, disarmAutoDownload]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const startSqliteDownload = async () => {
    if (starting) return;
    if (sqliteJob && isActive(sqliteJob.status)) {
      // A snapshot is already being prepared (for example by another tab).
      // Attach to it and download as soon as it becomes ready.
      armAutoDownload();
      setMenuOpen(false);
      return;
    }

    armAutoDownload();
    setStarting('sqlite');
    setError('');
    setNotice('');
    setDownloading(false);
    setDownloadStarted(false);
    if (downloadFeedbackTimerRef.current !== null) {
      window.clearTimeout(downloadFeedbackTimerRef.current);
      downloadFeedbackTimerRef.current = null;
    }

    try {
      const result = await apiRequest<{ export: ExportJob }>(`/databases/${databaseId}/exports`, {
        method: 'POST',
        body: JSON.stringify({ format: 'sqlite' }),
      });
      if (databaseIdRef.current !== databaseId) return;
      setSqliteJob(result.export);
      setMenuOpen(false);
    } catch (err: any) {
      if (databaseIdRef.current !== databaseId) return;
      // The backend allows a single SQLite snapshot per database. Adopt the
      // winning job only when the failure is that specific 409; unrelated
      // errors must keep their original message.
      const alreadyRunning = /already running/i.test(String(err?.message || ''));
      let adopted: ExportJob | null = null;
      if (alreadyRunning) {
        try {
          const result = await apiRequest<{ exports: ExportJob[] }>(`/databases/${databaseId}/exports`);
          const sqliteEntries = result.exports.filter((entry) => entry.format === 'sqlite');
          adopted = sqliteEntries.find((entry) => isActive(entry.status))
            || sqliteEntries.find((entry) => entry.status === 'ready' && !isExpired(entry))
            || null;
        } catch {
          // Fall through to the original error.
        }
      }

      if (databaseIdRef.current !== databaseId) return;
      if (adopted) {
        setSqliteJob(adopted);
        setMenuOpen(false);
        setError('');
      } else {
        disarmAutoDownload();
        setError(err?.message || 'Could not start the SQLite download');
      }
    } finally {
      if (databaseIdRef.current === databaseId) setStarting(null);
    }
  };

  const startPostgresExport = async (format: 'sql' | 'dump') => {
    if (starting || (postgresJob && isActive(postgresJob.status))) return;
    setStarting('postgresql');
    setError('');
    setNotice('');
    try {
      const result = await apiRequest<{ export: ExportJob }>(`/databases/${databaseId}/exports`, {
        method: 'POST',
        body: JSON.stringify({ format: 'postgresql' }),
      });
      if (databaseIdRef.current !== databaseId) return;
      setPostgresJob(result.export);
      setMenuOpen(true);
      setNotice(`PostgreSQL ${format === 'sql' ? '.sql' : '.dump'} export started. This can take a few minutes.`);
    } catch (err: any) {
      if (databaseIdRef.current !== databaseId) return;
      setError(err?.message || 'Could not start PostgreSQL export');
    } finally {
      if (databaseIdRef.current === databaseId) setStarting(null);
    }
  };

  const downloadSqlite = (sqliteJob: ExportJob) => {
    disarmAutoDownload();
    beginSqliteDownload(sqliteJob);
  };

  const downloadPostgres = (postgresJob: ExportJob, format: 'sql' | 'dump' | 'manifest') => {
    if (postgresJob.status !== 'ready') return;
    if (isExpired(postgresJob)) {
      setError('This PostgreSQL export has expired. Generate a new export.');
      return;
    }
    setError('');
    setNotice(`Download started (${format === 'manifest' ? 'manifest' : `.${format}`}).`);
    triggerDownload(`/api/v1/databases/${databaseId}/exports/${postgresJob.id}/download?format=${format}`);
    setMenuOpen(false);
  };

  const handlePrimaryDownload = () => {
    if (starting || downloading) return;

    if (sqliteJob?.status === 'ready' && !isExpired(sqliteJob)) {
      beginSqliteDownload(sqliteJob);
      return;
    }

    if (sqliteJob && isActive(sqliteJob.status)) {
      armAutoDownload();
      setMenuOpen(false);
      return;
    }

    // No snapshot yet, or the previous one failed/expired. Starting a new one
    // also arms the automatic download for when it becomes ready.
    void startSqliteDownload();
  };

  const postgresEnabled = Boolean(capabilities?.postgresql.enabled && capabilities?.postgresql.available);
  const postgresReason = capabilities?.postgresql.reason
    || (capabilities?.postgresql.enabled ? 'The PostgreSQL export worker is not available.' : '');
  const sqliteActive = Boolean(sqliteJob && isActive(sqliteJob.status));
  const postgresActive = Boolean(postgresJob && isActive(postgresJob.status));
  const sqliteExpired = Boolean(sqliteJob && sqliteJob.status === 'ready' && isExpired(sqliteJob));
  const primaryBusy = starting === 'sqlite' || sqliteActive || downloading;
  const primaryProgress = starting === 'sqlite'
    ? 5
    : sqliteJob && isActive(sqliteJob.status)
      ? progressFor(sqliteJob)
      : 0;
  const showPrimaryProgress = starting === 'sqlite' || sqliteActive || downloading;
  const failedJob = [sqliteJob, postgresJob].find(
    (entry) => entry && (entry.status === 'failed' || entry.status === 'expired'),
  ) || null;
  const readySqlite = sqliteJob?.status === 'ready' && !isExpired(sqliteJob) ? sqliteJob : null;
  const readyPostgres = postgresJob?.status === 'ready' ? postgresJob : null;
  const statusVisible = Boolean(
    error || notice || failedJob || sqliteExpired || readySqlite || readyPostgres
    || sqliteActive || downloading || downloadStarted,
  );
  // PostgreSQL is an optional, separately deployed worker. Keep the panel
  // focused on SQLite when it is not configured, while still showing any job
  // that was already created so its artifacts remain reachable.
  const showPostgresSection = postgresEnabled || Boolean(postgresJob);

  let buttonLabel = 'Download';
  if (starting === 'sqlite') buttonLabel = 'Starting SQLite...';
  else if (sqliteActive && sqliteJob) buttonLabel = `Preparing ${progressFor(sqliteJob)}%`;
  else if (downloading) buttonLabel = 'Downloading...';
  else if (downloadStarted) buttonLabel = 'Download started';
  else if (
    sqliteJob
    && (sqliteJob.status === 'failed' || sqliteJob.status === 'expired' || sqliteExpired)
  ) {
    buttonLabel = 'Retry download';
  }

  return (
    <div className="relative flex flex-col items-end" ref={menuRef}>
      <div className="flex items-stretch overflow-hidden rounded-lg border border-zinc-700 bg-zinc-800">
        <button
          type="button"
          onClick={handlePrimaryDownload}
          disabled={Boolean(starting) || downloading}
          aria-busy={primaryBusy}
          aria-label={`${buttonLabel} ${databaseName}`}
          className="relative flex items-center gap-2 px-4 py-2 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 disabled:cursor-wait disabled:opacity-60"
        >
          {starting === 'sqlite' || sqliteActive ? (
            <RefreshCw size={16} className="animate-spin" />
          ) : downloading ? (
            <Download size={16} className="animate-bounce" />
          ) : downloadStarted ? (
            <CheckCircle2 size={16} className="animate-scaleIn text-emerald-400" />
          ) : (
            <Download size={16} />
          )}
          {buttonLabel}
          {showPrimaryProgress && (
            <span
              className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-zinc-700/70"
              aria-hidden="true"
            >
              {downloading ? (
                <span className="download-progress-sweep block h-full w-1/3 bg-blue-400" />
              ) : (
                <span
                  className="block h-full bg-blue-400 transition-all duration-500"
                  style={{ width: `${primaryProgress}%` }}
                />
              )}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setMenuOpen((open) => !open)}
          aria-label="More download options"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className="flex items-center border-l border-zinc-700 px-2.5 text-zinc-300 transition-colors hover:bg-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
        >
          <ChevronDown size={14} className={`transition-transform ${menuOpen ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {statusVisible && (
        <div className="mt-1 max-w-[20rem] text-right text-[11px]" aria-live="polite">
          {error || failedJob || sqliteExpired ? (
            <span className="text-red-400">
              {error
                || failedJob?.errorMessage
                || (failedJob ? jobLabel(failedJob) : null)
                || (sqliteExpired
                  ? 'This SQLite snapshot has expired. Press Download to generate a new one.'
                  : 'Download failed')}
            </span>
          ) : downloading ? (
            <span className="text-blue-400">Starting SQLite download…</span>
          ) : sqliteActive && sqliteJob ? (
            <span className="text-blue-400">{jobLabel(sqliteJob)}</span>
          ) : downloadStarted ? (
            <span className="text-emerald-400">
              SQLite download started
              {readySqlite?.sourceBytes ? ` · ${formatBytes(readySqlite.sourceBytes)}` : ''}
            </span>
          ) : notice ? (
            <span className="text-zinc-500">{notice}</span>
          ) : (
            <span className="text-emerald-400">
              {[
                readySqlite ? `SQLite ready · ${formatBytes(readySqlite.sourceBytes)}` : null,
                readyPostgres
                  ? `PostgreSQL ready${readyPostgres.warnings.length ? ` · ${readyPostgres.warnings.length} warning(s)` : ''}`
                  : null,
              ].filter(Boolean).join(' · ')}
            </span>
          )}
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
            {sqliteJob && isActive(sqliteJob.status) ? (
              <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 p-3">
                <div className="flex items-center gap-2 text-xs text-blue-300">
                  <RefreshCw size={13} className="animate-spin" />
                  <span>{jobLabel(sqliteJob)}</span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-blue-400 transition-all duration-500"
                    style={{ width: `${progressFor(sqliteJob)}%` }}
                  />
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">
                  The snapshot continues if you close this menu. The live database is not modified.
                  First-time libSQL snapshots can take several minutes.
                </p>
              </div>
            ) : sqliteJob?.status === 'ready' && !isExpired(sqliteJob) ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-300">
                  <CheckCircle2 size={14} />
                  <span className="min-w-0">
                    SQLite snapshot ready
                    {sqliteJob.sourceBytes ? ` · ${formatBytes(sqliteJob.sourceBytes)}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => downloadSqlite(sqliteJob)}
                  disabled={downloading}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-200 hover:bg-emerald-500/20 disabled:cursor-wait disabled:opacity-50"
                >
                  <Download size={14} /> Download .db
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void startSqliteDownload()}
                  disabled={Boolean(starting)}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-400 hover:bg-zinc-900 disabled:opacity-50"
                >
                  <RefreshCw size={12} /> Generate fresh snapshot
                </button>
              </div>
            ) : sqliteJob && (sqliteJob.status === 'failed' || sqliteJob.status === 'expired' || (sqliteJob.status === 'ready' && isExpired(sqliteJob))) ? (
              <div className="space-y-2">
                <div className="flex items-start gap-2 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">
                  <XCircle size={14} className="mt-0.5 shrink-0" />
                  <span className="break-words">
                    {sqliteJob.errorMessage
                      || (sqliteJob.status === 'ready' && isExpired(sqliteJob)
                        ? 'This SQLite snapshot has expired. Generate a new one.'
                        : jobLabel(sqliteJob))}
                  </span>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void startSqliteDownload()}
                  disabled={Boolean(starting)}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50"
                >
                  <RefreshCw size={14} /> Try SQLite again
                </button>
              </div>
            ) : (
              <button
                type="button"
                role="menuitem"
                onClick={handlePrimaryDownload}
                disabled={Boolean(starting) || sqliteActive}
                className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-zinc-800/80 disabled:cursor-wait disabled:opacity-50"
              >
                <Database size={17} className="mt-0.5 shrink-0 text-blue-400" />
                <span className="min-w-0">
                  <span className="block text-sm text-zinc-200">SQLite database</span>
                  <span className="mt-0.5 block text-xs text-zinc-500">
                    .db · consistent snapshot, downloaded automatically when ready
                  </span>
                </span>
              </button>
            )}
          </div>

          <div className={`border-t border-zinc-800 px-4 pb-2 pt-3${showPostgresSection ? '' : ' hidden'}`}>
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">PostgreSQL logical dump</p>
              {postgresJob?.status === 'ready' && (
                <span className="rounded border border-emerald-500/20 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-400">
                  validated
                </span>
              )}
            </div>

            {postgresJob && isActive(postgresJob.status) ? (
              <div className="mt-3 rounded-lg border border-blue-500/20 bg-blue-500/5 p-3">
                <div className="flex items-center gap-2 text-xs text-blue-300">
                  <RefreshCw size={13} className="animate-spin" />
                  <span>{jobLabel(postgresJob)}</span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-blue-400 transition-all duration-500"
                    style={{ width: `${progressFor(postgresJob)}%` }}
                  />
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">
                  The export continues if you close this menu. SQLite remains available.
                </p>
              </div>
            ) : postgresJob?.status === 'ready' ? (
              <div className="mt-2 space-y-2">
                <div className="flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-300">
                  <CheckCircle2 size={14} />
                  <span>
                    Restore-validated
                    {postgresJob.sourceTables ? ` · ${formatNumber(postgresJob.sourceTables)} tables` : ''}
                    {postgresJob.sourceRows ? ` · ${formatNumber(postgresJob.sourceRows)} rows` : ''}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => downloadPostgres(postgresJob, 'sql')}
                    className="flex items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <FileText size={14} /> .sql
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => downloadPostgres(postgresJob, 'dump')}
                    className="flex items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <Archive size={14} /> .dump
                  </button>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => downloadPostgres(postgresJob, 'manifest')}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-800 px-3 py-1.5 text-[11px] text-zinc-400 hover:bg-zinc-900"
                >
                  <FileText size={12} /> Manifest and warnings
                </button>
                {postgresJob.warnings.length > 0 && (
                  <p className="text-[11px] leading-relaxed text-amber-400/90">
                    {postgresJob.warnings.length} warning(s). Review the manifest before using this dump in production.
                  </p>
                )}
                {(postgresJob.sqlBytes > 0 || postgresJob.dumpBytes > 0) && (
                  <p className="text-[11px] text-zinc-500">
                    {postgresJob.sqlBytes > 0 ? `${formatBytes(postgresJob.sqlBytes)} .sql` : ''}
                    {postgresJob.sqlBytes > 0 && postgresJob.dumpBytes > 0 ? ' · ' : ''}
                    {postgresJob.dumpBytes > 0 ? `${formatBytes(postgresJob.dumpBytes)} .dump` : ''}
                  </p>
                )}
              </div>
            ) : postgresJob && (postgresJob.status === 'failed' || postgresJob.status === 'expired') ? (
              <div className="mt-2 space-y-2">
                <div className="flex items-start gap-2 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-300">
                  <XCircle size={14} className="mt-0.5 shrink-0" />
                  <span className="break-words">{postgresJob.errorMessage || jobLabel(postgresJob)}</span>
                </div>
                {postgresEnabled && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => startPostgresExport('sql')}
                    disabled={Boolean(starting)}
                    className="flex w-full items-center justify-center gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs font-medium text-blue-300 hover:bg-blue-500/20 disabled:opacity-50"
                  >
                    <RefreshCw size={14} /> Try again
                  </button>
                )}
              </div>
            ) : postgresEnabled ? (
              <div className="mt-2 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => startPostgresExport('sql')}
                    disabled={Boolean(starting)}
                    className="flex items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <FileText size={14} /> .sql
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => startPostgresExport('dump')}
                    disabled={Boolean(starting)}
                    className="flex items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <Archive size={14} /> .dump
                  </button>
                </div>
                {sqliteActive && (
                  <p className="text-[11px] leading-relaxed text-zinc-500">
                    The SQLite download continues independently; PostgreSQL has its own queue.
                  </p>
                )}
              </div>
            ) : (
              <div className="mt-2 rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-xs leading-relaxed text-zinc-500">
                {capabilitiesError || postgresReason || 'Checking PostgreSQL export availability...'}
              </div>
            )}

            {postgresEnabled && !postgresActive && postgresJob?.status !== 'ready' && (
              <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">
                Generated with pgloader, then restored into a clean PostgreSQL instance before download.
              </p>
            )}
          </div>

          <div className="border-t border-zinc-800 px-4 py-2.5">
            <p className="text-[10px] leading-relaxed text-zinc-600">
              Downloads are private to this panel and generated from a consistent snapshot without changing the live database.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
