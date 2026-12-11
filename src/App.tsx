import { useEffect, useState } from 'react';
import './App.css';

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

type Band = Artist & {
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

function getBands(artist: ArtistResponse): Artist[] {
  return (artist.relations || [])
    .filter(
      (relation) =>
        relation.type === 'member of band' && relation.artist?.type === 'Group'
    )
    .map((relation) => relation.artist!)
    .filter(
      (band, index, array) =>
        array.findIndex((item) => item.id === band.id) === index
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

function getTimelineScale(band: Band) {
  const knownStartYears = [
    yearFromDate(band.beginDate),
    ...band.members.map((member) => yearFromDate(member.beginDate)),
  ].filter((year): year is number => year !== null);

  const knownEndYears = band.members
    .map((member) => yearFromDate(member.endDate))
    .filter((year): year is number => year !== null);

  const currentYear = new Date().getFullYear();
  const startYear = knownStartYears.length
    ? Math.min(...knownStartYears)
    : currentYear - 10;
  const hasOngoingMember = band.members.some(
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
  const [bands, setBands] = useState<Band[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [bandsLoading, setBandsLoading] = useState(false);
  const [error, setError] = useState('');
  const [bandError, setBandError] = useState('');
  const [activity, setActivity] = useState<Activity>({
    status: 'idle',
    message: 'Waiting for a musician or group...',
    completed: 0,
    total: 0,
  });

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

  // Find bands shared by all selected musicians

  // Find bands shared by all selected musicians
  useEffect(() => {
    let cancelled = false;

    async function discoverBands() {
      if (selected.length === 0) {
        setBands([]);
        setBandError('');
        setBandsLoading(false);
        setActivity({
          status: 'idle',
          message: 'Waiting for a musician or group...',
          completed: 0,
          total: 0,
        });
        return;
      }

      setBandsLoading(true);
      setBandError('');
      setBands([]);

      setActivity({
        status: 'running',
        message: 'Loading artist relationships...',
        completed: 0,
        total: selected.length,
      });

      try {
        const artistBandLists: Artist[][] = [];

        for (let i = 0; i < selected.length; i++) {
          if (cancelled) return;

          const selectedArtist = selected[i];

          setActivity({
            status: 'running',
            message:
              selectedArtist.type === 'Group'
                ? `Using ${selectedArtist.name} as a selected group...`
                : `Loading relationships for ${selectedArtist.name}...`,
            completed: i,
            total: selected.length,
          });

          if (i > 0) await wait(1100);

          // A selected group is already a matching band.
          // A selected person contributes the bands they belong to.
          if (selectedArtist.type === 'Group') {
            artistBandLists.push([selectedArtist]);
          } else {
            const data = await fetchArtist(selectedArtist.id);
            artistBandLists.push(getBands(data));
          }

          setActivity({
            status: 'running',
            message: `Processed ${selectedArtist.name}.`,
            completed: i + 1,
            total: selected.length,
          });
        }

        if (cancelled) return;

        const commonBands = artistBandLists[0].filter((band) =>
          artistBandLists.every((list) =>
            list.some((item) => item.id === band.id)
          )
        );

        const uniqueBands = commonBands.filter(
          (band, index, array) =>
            array.findIndex((item) => item.id === band.id) === index
        );

        if (uniqueBands.length === 0) {
          setActivity({
            status: 'done',
            message: 'Finished. No matching bands found.',
            completed: 0,
            total: 0,
          });
          setBands([]);
          return;
        }

        setActivity({
          status: 'running',
          message: `Found ${uniqueBands.length} matching bands. Loading members...`,
          completed: 0,
          total: uniqueBands.length,
        });

        const detailedBands: Band[] = [];

        for (let i = 0; i < uniqueBands.length; i++) {
          if (cancelled) return;

          setActivity({
            status: 'running',
            message: `Loading members of ${uniqueBands[i].name}...`,
            completed: i,
            total: uniqueBands.length,
          });

          await wait(1100);

          try {
            const details = await fetchArtist(uniqueBands[i].id);

            detailedBands.push({
              ...uniqueBands[i],
              beginDate:
                details['life-span']?.begin ||
                uniqueBands[i]['life-span']?.begin,
              members: getMembers(details),
            });
          } catch (err) {
            console.error(
              `Unable to load members of ${uniqueBands[i].name}:`,
              err
            );

            detailedBands.push({
              ...uniqueBands[i],
              beginDate: uniqueBands[i]['life-span']?.begin,
              members: [],
            });
          }

          if (cancelled) return;

          setBands([...detailedBands]);

          setActivity({
            status: 'running',
            message: `Processed ${uniqueBands[i].name}.`,
            completed: i + 1,
            total: uniqueBands.length,
          });
        }

        if (!cancelled) {
          detailedBands.sort((a, b) => {
            const yearA = yearFromDate(a.beginDate);
            const yearB = yearFromDate(b.beginDate);
            if (yearA === null && yearB === null) return a.name.localeCompare(b.name);
            if (yearA === null) return 1;
            if (yearB === null) return -1;
            return yearA - yearB;
          });
          setBands(detailedBands);
          setActivity({
            status: 'done',
            message: `Finished! ${detailedBands.length} bands processed.`,
            completed: detailedBands.length,
            total: detailedBands.length,
          });
        }
      } catch (err) {
        if (!cancelled) {
          const message =
            err instanceof Error
              ? err.message
              : 'Unable to load band relationships.';

          setBandError(message);
          setActivity({
            status: 'error',
            message: `Error: ${message}`,
            completed: 0,
            total: 0,
          });
        }
      } finally {
        if (!cancelled) setBandsLoading(false);
      }
    }

    discoverBands();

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
        <p>Find bands and explore their members and history.</p>

        <div className="search-box">
          <span>⌕</span>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search for a musician or group..."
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
                    {artist.type || 'Artist'}
                    {artist.country ? ` · ${artist.country}` : ''}
                    {artist.disambiguation ? ` · ${artist.disambiguation}` : ''}
                  </span>
                </button>
              ))}
          </div>
        )}
      </section>

      <section className="selected-section">
        <h2>Selected artists and groups</h2>

        <div className="tags">
          {selected.length === 0 && (
            <span className="empty">
              Your selected musicians and groups will appear here.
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
          <h2>
            {selected.length === 1 && selected[0].type === 'Group'
              ? 'Selected group'
              : selected.length > 1
                ? 'Common bands'
                : 'Connected bands'}
          </h2>
          {bands.length > 0 && (
            <span className="result-count">
              {bands.length} {bands.length === 1 ? 'band' : 'bands'}
            </span>
          )}
        </div>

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

        {bandsLoading && (
          <p className="empty">Discovering band connections...</p>
        )}

        {bandError && <p className="suggestion-status error">{bandError}</p>}

        {!bandsLoading &&
          !bandError &&
          selected.length > 0 &&
          bands.length === 0 && (
            <p className="empty">No common bands found in MusicBrainz.</p>
          )}

        {bands.map((band) => (
          <article className="band-card" key={band.id}>
            <div className="band-header">
              <div className="band-icon">♫</div>
              <div className="band-info">
                <h3>{band.name}</h3>
                <span>
                  {band.country || 'Country unknown'}
                  {band.type ? ` · ${band.type}` : ''}
                </span>
              </div>
              <a
                href={`https://musicbrainz.org/artist/${band.id}`}
                target="_blank"
                rel="noreferrer"
                className="mb-link"
              >
                ↗
              </a>
            </div>

            <div className="band-meta">
              <span className="band-founded">
                Formed <strong>{formatYear(band.beginDate)}</strong>
              </span>
              <a
                href={`https://musicbrainz.org/artist/${band.id}`}
                target="_blank"
                rel="noreferrer"
                className="timeline-source"
              >
                Dates from MusicBrainz
              </a>
            </div>

            {band.members.some((member) => yearFromDate(member.beginDate) !== null) && (
              <div className="presence-timeline">
                <div className="timeline-heading">
                  <span className="members-label">MEMBERSHIP TIMELINE</span>
                  <span className="timeline-range">
                    {getTimelineScale(band).startYear} — {getTimelineScale(band).endYear}
                  </span>
                </div>

                <div className="timeline-axis">
                  <span>{getTimelineScale(band).startYear}</span>
                  <span>{Math.round((getTimelineScale(band).startYear + getTimelineScale(band).endYear) / 2)}</span>
                  <span>{getTimelineScale(band).endYear}</span>
                </div>

                <div className="timeline-rows">
                  {band.members.map((member) => {
                    const scale = getTimelineScale(band);
                    const startYear = yearFromDate(member.beginDate);
                    const endYear = yearFromDate(member.endDate) ??
                      (member.ended ? null : new Date().getFullYear());
                    const range = Math.max(1, scale.endYear - scale.startYear);
                    const left = startYear === null
                      ? 0
                      : ((startYear - scale.startYear) / range) * 100;
                    const width = startYear === null || endYear === null
                      ? 0
                      : Math.max(1.5, ((endYear - startYear) / range) * 100);

                    return (
                      <div className="timeline-row" key={member.id}>
                        <span className="timeline-member-name">{member.name}</span>
                        <div className="timeline-track">
                          {startYear !== null ? (
                            <div
                              className={`timeline-bar ${!member.endDate && !member.ended ? 'ongoing' : ''}`}
                              style={{
                                left: `${Math.max(0, Math.min(100, left))}%`,
                                width: `${Math.max(0, Math.min(100 - left, width))}%`,
                              }}
                              title={`${member.name}: ${formatYear(member.beginDate)} – ${member.endDate ? formatYear(member.endDate) : member.ended ? 'End date unknown' : 'Present'}`}
                            />
                          ) : (
                            <span className="timeline-unknown">Dates unknown</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="band-members">
              <span className="members-label">MEMBERS</span>
              {band.members.length > 0 ? (
                <div className="member-list">
                  
{band.members.map(member => (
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
      </section>

      <footer>BandGraph · Explore the music universe</footer>
    </main>
  );
}
