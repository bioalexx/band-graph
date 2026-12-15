
import { useEffect, useRef, useState } from 'react';
import ForceGraph2D from 'react-force-graph-2d';
import { fetchArtist, type Artist } from './musicBrainz';

type GraphNode = Artist & {
  x?: number;
  y?: number;
  vx?: number;
  vy?: number;
};

type GraphLink = {
  source: string | GraphNode;
  target: string | GraphNode;
};

type GraphData = {
  nodes: GraphNode[];
  links: GraphLink[];
};

type GraphState = {
  graph: GraphData;
  loading: boolean;
  error: string;
};

function getRelatedArtists(
  artist: Artist & { relations?: Array<{ type?: string; artist?: Artist }> },
  expectedType: 'Person' | 'Group'
): Artist[] {
  return (artist.relations || [])
    .filter(
      (relation) =>
        relation.type === 'member of band' &&
        relation.artist?.type === expectedType
    )
    .map((relation) => relation.artist!)
    .filter(
      (related, index, list) =>
        list.findIndex((item) => item.id === related.id) === index
    );
}

function addNode(nodes: Map<string, GraphNode>, artist: Artist) {
  if (!nodes.has(artist.id)) {
    nodes.set(artist.id, { ...artist });
  }
}

function addLink(
  links: Map<string, GraphLink>,
  source: string,
  target: string
) {
  const key = [source, target].sort().join('|');

  if (source !== target && !links.has(key)) {
    links.set(key, { source, target });
  }
}

function getEndpointId(endpoint: string | GraphNode): string {
  return typeof endpoint === 'string' ? endpoint : endpoint.id;
}

function isRootLink(link: GraphLink, rootId: string): boolean {
  return (
    getEndpointId(link.source) === rootId ||
    getEndpointId(link.target) === rootId
  );
}

async function buildGraph(root: Artist): Promise<GraphData> {
  const nodes = new Map<string, GraphNode>();
  const links = new Map<string, GraphLink>();

  addNode(nodes, root);

  const rootDetails = await fetchArtist(root.id);

  if (root.type === 'Group') {
    const members = getRelatedArtists(rootDetails, 'Person');

    for (const member of members) {
      addNode(nodes, member);
      addLink(links, root.id, member.id);

      try {
        const memberDetails = await fetchArtist(member.id);
        const otherGroups = getRelatedArtists(memberDetails, 'Group');

        for (const group of otherGroups) {
          addNode(nodes, group);
          addLink(links, member.id, group.id);
        }
      } catch {
        // Keep the known member and relationship.
      }
    }
  } else {
    const groups = getRelatedArtists(rootDetails, 'Group');

    for (const group of groups) {
      addNode(nodes, group);
      addLink(links, root.id, group.id);

      try {
        const groupDetails = await fetchArtist(group.id);
        const members = getRelatedArtists(groupDetails, 'Person');

        for (const member of members) {
          addNode(nodes, member);
          addLink(links, group.id, member.id);
        }
      } catch {
        // Keep the known group and relationship.
      }
    }
  }

  return {
    nodes: Array.from(nodes.values()),
    links: Array.from(links.values()),
  };
}

