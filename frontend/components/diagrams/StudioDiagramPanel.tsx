"use client";

import { useRouter } from 'next/navigation';
import type { DiagramSchema } from '../../lib/diagram-types';
import { DiagramWorkspaceView } from './DiagramWorkspaceView';
import type { DiagramSession } from './useDiagramSession';

type StudioDiagramPanelProps = {
  databaseId: string;
  databaseName: string;
  databaseType?: string;
  schema: DiagramSchema | null;
  schemaLoading: boolean;
  schemaError: string;
  session: DiagramSession;
  onRefreshSchema: () => void;
};

export function StudioDiagramPanel({
  databaseId,
  databaseName,
  databaseType,
  schema,
  schemaLoading,
  schemaError,
  session,
  onRefreshSchema,
}: StudioDiagramPanelProps) {
  const router = useRouter();

  return (
    <DiagramWorkspaceView
      databaseId={databaseId}
      databaseName={databaseName}
      databaseType={databaseType}
      schema={schema}
      schemaLoading={schemaLoading}
      schemaError={schemaError}
      session={session}
      variant="embedded"
      onRefreshSchema={onRefreshSchema}
      onOpenFullScreen={() => {
        if (!session.saveNow()) {
          session.showNotice('Could not save the diagram before opening full screen.', 'error');
          return;
        }
        const diagramId = session.activeDiagram?.id;
        router.push(`/databases/${databaseId}/diagrams${diagramId ? `?diagram=${encodeURIComponent(diagramId)}` : ''}`);
      }}
    />
  );
}
