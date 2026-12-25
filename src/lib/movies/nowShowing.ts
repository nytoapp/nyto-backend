import { env } from "../../config/env";

/** A film in cinemas now, for the Movies host flow. */
export interface NowShowing {
  id: number;
  title: string;
  poster: string | null;
  language: string;
  releaseDate: string | null;
}

const CACHE_MS = 6 * 60 * 60 * 1000;
let cache: { at: number; films: NowShowing[] } | null = null;

/**
 * Films now showing in India, from TMDB (free key). Cached for six hours.
 * Without a key, or if TMDB is down, answers an empty list and the app
 * lets the host type the film instead.
 */
export async function nowShowing(fetcher: typeof fetch = fetch, now = Date.now()): Promise<NowShowing[]> {
  const key = env.TMDB_API_KEY;
  if (!key) return [];
  if (cache && now - cache.at < CACHE_MS) return cache.films;
  try {
    const films: NowShowing[] = [];
    for (const page of [1, 2]) {
      const url = `https://api.themoviedb.org/3/movie/now_playing?region=IN&language=en-IN&page=${page}&api_key=${encodeURIComponent(key)}`;
      const res = await fetcher(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) break;
      const body = (await res.json()) as { results?: Array<Record<string, unknown>> };
      for (const r of body.results ?? []) films.push(toFilm(r));
    }
    const unique = [...new Map(films.map((f) => [f.id, f])).values()];
    cache = { at: now, films: unique };
    return unique;
  } catch {
    return cache?.films ?? [];
  }
}

export function toFilm(r: Record<string, unknown>): NowShowing {
  const poster = typeof r.poster_path === "string" ? `https://image.tmdb.org/t/p/w342${r.poster_path}` : null;
  return {
    id: Number(r.id),
    title: String(r.title ?? r.original_title ?? "").trim(),
    poster,
    language: String(r.original_language ?? "").toUpperCase(),
    releaseDate: typeof r.release_date === "string" ? r.release_date : null,
  };
}

/** For tests. */
export function clearNowShowingCache() {
  cache = null;
}
