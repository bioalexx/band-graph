import { useEffect, useState } from 'react';

const API = 'https://musicbrainz.org/ws/2';

type GraphArtist = {
  id: string;
  name: string;
  type?: string;
};

type GraphRelation = {
  type?: string;
  artist?: GraphArtist;
};

type GraphArtistResponse = GraphArtist & {
  relations?: GraphRelation[];
};

type Satellite = {
  artist: GraphArtist;
  count: number;
};

type GraphData = {
  satellites: Satellite[];
  loading: boolean;
  error: string;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let graphQueue: Promise<unknown> = Promise.resolve();
let graphLastRequestAt = 0;
const artistCache = new Map<string, GraphArtistResponse>();

function queuedFetch(url: string): Promise<Response> {
  const request = graphQueue.then(async () => {
    const delay = Math.max(0, 1100 - (Date.now() - graphLastRequestAt));
    if (delay > 0) await wait(delay);
    graphLastRequestAt = Date.now();

    let response = await fetch(url, {
      headers: { Accept: 'application/json' },
    });

    if (response.status === 503 || response.status === 429) {
      await wait(2500);
      graphLastRequestAt = Date.now();
      response = await fetch(url, {
        headers: { Accept: 'application/json' },
      });
    }
    return response;
  });

  graphQueue = request.then(
    () => undefined,
    () => undefined
  );
  return request;
}

async function loadArtist(id: string): Promise<GraphArtistResponse> {
  const cached = artistCache.get(id);
  if (cached) return cached;

  const response = await queuedFetch(
    `${API}/artist/${id}?inc=artist-rels&fmt=json`
  );
  if (!response.ok) throw new Error(`MusicBrainz error: ${response.status}`);

  const data = (await response.json()) as GraphArtistResponse;
  artistCache.set(id, data);
  return data;
}

function uniqueRelatedArtists(
  data: GraphArtistResponse,
  expectedType: 'Person' | 'Group'
): GraphArtist[] {
  return (data.relations || [])
    .filter(
      (relation) =>
        relation.type === 'member of band' &&
        relation.artist?.type === expectedType
    )
    .map((relation) => relation.artist!)
    .filter(
      (artist, index, list) =>
        list.findIndex((item) => item.id === artist.id) === index
    );
}

function wrapName(name: string, maxCharacters: number): string[] {
  const words = name.split(/\s+/);
  const lines: string[] = [];
  let line = '';

  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= maxCharacters || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }

  if (line) lines.push(line);

  // Keep the complete name; long individual words are not truncated.
  return lines;
}

function SatelliteDots({
  count,
  radius,
}: {
  count: number;
  radius: number;
}) {
  const safeCount = Math.max(0, count);

  return (
    <g className="graph-satellite-dots">
      {Array.from({ length: safeCount }, (_, index) => {
        const angle = (index / Math.max(safeCount, 1)) * Math.PI * 2 - Math.PI / 2;
        const dotRadius = radius + 8;
        return (
          <circle
            key={index}
            cx={Math.cos(angle) * dotRadius}
            cy={Math.sin(angle) * dotRadius}
            r="3.1"
            className="graph-count-dot"
          />
        );
      })}
    </g>
  );
}

