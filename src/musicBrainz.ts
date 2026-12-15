
const API = 'https://musicbrainz.org/ws/2';

export type Artist = {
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

export type Relation = {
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

export type ArtistResponse = Artist & {
  relations?: Relation[];
};

const wait = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

let requestQueue: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

const artistCache = new Map<string, Promise<ArtistResponse>>();

export function musicBrainzFetch(url: string): Promise<Response> {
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

export function fetchArtist(id: string): Promise<ArtistResponse> {
  const cached = artistCache.get(id);
  if (cached) return cached;

  const request = (async () => {
    const response = await musicBrainzFetch(
      `${API}/artist/${id}?inc=artist-rels+url-rels&fmt=json`
    );

    if (!response.ok) {
      throw new Error(`MusicBrainz error: ${response.status}`);
    }

    return response.json() as Promise<ArtistResponse>;
  })();

  artistCache.set(id, request);

  request.catch(() => artistCache.delete(id));

  return request;
}
