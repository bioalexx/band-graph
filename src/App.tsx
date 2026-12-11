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
    `${API}/artist/${id}?inc=artist-rels&fmt=json`
  );

  if (!response.ok) {
    throw new Error(`MusicBrainz error: ${response.status}`);
  }

  return response.json();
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
    message: 'Waiting for a musician...',
    completed: 0,
    total: 0,
  });
  const [viewMode, setViewMode] = useState<'list' | 'graph'>('list');
  const [graphRoot, setGraphRoot] = useState<Artist | null>(null);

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
          message: 'Waiting for a musician...',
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

            detailedGroups.push({
              ...uniqueGroups[i],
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
          Explore the connections between musicians
        </div>
      </header>

      <section className="search-section">
        <h1>Discover musical connections.</h1>
        <p>Find the Groups that connect your favorite musicians.</p>

        <div className="search-box">
          <span>⌕</span>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search for a musician..."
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
        <h2>Selected musicians</h2>

        <div className="tags">
          {selected.length === 0 && (
            <span className="empty">
              Your selected musicians will appear here.
            </span>
          )}

          {selected.map((artist) => (
            <button
              className="tag"
              key={artist.id}
              onClick={() => removeArtist(artist.id)}
              title="Remove artist"
            >
              {artist.name} ×
            </button>
          ))}
        </div>
      </section>

      <section className="results">
        <div className="results-heading">
          <h2>{selected.length > 1 ? 'Common Groups' : 'Connected Groups'}</h2>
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
                <div className="Group-icon">♫</div>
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
                  ↗
                </a>
              </div>

              <div className="Group-meta">
                <span className="Group-founded">
                  Formed <strong>{formatYear(group.beginDate)}</strong>
                </span>
                <a
                  href={`https://musicbrainz.org/artist/${group.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="timeline-source"
                >
                  Dates from MusicBrainz
                </a>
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
            <p className="empty">Select a musician to start exploring.</p>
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
              Select a musician or Group to explore the graph.
            </p>
          ))}
      </section>

      <footer>BandGraph · Explore the music universe</footer>
    </main>
  );
}
