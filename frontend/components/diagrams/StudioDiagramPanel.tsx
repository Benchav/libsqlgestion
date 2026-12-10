"use client";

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
  fullscreen: boolean;
  onEnterFullscreen: () => void;
  onExitFullscreen: () => void;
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
  fullscreen,
  onEnterFullscreen,
  onExitFullscreen,
  onRefreshSchema,
}: StudioDiagramPanelProps) {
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
      fullscreen={fullscreen}
      onEnterFullscreen={onEnterFullscreen}
      onExitFullscreen={onExitFullscreen}
      onRefreshSchema={onRefreshSchema}
    />
  );
}
