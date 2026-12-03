import { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  Position,
  getSmoothStepPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import { polylinePath, routePoints, type Point, type Side } from '@opsdraw/core';
import { LabelInput, useEditing } from './LabelEditor';

export interface RouteData extends Record<string, unknown> {
  /** Bend points from auto-layout, in absolute canvas coordinates (`%% @route`). */
  route: Point[];
}

export type RoutedFlowEdge = Edge<RouteData, 'routed'>;

const SIDE: Record<Position, Side> = {
  [Position.Top]: 'T',
  [Position.Bottom]: 'B',
  [Position.Left]: 'L',
  [Position.Right]: 'R',
};

type LineProps = Pick<
  EdgeProps,
  'id' | 'label' | 'markerEnd' | 'markerStart' | 'style' | 'interactionWidth'
> & { path: string; labelX: number; labelY: number };

/**
 * An edge's line and label. While the label is edited in place, a text field takes the label's
 * place (also on a connection that has no label yet).
 */
function Line({ id, path, label, labelX, labelY, ...rest }: LineProps) {
  const { t } = useTranslation();
  const editing = useEditing('edge', id);
  return (
    <>
      <BaseEdge
        path={path}
        label={editing ? undefined : label}
        labelX={labelX}
        labelY={labelY}
        {...rest}
      />
      {editing && (
        <EdgeLabelRenderer>
          <div
            className="edge-label-editor"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            <LabelInput
              initial={typeof label === 'string' ? label : ''}
              ariaLabel={t('inspector.label')}
            />
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

/**
 * Draws an edge along its stored orthogonal route: out of the source handle, through the bend
 * points, into the target handle. Edges without a route use StepEdge.
 */
export const RoutedEdge = memo(function RoutedEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  label,
  markerEnd,
  markerStart,
  style,
  interactionWidth,
}: EdgeProps<RoutedFlowEdge>) {
  const pts = routePoints(
    { x: sourceX, y: sourceY },
    SIDE[sourcePosition],
    data?.route ?? [],
    { x: targetX, y: targetY },
    SIDE[targetPosition],
  );
  const { d, labelAt } = polylinePath(pts);
  return (
    <Line
      id={id}
      path={d}
      label={label}
      labelX={labelAt.x}
      labelY={labelAt.y}
      markerEnd={markerEnd}
      markerStart={markerStart}
      style={style}
      interactionWidth={interactionWidth}
    />
  );
});

/** React Flow's smooth step edge, with the in-place label editor. */
export const StepEdge = memo(function StepEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  label,
  markerEnd,
  markerStart,
  style,
  interactionWidth,
}: EdgeProps) {
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });
  return (
    <Line
      id={id}
      path={path}
      label={label}
      labelX={labelX}
      labelY={labelY}
      markerEnd={markerEnd}
      markerStart={markerStart}
      style={style}
      interactionWidth={interactionWidth}
    />
  );
});

// Replaces the built-in smoothstep edge, which has no way to edit its label in place.
export const edgeTypes = { routed: RoutedEdge, smoothstep: StepEdge };
