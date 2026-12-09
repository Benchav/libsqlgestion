"use client";

import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { AppShell } from '../../../../components/AppShell';
import { Database, Network } from 'lucide-react';
import '@xyflow/react/dist/style.css';
import '../../../../components/diagrams/diagram.css';

const DiagramWorkspace = dynamic(
  () => import('../../../../components/diagrams/DiagramWorkspace').then((module) => module.DiagramWorkspace),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center bg-[#0a0a0a] p-6">
        <div className="flex flex-col items-center gap-3 text-zinc-500">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900">
            <Network size={22} className="text-zinc-400" />
          </div>
          <div className="text-sm font-medium text-zinc-300">Loading diagram workspace</div>
          <div className="text-xs text-zinc-600">Reading schema metadata only — no database writes.</div>
          <Database size={14} className="text-zinc-700" />
        </div>
      </div>
    ),
  },
);

export default function DiagramsPage() {
  const params = useParams();
  const databaseId = params?.id as string;

  return (
    <AppShell>
      {databaseId ? <DiagramWorkspace databaseId={databaseId} /> : null}
    </AppShell>
  );
}
