/**
 * OSM administrative-boundary parsing and adjacency, no GIS dependency.
 *
 * Input is `osmium cat -f opl` of an extract filtered to `r/boundary=administrative`.
 * OSM maps neighbouring admin units onto shared boundary WAYS, so two same-level
 * relations are neighbours exactly when they have a member way in common. This is
 * topological and needs no snapping tolerance. OPL percent-encodes reserved
 * characters as `%<hex>%`; values are decoded here.
 */

export interface OsmUnit {
  id: string;
  adminLevel: number;
  tags: Record<string, string>;
  wayIds: string[];
}

const OPL_ESCAPE_RE = /%([0-9a-fA-F]+)%/g;
const WAY_MEMBER_RE = /^w(\d+)@/;

function decodeOpl(value: string): string {
  return value.replace(OPL_ESCAPE_RE, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)));
}

function parseTags(field: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const pair of field.slice(1).split(',')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    tags[decodeOpl(pair.slice(0, eq))] = decodeOpl(pair.slice(eq + 1));
  }
  return tags;
}

function parseWayIds(field: string): string[] {
  const ids: string[] = [];
  for (const member of field.slice(1).split(',')) {
    const match = WAY_MEMBER_RE.exec(member);
    if (match) ids.push(match[1]);
  }
  return ids;
}

export function parseBoundaryUnits(opl: string): OsmUnit[] {
  const units: OsmUnit[] = [];
  for (const line of opl.split('\n')) {
    if (line[0] !== 'r') continue;
    const fields = line.split(' ');
    const tagField = fields.find((f) => f[0] === 'T');
    const memberField = fields.find((f) => f[0] === 'M');
    if (!tagField || !memberField) continue;
    const tags = parseTags(tagField);
    const adminLevel = Number(tags.admin_level);
    if (tags.boundary !== 'administrative' || !Number.isInteger(adminLevel)) continue;
    const wayIds = parseWayIds(memberField);
    if (!wayIds.length) continue;
    units.push({ id: fields[0].slice(1), adminLevel, tags, wayIds });
  }
  return units;
}

export function buildAdjacency(units: OsmUnit[]): Map<string, Set<string>> {
  const unitsByWay = new Map<string, string[]>();
  for (const unit of units) {
    for (const wayId of new Set(unit.wayIds)) {
      const sharing = unitsByWay.get(wayId) ?? [];
      sharing.push(unit.id);
      unitsByWay.set(wayId, sharing);
    }
  }

  const adjacency = new Map<string, Set<string>>(units.map((u) => [u.id, new Set()]));
  for (const sharing of unitsByWay.values()) {
    for (const a of sharing) {
      for (const b of sharing) {
        if (a !== b) adjacency.get(a)?.add(b);
      }
    }
  }
  return adjacency;
}