function drawNode(
  node: GraphNode,
  context: CanvasRenderingContext2D,
  globalScale: number,
  rootId: string,
  images: Map<string, HTMLImageElement>
) {
  const isGroup = node.type === 'Group';
  const isRoot = node.id === rootId;
  const radius = isRoot ? 12 : isGroup ? 10 : 8;

  const x = node.x || 0;
  const y = node.y || 0;
  const img = images.get(node.id);

  // Draw the artist or band image, when available.
  context.save();
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
  context.clip();

  if (img?.complete && img.naturalWidth > 0) {
    context.drawImage(
      img,
      x - radius,
      y - radius,
      radius * 2,
      radius * 2
    );
  } else {
    context.fillStyle = isRoot
      ? '#526f45'
      : isGroup
        ? '#8b75d7'
        : '#4e9bb8';

    context.fill();
  }

  context.restore();

  // Keep the selected node clearly highlighted.
  context.beginPath();
  context.arc(x, y, radius, 0, 2 * Math.PI);
  context.lineWidth = (isRoot ? 3.5 : 1.3) / globalScale;
  context.strokeStyle = isRoot
    ? '#b9ea99'
    : 'rgba(255,255,255,0.75)';
  context.stroke();

  // Keep the root label visible; reveal others when zooming in.
  if (!isRoot && globalScale < 1.15) return;

  const fontSize = Math.max(13 / globalScale, 3);
  const maxLength = 28;
  const label =
    node.name.length > maxLength
      ? `${node.name.slice(0, maxLength - 1)}…`
      : node.name;

  context.font = `600 ${fontSize}px sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'top';

  const labelY = y + radius + 4 / globalScale;
  const textWidth = context.measureText(label).width;

  // Dark outline for readability on any background.
  context.lineJoin = 'round';
  context.lineWidth = 3.5 / globalScale;
  context.strokeStyle = 'rgba(12, 15, 30, 0.95)';
  context.strokeText(label, x, labelY);

  context.fillStyle = isRoot ? '#b9ea99' : '#f1efff';
  context.fillText(label, x, labelY);
}

export default function GraphView({
  root,
  onSelect,
  imageUrls,
}: {
  root: Artist;
  onSelect: (artist: Artist) => void;
  imageUrls: Record<string, string>;
}) {
  const graphRef = useRef<any>(null);
  const imageCache = useRef<Map<string, HTMLImageElement>>(new Map());

useEffect(() => {
  const cache = new Map<string, HTMLImageElement>();

  Object.entries(imageUrls).forEach(([id, url]) => {
    if (!url) return;

    const img = new Image();

    img.onload = () => {
      graphRef.current?.refresh();
    };

    img.src = url;
    cache.set(id, img);
  });

  imageCache.current = cache;
}, [imageUrls]);

  const [data, setData] = useState<GraphState>({
    graph: { nodes: [], links: [] },
    loading: true,
    error: '',
  });

  const [resetKey, setResetKey] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function loadGraph() {
      setData({
        graph: { nodes: [], links: [] },
        loading: true,
        error: '',
      });

      try {
        const graph = await buildGraph(root);

        if (!cancelled) {
          setData({ graph, loading: false, error: '' });
        }
      } catch (error) {
        if (!cancelled) {
          setData({
            graph: { nodes: [], links: [] },
            loading: false,
            error:
              error instanceof Error
                ? error.message
                : 'Unable to load graph relationships.',
          });
        }
      }
    }

    loadGraph();

    return () => {
      cancelled = true;
    };
  }, [root.id, root.type]);

  // Configure spacing and repulsion between nodes.
  useEffect(() => {
    const charge = graphRef.current?.d3Force('charge');
    charge?.strength(-180);

    const link = graphRef.current?.d3Force('link');
    link?.distance(85);

    graphRef.current?.d3ReheatSimulation();
  }, [data.graph, resetKey]);

  function resetLayout() {
    // Remove positions calculated by the previous simulation.
    // The graph component will then create a fresh layout.
    setData((previous) => ({
      ...previous,
      graph: {
        nodes: previous.graph.nodes.map(
          ({ x, y, vx, vy, ...node }) => ({ ...node })
        ),
        links: previous.graph.links.map((link) => ({
          source:
            typeof link.source === 'string'
              ? link.source
              : link.source.id,
          target:
            typeof link.target === 'string'
              ? link.target
              : link.target.id,
        })),
      },
    }));

    setResetKey((key) => key + 1);
  }

  const groupCount = data.graph.nodes.filter(
    (node) => node.type === 'Group'
  ).length;

  const personCount = data.graph.nodes.filter(
    (node) => node.type === 'Person'
  ).length;

  return (
    <section className="graph-view" aria-label="Artist relationship graph">
      <div className="graph-toolbar">
        <div>
          <strong>Relationship graph</strong>
          <span>
            {root.type === 'Group'
              ? 'Members and their other bands'
              : 'Bands and their members'}
          </span>
        </div>

        <div className="graph-toolbar-actions">
          <span className="graph-root-type">
            {root.type === 'Group' ? 'Band' : root.type || 'Artist'}
          </span>

          <button
            type="button"
            className="graph-reset-button"
            onClick={resetLayout}
            disabled={data.loading || data.graph.nodes.length <= 1}
          >
            Reset layout
          </button>
        </div>
      </div>

      {data.loading && (
        <p className="graph-status">
          Building the graph and loading relationships…
        </p>
      )}

      {data.error && (
        <p className="graph-status graph-error">{data.error}</p>
      )}

      {!data.loading &&
        !data.error &&
        data.graph.nodes.length <= 1 && (
          <p className="graph-status">
            No related Artists or Bands found.
          </p>
        )}

      <div className="graph-canvas">
        {!data.loading && data.graph.nodes.length > 1 && (
          <ForceGraph2D
            key={resetKey}
            ref={graphRef}
            graphData={data.graph}
            backgroundColor="rgba(0,0,0,0)"
            nodeId="id"
            nodeRelSize={6}
            linkColor={(link) =>
              isRootLink(link as GraphLink, root.id)
                ? '#b9ea99'
                : 'rgba(158, 143, 205, 0.48)'
            }
            linkWidth={(link) =>
              isRootLink(link as GraphLink, root.id) ? 2.8 : 1.2
            }
            linkDirectionalParticles={0}
            nodeLabel={(node: any) => node.name}
            nodeCanvasObject={(node, context, globalScale) =>
              drawNode(
                node as GraphNode,
                context,
                globalScale,
                root.id,
                imageCache.current
              )
            }
            nodePointerAreaPaint={(node, color, context) => {
              const graphNode = node as GraphNode;
              context.fillStyle = color;
              context.beginPath();
              context.arc(
                graphNode.x || 0,
                graphNode.y || 0,
                12,
                0,
                2 * Math.PI
              );
              context.fill();
            }}
            onNodeClick={(node) => {
              const selectedNode = node as GraphNode;

              if (selectedNode.id !== root.id) {
                onSelect(selectedNode);
              }
            }}
            enableNodeDrag
            enableZoomInteraction
            enablePanInteraction
            d3AlphaDecay={0.025}
            d3VelocityDecay={0.3}
            warmupTicks={40}
            cooldownTicks={180}
          />
        )}
      </div>

      <div className="graph-legend">
        <span>
          <i className="graph-legend-dot graph-legend-group" />
          Bands ({groupCount})
        </span>
        <span>
          <i className="graph-legend-dot graph-legend-person" />
          Artists ({personCount})
        </span>
      </div>

      <p className="graph-hint">
        Drag nodes to rearrange the graph. Zoom and pan to explore.
        Hover over a node to see its name. Select any node to explore
        its connections.
      </p>
    </section>
  );
}
