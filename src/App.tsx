import { useEffect, useState } from 'react';
import './App.css';
import GraphView from './GraphView';

const API = 'https://musicbrainz.org/ws/2';

type Artist = {
  id: string;
  name: string;
  type?: string;
  country?: string;
  disambiguation?: string;
  imageUrl?: string;
  'life-span'?: {
    begin?: string;
    end?: string;
    ended?: boolean;
  };
};

type Member = Artist & {
  beginDate?: string;
  endDate?: string;
  ended?: boolean;
};

type Relation = {
  type?: string;
  direction?: string;
  'target-type'?: string;
  artist?: Artist;
  begin?: string;
  end?: string;
  ended?: boolean;
  url?: {
    resource?: string;
  };
};

type ArtistResponse = Artist & {
  relations?: Relation[];
};

type Group = Artist & {
  beginDate?: string;
  members: Member[];
};

type Activity = {
  status: 'idle' | 'running' | 'done' | 'error';
  message: string;
  completed: number;
  total: number;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let requestQueue: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

function musicBrainzFetch(url: string): Promise<Response> {
  const request = requestQueue.then(async () => {
    const delay = Math.max(0, 1100 - (Date.now() - lastRequestAt));

    if (delay > 0) await wait(delay);

    lastRequestAt = Date.now();

    let response = await fetch(url, {
      headers: { Accept: 'application/json' },
    });

    if (response.status === 503 || response.status === 429) {
      await wait(2500);
      lastRequestAt = Date.now();

      response = await fetch(url, {
        headers: { Accept: 'application/json' },
      });
    }

    return response;
  });

  requestQueue = request.then(
    () => undefined,
    () => undefined
  );

  return request;
}

async function fetchArtist(id: string): Promise<ArtistResponse> {
  const response = await musicBrainzFetch(
    `${API}/artist/${id}?inc=artist-rels+url-rels&fmt=json`
  );

  if (!response.ok) {
    throw new Error(`MusicBrainz error: ${response.status}`);
  }

  return response.json();
}


async function fetchWikipediaImage(artist: ArtistResponse | Artist): Promise<string | undefined> {
  const wikipediaRelation =
    'relations' in artist
      ? artist.relations?.find(
          (relation) =>
            relation.type?.toLowerCase().includes('wikipedia') &&
            relation.url?.resource
        )
      : undefined;

  const fetchThumbnail = async (
    origin: string,
    title?: string
  ): Promise<string | undefined> => {
    if (!title) return undefined;

    try {
      const params = new URLSearchParams({
        action: 'query',
        format: 'json',
        origin: '*',
        prop: 'pageimages',
        piprop: 'thumbnail',
        pithumbsize: '500',
        redirects: '1',
        titles: title,
      });
      const response = await fetch(`${origin}/w/api.php?${params}`);
      if (!response.ok) return undefined;

      const data = await response.json();
      const pages = Object.values(data.query?.pages || {}) as Array<{
        thumbnail?: { source?: string };
      }>;
      return pages.find((page) => page.thumbnail?.source)?.thumbnail?.source;
    } catch {
      return undefined;
    }
  };

  // First try the exact Wikipedia page linked from MusicBrainz.
  if (wikipediaRelation?.url?.resource) {
    try {
      const wikipediaUrl = new URL(wikipediaRelation.url.resource);
      const title = wikipediaUrl.pathname.split('/wiki/')[1];
      if (title) {
        const image = await fetchThumbnail(
          wikipediaUrl.origin,
          decodeURIComponent(title).replace(/_/g, ' ')
        );
        if (image) return image;
      }
    } catch {
      // Continue with a name-based Wikipedia search.
    }
  }

  // Many MusicBrainz entries have no Wikipedia relationship. Search by name instead.
  const searchOrigin = 'https://en.wikipedia.org';
  const subjectType = artist.type === 'Group' ? 'band' : 'musician';
  const searchText = [artist.name, artist.disambiguation, subjectType]
    .filter(Boolean)
    .join(' ');

  try {
    const params = new URLSearchParams({
      action: 'query',
      format: 'json',
      origin: '*',
      generator: 'search',
      gsrsearch: searchText,
      gsrlimit: '5',
      prop: 'pageimages',
      piprop: 'thumbnail',
      pithumbsize: '500',
    });
    const response = await fetch(`${searchOrigin}/w/api.php?${params}`);
    if (!response.ok) return undefined;

    const data = await response.json();
    const pages = Object.values(data.query?.pages || {}) as Array<{
      title?: string;
      thumbnail?: { source?: string };
    }>;
    const matchingPage = pages.find(
      (page) =>
        page.thumbnail?.source &&
        page.title?.toLowerCase().includes(artist.name.toLowerCase())
    );
    return matchingPage?.thumbnail?.source ||
      pages.find((page) => page.thumbnail?.source)?.thumbnail?.source;
  } catch {
    return undefined;
  }
}

function getGroups(artist: ArtistResponse): Artist[] {
  return (artist.relations || [])
    .filter(
      (relation) =>
        relation.type === 'member of band' && relation.artist?.type === 'Group'
    )
    .map((relation) => relation.artist!)
    .filter(
      (group, index, array) =>
        array.findIndex((item) => item.id === group.id) === index
    );
}

function getMembers(artist: ArtistResponse): Member[] {
  return (artist.relations || [])
    .filter(
      (relation) =>
        relation.type === 'member of band' && relation.artist?.type === 'Person'
    )
    .map((relation) => ({
      ...relation.artist!,
      beginDate: relation.begin,
      endDate: relation.end,
      ended: relation.ended,
    }))
    .filter(
      (member, index, array) =>
        array.findIndex((item) => item.id === member.id) === index
    )
    .sort((a, b) => {
      const yearA = yearFromDate(a.beginDate);
      const yearB = yearFromDate(b.beginDate);
      if (yearA === null && yearB === null) return a.name.localeCompare(b.name);
      if (yearA === null) return 1;
      if (yearB === null) return -1;
      return yearA - yearB;
    });
}

function yearFromDate(date?: string): number | null {
  if (!date) return null;
  const match = date.match(/^\d{4}/);
  return match ? Number(match[0]) : null;
}

function formatYear(date?: string): string {
  return yearFromDate(date)?.toString() || 'Unknown';
}
function displayArtistType(type?: string): string {
  if (type === 'Group') return 'Band';
  return type || 'Artist';
}
function getTimelineScale(group: Group) {
  const knownStartYears = [
    yearFromDate(group.beginDate),
    ...group.members.map((member) => yearFromDate(member.beginDate)),
  ].filter((year): year is number => year !== null);

  const knownEndYears = group.members
    .map((member) => yearFromDate(member.endDate))
    .filter((year): year is number => year !== null);

  const currentYear = new Date().getFullYear();
  const startYear = knownStartYears.length
    ? Math.min(...knownStartYears)
    : currentYear - 10;
  const hasOngoingMember = group.members.some(
    (member) => !member.endDate && !member.ended
  );
  const endYear = Math.max(
    ...knownEndYears,
    ...(hasOngoingMember ? [currentYear] : []),
    startYear + 1
  );

  return { startYear, endYear };
}

function ExternalLinkIcon() {
  return (
    <svg
      className="external-link-icon"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M9 2h5v5M14 2 7 9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12 9v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function App() {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Artist[]>([]);
  const [results, setResults] = useState<Artist[]>([]);
  const [Groups, setGroups] = useState<Group[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [GroupsLoading, setGroupsLoading] = useState(false);
  const [error, setError] = useState('');
  const [GroupError, setGroupError] = useState('');
  const [activity, setActivity] = useState<Activity>({
    status: 'idle',
    message: 'Waiting for an Artist...',
    completed: 0,
    total: 0,
  });
  const [viewMode, setViewMode] = useState<'list' | 'graph'>('list');
  const [graphRoot, setGraphRoot] = useState<Artist | null>(null);
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});

  // Search artists
  useEffect(() => {
    const query = search.trim();

    if (query.length < 2) {
      setResults([]);
      setSearchLoading(false);
      return;
    }

    const timer = setTimeout(async () => {
      setSearchLoading(true);
      setError('');

      try {
        const params = new URLSearchParams({
          query: `artist:"${query}"`,
          fmt: 'json',
          limit: '10',
        });

        const response = await musicBrainzFetch(`${API}/artist/?${params}`);

        if (!response.ok) {
          throw new Error(`Search error: ${response.status}`);
        }

        const data = await response.json();
        setResults(data.artists || []);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unable to reach MusicBrainz.'
        );
        setResults([]);
      } finally {
        setSearchLoading(false);
      }
    }, 1100);

    return () => clearTimeout(timer);
  }, [search]);

  // Find Groups shared by all selected musicians
  useEffect(() => {
    let cancelled = false;

    async function discoverGroups() {
      if (selected.length === 0) {
        setGroups([]);
        setGroupError('');
        setGroupsLoading(false);
        setActivity({
          status: 'idle',
          message: 'Waiting for an Artist...',
          completed: 0,
          total: 0,
        });
        return;
      }

      setGroupsLoading(true);
      setGroupError('');
      setGroups([]);

      setActivity({
        status: 'running',
        message: 'Loading artist relationships...',
        completed: 0,
        total: selected.length,
      });

      try {
        const artistGroupLists: Artist[][] = [];

        for (let i = 0; i < selected.length; i++) {
          if (cancelled) return;

          setActivity({
            status: 'running',
            message: `Loading relationships for ${selected[i].name}...`,
            completed: i,
            total: selected.length,
          });

          if (i > 0) await wait(1100);

          const data = await fetchArtist(selected[i].id);
          const artistImage = await fetchWikipediaImage(data);
          if (artistImage) {
            setImageUrls((current) => ({
              ...current,
              [selected[i].id]: artistImage,
            }));
          }
          artistGroupLists.push(
            selected[i].type === 'Group' ? [selected[i]] : getGroups(data)
          );

          setActivity({
            status: 'running',
            message: `Loaded relationships for ${selected[i].name}.`,
            completed: i + 1,
            total: selected.length,
          });
        }

        if (cancelled) return;

        const commonGroups = artistGroupLists[0].filter((group) =>
          artistGroupLists.every((list) =>
            list.some((item) => item.id === group.id)
          )
        );

        const uniqueGroups = commonGroups.filter(
          (group, index, array) =>
            array.findIndex((item) => item.id === group.id) === index
        );

        if (uniqueGroups.length === 0) {
          setActivity({
            status: 'done',
            message: 'Finished. No matching Groups found.',
            completed: 0,
            total: 0,
          });
          setGroups([]);
          return;
        }

        setActivity({
          status: 'running',
          message: `Found ${uniqueGroups.length} matching Groups. Loading members...`,
          completed: 0,
          total: uniqueGroups.length,
        });

        const detailedGroups: Group[] = [];

        for (let i = 0; i < uniqueGroups.length; i++) {
          if (cancelled) return;

          setActivity({
            status: 'running',
            message: `Loading members of ${uniqueGroups[i].name}...`,
            completed: i,
            total: uniqueGroups.length,
          });

          await wait(1100);

          try {
            const details = await fetchArtist(uniqueGroups[i].id);
            const groupImage = await fetchWikipediaImage(details);
            if (groupImage) {
              setImageUrls((current) => ({
                ...current,
                [uniqueGroups[i].id]: groupImage,
              }));
            }

            detailedGroups.push({
              ...uniqueGroups[i],
              imageUrl: groupImage,
              beginDate:
                details['life-span']?.begin ||
                uniqueGroups[i]['life-span']?.begin,
              members: getMembers(details),
            });
          } catch (err) {
            console.error(
              `Unable to load members of ${uniqueGroups[i].name}:`,
              err
            );

            detailedGroups.push({
              ...uniqueGroups[i],
              beginDate: uniqueGroups[i]['life-span']?.begin,
              members: [],
            });
          }

          if (cancelled) return;

          setGroups([...detailedGroups]);

          setActivity({
            status: 'running',
            message: `Processed ${uniqueGroups[i].name}.`,
            completed: i + 1,
            total: uniqueGroups.length,
          });
        }

        if (!cancelled) {
          detailedGroups.sort((a, b) => {
            const yearA = yearFromDate(a.beginDate);
            const yearB = yearFromDate(b.beginDate);
            if (yearA === null && yearB === null)
              return a.name.localeCompare(b.name);
            if (yearA === null) return 1;
            if (yearB === null) return -1;
            return yearA - yearB;
          });
          setGroups(detailedGroups);
          setActivity({
            status: 'done',
            message: `Finished! ${detailedGroups.length} Groups processed.`,
            completed: detailedGroups.length,
            total: detailedGroups.length,
          });
        }
      } catch (err) {
        if (!cancelled) {
          const message =
            err instanceof Error
              ? err.message
              : 'Unable to load Group relationships.';

          setGroupError(message);
          setActivity({
            status: 'error',
            message: `Error: ${message}`,
            completed: 0,
            total: 0,
          });
        }
      } finally {
        if (!cancelled) setGroupsLoading(false);
      }
    }

    discoverGroups();

    return () => {
      cancelled = true;
    };
  }, [selected]);

  function addArtist(artist: Artist) {
    setSelected((current) =>
      current.some((item) => item.id === artist.id)
        ? current
        : [...current, artist]
    );

    setSearch('');
    setResults([]);
  }

  function removeArtist(id: string) {
    setSelected((current) => current.filter((artist) => artist.id !== id));
  }

  return (
    <main className="app">
      <header className="header">
        <div className="logo">
          ◉ <span>BandGraph</span>
        </div>
        <div className="subtitle">
          Discover musical connections.
        </div>
        <p className="intro">
          Explore how artists connect through bands and shared line-ups. Search for an artist or band to get started.
        </p>
      </header>

      <section className="search-section">
        
        <div className="search-box">
          <span>⌕</span>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search for an Artist or a Band"
          />
        </div>

        {search.trim().length >= 2 && (
          <div className="suggestions">
            {searchLoading && (
              <div className="suggestion-status">Searching MusicBrainz...</div>
            )}

            {error && <div className="suggestion-status error">{error}</div>}

            {!searchLoading && !error && results.length === 0 && (
              <div className="suggestion-status">No artists found.</div>
            )}

            {!searchLoading &&
              results.map((artist) => (
                <button key={artist.id} onClick={() => addArtist(artist)}>
                  <strong>{artist.name}</strong>
                  <span className="artist-info">
                    {displayArtistType(artist.type)}
                    {artist.country ? ` · ${artist.country}` : ''}
                    {artist.disambiguation ? ` · ${artist.disambiguation}` : ''}
                  </span>
                </button>
              ))}
          </div>
        )}
      </section>

      <section className="selected-section">
        <h2>Selected Artists or Band</h2>

        <div className="tags">
          {selected.length === 0 && (
            <span className="empty">
              Your selected Artists or Bands will appear here.
            </span>
          )}

          {selected.map((artist) => (
            <span className="selected-artist" key={artist.id}>
            <button
              className="tag"
              type="button"
              onClick={() => removeArtist(artist.id)}
              title="Remove artist"
            >
              {imageUrls[artist.id] ? (
                <img
                  className="tag-image"
                  src={imageUrls[artist.id]}
                  alt=""
                  loading="lazy"
                />
              ) : (
                <span className="tag-image-fallback" aria-hidden="true">♫</span>
              )}
              {artist.name} ×
            </button>
            <a
              className="tag-link"
              href={`https://musicbrainz.org/artist/${artist.id}`}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${artist.name} on MusicBrainz`}
              title={`Open ${artist.name} on MusicBrainz`}
            >
              <ExternalLinkIcon />
            </a>
          </span>
          ))}
        </div>
      </section>

      <section className="results">
        <div className="results-heading">
          <h2>{selected.length > 1 ? 'Common Groups' : 'Bands and Artists'}</h2>
          {Groups.length > 0 && (
            <span className="result-count">
              {Groups.length} {Groups.length === 1 ? 'Group' : 'Groups'}
            </span>
          )}
        </div>
        <div className="view-toggle">
          <button
            className={viewMode === 'list' ? 'active' : ''}
            onClick={() => setViewMode('list')}
          >
            List
          </button>
          <button
            className={viewMode === 'graph' ? 'active' : ''}
            onClick={() => {
              setGraphRoot(selected[selected.length - 1] || null);
              setViewMode('graph');
            }}
          >
            Graph
          </button>
        </div>
        <div className="list-results" hidden={viewMode !== 'list'}>
          {selected.length > 0 && (
            <div className="activity-panel">
              <div className="activity-header">
                <strong>BandGraph Activity</strong>
                <span className={`activity-status ${activity.status}`}>
                  {activity.status === 'running' && 'RUNNING'}
                  {activity.status === 'done' && 'COMPLETED'}
                  {activity.status === 'error' && 'ERROR'}
                  {activity.status === 'idle' && 'IDLE'}
                </span>
              </div>

              <p className="activity-message">{activity.message}</p>

              {activity.total > 0 && (
                <>
                  <div
                    className="activity-progress"
                    role="progressbar"
                    aria-valuenow={activity.completed}
                    aria-valuemin={0}
                    aria-valuemax={activity.total}
                  >
                    <div
                      className="activity-progress-fill"
                      style={{
                        width: `${Math.min(
                          100,
                          (activity.completed / activity.total) * 100
                        )}%`,
                      }}
                    />
                  </div>

                  <div className="activity-count">
                    {activity.completed} / {activity.total} processed
                  </div>
                </>
              )}
            </div>
          )}

          {GroupsLoading && (
            <p className="empty">Discovering Group connections...</p>
          )}

          {GroupError && (
            <p className="suggestion-status error">{GroupError}</p>
          )}

          {!GroupsLoading &&
            !GroupError &&
            selected.length > 0 &&
            Groups.length === 0 && (
              <p className="empty">No common Groups found in MusicBrainz.</p>
            )}

          {Groups.map((group) => (
            <article className="Group-card" key={group.id}>
              <div className="Group-header">
                {imageUrls[group.id] || group.imageUrl ? (
                  <img
                    className="Group-image"
                    src={imageUrls[group.id] || group.imageUrl}
                    alt={`${group.name} band`}
                    loading="lazy"
                  />
                ) : (
                  <div className="Group-icon" aria-hidden="true">♫</div>
                )}
                <div className="Group-info">
                  <h3>{group.name}</h3>
                  <span>
                    {group.country || 'Country unknown'}
                    {group.type ? ` · ${displayArtistType(group.type)}` : ''}
                  </span>
                </div>
                <a
                  href={`https://musicbrainz.org/artist/${group.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="mb-link"
                >
                  <span>MusicBrainz</span>
                  <ExternalLinkIcon />
                </a>
              </div>

              <div className="Group-meta">
                <span className="Group-founded">
                  Formed <strong>{formatYear(group.beginDate)}</strong>
                </span>
              </div>

              {group.members.some(
                (member) => yearFromDate(member.beginDate) !== null
              ) && (
                <div className="presence-timeline">
                  <div className="timeline-heading">
                    <span className="members-label">MEMBERSHIP TIMELINE</span>
                    <span className="timeline-range">
                      {getTimelineScale(group).startYear} —{' '}
                      {getTimelineScale(group).endYear}
                    </span>
                  </div>

                  <div className="timeline-axis">
                    <span>{getTimelineScale(group).startYear}</span>
                    <span>
                      {Math.round(
                        (getTimelineScale(group).startYear +
                          getTimelineScale(group).endYear) /
                          2
                      )}
                    </span>
                    <span>{getTimelineScale(group).endYear}</span>
                  </div>

                  <div className="timeline-rows">
                    {group.members.map((member) => {
                      const scale = getTimelineScale(group);
                      const startYear = yearFromDate(member.beginDate);
                      const endYear =
                        yearFromDate(member.endDate) ??
                        (member.ended ? null : new Date().getFullYear());
                      const range = Math.max(
                        1,
                        scale.endYear - scale.startYear
                      );
                      const left =
                        startYear === null
                          ? 0
                          : ((startYear - scale.startYear) / range) * 100;
                      const width =
                        startYear === null || endYear === null
                          ? 0
                          : Math.max(
                              1.5,
                              ((endYear - startYear) / range) * 100
                            );

                      return (
                        <div className="timeline-row" key={member.id}>
                          <span className="timeline-member-name">
                            {member.name}
                          </span>
                          <div className="timeline-track">
                            {startYear !== null ? (
                              <div
                                className={`timeline-bar ${
                                  !member.endDate && !member.ended
                                    ? 'ongoing'
                                    : ''
                                }`}
                                style={{
                                  left: `${Math.max(0, Math.min(100, left))}%`,
                                  width: `${Math.max(
                                    0,
                                    Math.min(100 - left, width)
                                  )}%`,
                                }}
                                title={`${member.name}: ${formatYear(
                                  member.beginDate
                                )} – ${
                                  member.endDate
                                    ? formatYear(member.endDate)
                                    : member.ended
                                    ? 'End date unknown'
                                    : 'Present'
                                }`}
                              />
                            ) : (
                              <span className="timeline-unknown">
                                Dates unknown
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="Group-members">
                <span className="members-label">MEMBERS</span>
                {group.members.length > 0 ? (
                  <div className="member-list">
                    {group.members.map((member) => (
                      <button
                        type="button"
                        className="member-chip"
                        key={member.id}
                        onClick={() => addArtist(member)}
                        title={`Explore ${member.name}`}
                      >
                        {member.name}
                        <span className="member-add">+</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="empty">No member details available.</span>
                )}
              </div>
            </article>
          ))}

          {selected.length === 0 && (
            <p className="empty">Select an artist to start exploring.</p>
          )}
        </div>

        {viewMode === 'graph' &&
          (graphRoot ? (
            <GraphView
              root={graphRoot}
              onSelect={(artist) => setGraphRoot(artist)}
            />
          ) : (
            <p className="empty">
              Select an Artist or Group to explore the graph.
            </p>
          ))}
      </section>

      <footer>BandGraph · Explore the music universe</footer>
    </main>
  );
}
