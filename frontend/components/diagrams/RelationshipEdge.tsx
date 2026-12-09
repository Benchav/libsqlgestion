"use client";

import { memo, useState } from 'react';
import {
  EdgeLabelRenderer,
  getSmoothStepPath,
  type EdgeProps,
} from '@xyflow/react';
import type { RelationshipFlowEdge } from '../../lib/diagram-types';

function MarkerBar({ x, color, opacity }: { x: number; color: string; opacity: number }) {
  return (
    <line
      x1={x}
      y1={-7}
      x2={x}
      y2={7}
      stroke={color}
      strokeWidth={1.6}
      opacity={opacity}
    />
  );
}

function CrowFoot({ color, opacity }: { color: string; opacity: number }) {
  return (
    <path
      d="M 0 0 L 10 -6 M 0 0 L 10 0 M 0 0 L 10 6"
      fill="none"
      stroke={color}
      strokeWidth={1.5}
      strokeLinecap="round"
      opacity={opacity}
    />
  );
}

function SsmsKey({ color, opacity }: { color: string; opacity: number }) {
  return (
    <g fill="none" stroke={color} strokeWidth={1.4} opacity={opacity}>
      <circle cx={-7} cy={0} r={3.1} />
      <path d="M -4 0 L 7 0 M 4 0 L 4 3 M 7 0 L 7 3" strokeLinecap="round" />
    </g>
  );
}

function SsmsEight({ color, opacity }: { color: string; opacity: number }) {
  return (
    <g fill="none" stroke={color} strokeWidth={1.3} opacity={opacity}>
      <circle cx={4} cy={0} r={3} />
      <circle cx={10} cy={0} r={3} />
    </g>
  );
}

function OptionalCircle({ x, color, opacity }: { x: number; color: string; opacity: number }) {
  return (
    <circle
      cx={x}
      cy={0}
      r={3.3}
      fill="#0a0a0a"
      stroke={color}
      strokeWidth={1.4}
      opacity={opacity}
    />
  );
}

function RelationshipEdgeComponent({
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
}: EdgeProps<RelationshipFlowEdge>) {
  const [hovered, setHovered] = useState(false);
  const relationship = data?.relationship;
  if (!relationship) return null;

  let edgePath = '';
  let labelX = 0;
  let labelY = 0;

  if (source === target) {
    // Reflexive FK: both handles sit on the right edge. A compact loop to the
    // right of the card keeps it readable and avoids crossing the columns.
    const loopX = Math.max(sourceX, targetX) + 92;
    edgePath = `M ${sourceX} ${sourceY} C ${loopX} ${sourceY} ${loopX} ${targetY} ${targetX} ${targetY}`;
    labelX = loopX - 18;
    labelY = (sourceY + targetY) / 2;
  } else {
    const [path, lx, ly] = getSmoothStepPath({
      sourceX,
      sourceY,
      targetX,
      targetY,
      sourcePosition,
      targetPosition,
      borderRadius: 18,
      offset: 28,
    });
    edgePath = path;
    labelX = lx;
    labelY = ly;
  }

  const active = Boolean(selected || data?.selected || hovered || data?.highlighted);
  const color = active ? '#34d399' : '#71717a';
  const opacity = data?.dimmed ? 0.18 : 1;
  const strokeWidth = active ? 2 : 1.45;
  const angle = source === target
    ? 0
    : Math.atan2(targetY - sourceY, targetX - sourceX) * (180 / Math.PI);
  const oneToOne = relationship.oneToOne;
  const notation = data?.notation ?? 'crowfoot';

  return (
    <>
      <path
        className="diagram-edge-visible"
        d={edgePath}
        fill="none"
        stroke={active ? '#34d399' : '#52525b'}
        strokeWidth={strokeWidth}
        opacity={opacity}
        style={{ transition: 'stroke 120ms ease, opacity 120ms ease' }}
      />
      <path
        d={edgePath}
        fill="none"
        stroke="transparent"
        strokeWidth={18}
        opacity={opacity}
        style={{ cursor: 'pointer' }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      />

      <g className="diagram-edge-marker" transform={`translate(${targetX} ${targetY}) rotate(${angle})`} style={{ pointerEvents: 'none' }}>
        {relationship.optional && <OptionalCircle x={-17} color={color} opacity={opacity} />}
        {notation === 'ssms'
          ? <SsmsKey color={color} opacity={opacity} />
          : <MarkerBar x={-6} color={color} opacity={opacity} />}
      </g>

      <g className="diagram-edge-marker" transform={`translate(${sourceX} ${sourceY}) rotate(${angle})`} style={{ pointerEvents: 'none' }}>
        {oneToOne ? (
          notation === 'ssms'
            ? <SsmsKey color={color} opacity={opacity} />
            : <MarkerBar x={6} color={color} opacity={opacity} />
        ) : notation === 'ssms'
          ? <SsmsEight color={color} opacity={opacity} />
          : <CrowFoot color={color} opacity={opacity} />}
      </g>

      {(hovered || selected || data?.selected) && (
        <EdgeLabelRenderer>
          <div
            className="diagram-edge-label nodrag nopan"
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              opacity,
              pointerEvents: 'none',
            }}
            title={`${relationship.name}${relationship.onDelete !== 'NO ACTION' ? ` · ON DELETE ${relationship.onDelete}` : ''}`}
          >
            <strong>{relationship.childTable}</strong>
            {`.${relationship.childColumns.join(', ')} → `}
            <strong>{relationship.parentTable}</strong>
            {`.${relationship.parentColumns.join(', ')}`}
            {relationship.onDelete !== 'NO ACTION' && (
              <span className="on-delete">{` · del: ${relationship.onDelete}`}</span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const RelationshipEdge = memo(RelationshipEdgeComponent);
RelationshipEdge.displayName = 'RelationshipEdge';