export default function GraphView({
    root,
    onSelect,
  }: {
    root: GraphArtist;
    onSelect: (artist: GraphArtist) => void;
  }) {
  const [data, setData] = useState<GraphData>({
    satellites: [],
    loading: true,
    error: '',
  });

  useEffect(() => {
    let cancelled = false;

    async function buildGraph() {
      setData({ satellites: [], loading: true, error: '' });

      try {
        const rootDetails = await loadArtist(root.id);
        if (cancelled) return;

        if (root.type === 'Group') {
          const members = uniqueRelatedArtists(rootDetails, 'Person');
          const satellites: Satellite[] = [];

          for (const member of members) {
            if (cancelled) return;
            try {
              const memberDetails = await loadArtist(member.id);
              if (cancelled) return;
              const Groups = uniqueRelatedArtists(memberDetails, 'Group');
              satellites.push({ artist: member, count: Groups.length });
              setData({ satellites: [...satellites], loading: true, error: '' });
            } catch {
              satellites.push({ artist: member, count: 0 });
              setData({ satellites: [...satellites], loading: true, error: '' });
            }
          }

          if (!cancelled) {
            setData({ satellites, loading: false, error: '' });
          }
        } else {
          const Groups = uniqueRelatedArtists(rootDetails, 'Group');
          const satellites: Satellite[] = [];

          for (const Group of Groups) {
            if (cancelled) return;
            try {
              const GroupDetails = await loadArtist(Group.id);
              if (cancelled) return;
              const members = uniqueRelatedArtists(GroupDetails, 'Person');
              satellites.push({ artist: Group, count: members.length });
              setData({ satellites: [...satellites], loading: true, error: '' });
            } catch {
              satellites.push({ artist: Group, count: 0 });
              setData({ satellites: [...satellites], loading: true, error: '' });
            }
          }

          if (!cancelled) {
            setData({ satellites, loading: false, error: '' });
          }
        }
      } catch (error) {
        if (!cancelled) {
          setData({
            satellites: [],
            loading: false,
            error:
              error instanceof Error
                ? error.message
                : 'Unable to load graph relationships.',
          });
        }
      }
    }

    buildGraph();
    return () => {
      cancelled = true;
    };
  }, [root.id, root.type]);

  const width = 900;
  const height = 680;
  const centerX = width / 2;
  const centerY = height / 2;
  const orbitRadius = data.satellites.length > 7 ? 255 : 225;
  const satelliteRadius = 57;
  const centerRadius = 68;
  const rootLines = wrapName(root.name, 16);
  const rootFontSize = root.name.length > 22 ? 11 : 13;

  return (
    <section className="graph-view" aria-label="Artist relationship graph">
      <div className="graph-toolbar">
        <div>
          <strong>Relationship graph</strong>
          <span>
            {root.type === 'Group'
              ? 'Members and their other Groups'
              : 'Groups and their members'}
          </span>
        </div>
        <span className="graph-root-type">{root.type === 'Group' ? 'Band' : root.type || 'Artist'}</span>
      </div>

      {data.loading && (
        <p className="graph-status">
          Building the graph and loading relationship counts…
        </p>
      )}
      {data.error && <p className="graph-status graph-error">{data.error}</p>}
      {!data.loading && !data.error && data.satellites.length === 0 && (
        <p className="graph-status">No related artists or Groups found.</p>
      )}

      <div className="graph-canvas">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`Graph centered on ${root.name}`}
        >
          {data.satellites.map((satellite, index) => {
            const angle =
              -Math.PI / 2 + (index / Math.max(data.satellites.length, 1)) * Math.PI * 2;
            const x = centerX + Math.cos(angle) * orbitRadius;
            const y = centerY + Math.sin(angle) * orbitRadius;
            const lines = wrapName(satellite.artist.name, 14);
            const fontSize =
              satellite.artist.name.length > 27
                ? 8
                : satellite.artist.name.length > 19
                  ? 9
                  : 10.5;
            const lineHeight = fontSize + 2;
            const firstLineY = -((lines.length - 1) * lineHeight) / 2 + 3;

            return (
              <g key={satellite.artist.id}>
                <line
                  x1={centerX}
                  y1={centerY}
                  x2={x}
                  y2={y}
                  className="graph-edge"
                />
                <g
                  className="graph-satellite"
                  transform={`translate(${x} ${y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Center graph on ${satellite.artist.name}`}
                  onClick={() => onSelect(satellite.artist)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelect(satellite.artist);
                    }
                  }}
                >
                  <circle cx={0} cy={0} r={satelliteRadius} className="graph-satellite-circle" />
                  <SatelliteDots count={satellite.count} radius={satelliteRadius} />
                  <text
                    x={0}
                    y={firstLineY}
                    className="graph-satellite-label"
                    fontSize={fontSize}
                  >
                    {lines.map((line, lineIndex) => (
                      <tspan
                        key={lineIndex}
                        x={0}
                        dy={lineIndex === 0 ? 0 : lineHeight}
                      >
                        {line}
                      </tspan>
                    ))}
                  </text>
                  <title>
                    {satellite.artist.name} · {satellite.count} related
                    {root.type === 'Group' ? ' Groups' : ' members'}
                  </title>
                </g>
              </g>
            );
          })}

          <g className="graph-center">
            <circle
              cx={centerX}
              cy={centerY}
              r={centerRadius}
              className="graph-center-circle"
            />
            <text
              x={centerX}
              y={centerY - ((rootLines.length - 1) * 15) / 2 + 4}
              className="graph-center-label"
              fontSize={rootFontSize}
            >
              {rootLines.map((line, index) => (
                <tspan key={index} x={centerX} dy={index === 0 ? 0 : 15}>
                  {line}
                </tspan>
              ))}
            </text>
          </g>
        </svg>
      </div>

      <p className="graph-hint">
        Select any satellite to move it to the center of the graph. The dots
        around each satellite show the number of related artists or Groups.
      </p>
    </section>
  );
}
