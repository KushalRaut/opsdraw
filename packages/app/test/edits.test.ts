import { describe, expect, it } from 'vitest';
import { parseArchitecture, serializeArchitecture, type Diagram } from '@opsdraw/core';
import {
  applyColor,
  groupChoices,
  moveToGroup,
  reverseEdge,
  setArrow,
  sourceLine,
} from '../src/edits';

const read = (src: string): Diagram => {
  const { diagram, errors } = parseArchitecture(src);
  expect(errors).toEqual([]);
  return diagram;
};

const D = read(`architecture-beta
  group vpc(cloud)[VPC]
  group app(server)[App] in vpc
  service web(server)[Web] in app
  service db(database)[DB] in vpc
  junction j
  web:R --> L:db
  db{group}:B <-[sync]- T:j
  %% @pos web 10 20
  %% @pos db 30 40
`);

describe('applyColor', () => {
  it('colors nodes but not junctions, and takes the color off again', () => {
    const colored = applyColor(D, ['web', 'j'], 'teal');
    expect(colored.nodes.find((n) => n.id === 'web')?.style).toEqual({
      fill: 'teal',
      stroke: 'teal',
    });
    expect(colored.nodes.find((n) => n.id === 'j')?.style).toBeUndefined();
    const plain = applyColor(colored, ['web'], null);
    expect(plain.nodes.find((n) => n.id === 'web')).not.toHaveProperty('style');
  });
});

describe('groups', () => {
  it('offers no group the nodes are, or contain', () => {
    expect(groupChoices(D, ['web']).map((g) => g.id)).toEqual(['vpc', 'app']);
    expect(groupChoices(D, ['vpc'])).toEqual([]);
    expect(groupChoices(D, ['app', 'db']).map((g) => g.id)).toEqual(['vpc']);
  });

  it('moves nodes in and out of groups, dropping their old positions', () => {
    const moved = moveToGroup(D, ['web', 'db'], 'app');
    expect(moved.nodes.find((n) => n.id === 'db')?.parent).toBe('app');
    expect(moved.layout.web).toBeUndefined();
    const out = moveToGroup(moved, ['db'], null);
    expect(out.nodes.find((n) => n.id === 'db')).not.toHaveProperty('parent');
  });
});

describe('connections', () => {
  it('reverses the ends, sides and group attachments', () => {
    const r = reverseEdge(D, 1);
    expect(r.edges[1]).toEqual({
      from: 'j',
      to: 'db',
      fromSide: 'T',
      toSide: 'B',
      toGroup: true,
      arrowStart: true,
      label: 'sync',
    });
    expect(r.edges[0]).toBe(D.edges[0]);
    expect(serializeArchitecture(r)).toContain('j:T <-[sync]- B:db{group}');
  });

  it('reverses a stored route too', () => {
    const routed: Diagram = {
      ...D,
      edges: D.edges.map((e, i) =>
        i === 0
          ? {
              ...e,
              route: [
                { x: 1, y: 2 },
                { x: 3, y: 4 },
              ],
            }
          : e,
      ),
    };
    expect(reverseEdge(routed, 0).edges[0]?.route).toEqual([
      { x: 3, y: 4 },
      { x: 1, y: 2 },
    ]);
  });

  it('sets the arrows', () => {
    const both = setArrow(D, 0, 'both').edges[0]!;
    expect([both.arrowStart, both.arrowEnd]).toEqual([true, true]);
    const none = setArrow(D, 0, 'none').edges[0]!;
    expect([none.arrowStart, none.arrowEnd]).toEqual([undefined, undefined]);
  });
});

describe('sourceLine', () => {
  const text = serializeArchitecture(D);
  const lineOf = (n: number | null) => (n === null ? null : text.split('\n')[n - 1]!.trim());

  it('finds the line that declares a node', () => {
    expect(lineOf(sourceLine(text, { type: 'node', id: 'db' }))).toMatch(/^service db\b/);
    expect(lineOf(sourceLine(text, { type: 'node', id: 'j' }))).toBe('junction j');
    expect(sourceLine(text, { type: 'node', id: 'nope' })).toBeNull();
  });

  it('finds a connection by its place in the text', () => {
    expect(lineOf(sourceLine(text, { type: 'edge', index: 0 }))).toBe('web:R --> L:db');
    expect(lineOf(sourceLine(text, { type: 'edge', index: 1 }))).toContain('[sync]');
    expect(sourceLine(text, { type: 'edge', index: 2 })).toBeNull();
  });
});
