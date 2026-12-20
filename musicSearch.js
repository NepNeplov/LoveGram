const SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token";
const SPOTIFY_SEARCH_URL = "https://api.spotify.com/v1/search";
const DEEZER_SEARCH_URL = "https://api.deezer.com/search/track";
const ITUNES_SEARCH_URL = "https://itunes.apple.com/search";

let tokenCache = { token: "", expiresAt: 0, clientId: "" };
const SEARCH_CACHE_TTL = 5 * 60 * 1000;
const SEARCH_CACHE_LIMIT = 80;
const searchCache = new Map();

function cleanText(value = "", max = 180) {
  return String(value || "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

export function cleanMusicQuery(value = "") {
  return cleanText(value, 180)
    .replace(/^(найди|поищи|найти|искать|включи|слушать)\s+/i, "")
    .replace(/(?:^|\s)(spotify|спотифай|трек|песня|music|музыка)(?=\s|$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const cleanSpotifyQuery = cleanMusicQuery;

function searchCacheKey(cleanQuery = "") {
  const config = spotifyConfig();
  const scope = config.configured ? `spotify:${config.clientId}` : "fallback";
  return `${scope}:${cleanQuery.toLowerCase()}`;
}

function cachedSearchResult(cleanQuery = "") {
  const key = searchCacheKey(cleanQuery);
  const cached = searchCache.get(key);
  if (!cached || cached.expiresAt <= Date.now()) {
    searchCache.delete(key);
    return null;
  }
  searchCache.delete(key);
  searchCache.set(key, cached);
  return { ...cached.value, cached: true };
}

function rememberSearchResult(cleanQuery = "", value = {}) {
  const key = searchCacheKey(cleanQuery);
  const safeValue = { ...value, cached: false };
  searchCache.set(key, {
    expiresAt: Date.now() + SEARCH_CACHE_TTL,
    value: safeValue,
  });
  while (searchCache.size > SEARCH_CACHE_LIMIT) {
    const oldest = searchCache.keys().next().value;
    searchCache.delete(oldest);
  }
  return safeValue;
}

function spotifySearchUrl(query = "") {
  return `https://open.spotify.com/search/${encodeURIComponent(cleanText(query, 160))}`;
}

function deezerSearchUrl(query = "") {
  return `https://www.deezer.com/search/${encodeURIComponent(cleanText(query, 160))}`;
}

function itunesSearchUrl(query = "") {
  return `https://music.apple.com/search?term=${encodeURIComponent(cleanText(query, 160))}`;
}

function musicDownloadOptions(query = "") {
  const q = encodeURIComponent(cleanText(query, 160));
  return [
    { label: "SoundCloud", url: `https://soundcloud.com/search/sounds?q=${q}`, hint: "если автор разрешил скачивание" },
    { label: "Bandcamp", url: `https://bandcamp.com/search?q=${q}`, hint: "free/name your price/купленные релизы" },
    { label: "Archive", url: `https://archive.org/search?query=${q}%20AND%20mediatype%3Aaudio`, hint: "публичные аудиоархивы" },
    { label: "Jamendo", url: `https://www.jamendo.com/search?qs=q=${q}`, hint: "музыка с открытыми лицензиями" },
  ];
}

function spotifyConfig() {
  const clientId = cleanText(process.env.SPOTIFY_CLIENT_ID || "", 160);
  const clientSecret = cleanText(process.env.SPOTIFY_CLIENT_SECRET || "", 240);
  return { clientId, clientSecret, configured: Boolean(clientId && clientSecret) };
}

function fallbackSpotifyCard(query = "", reason = "spotify_credentials_missing") {
  const cleanQuery = cleanMusicQuery(query) || cleanText(query || "track", 120);
  return {
    ok: true,
    configured: false,
    provider: "spotify",
    kind: "search",
    type: "link",
    query: cleanQuery,
    name: cleanQuery,
    artist: "",
    album: "",
    duration: "",
    explicit: false,
    isrc: "",
    thumbnail: "",
    url: spotifySearchUrl(cleanQuery),
    externalUrl: spotifySearchUrl(cleanQuery),
    previewUrl: "",
    spotifyUrl: spotifySearchUrl(cleanQuery),
    downloadOptions: musicDownloadOptions(cleanQuery),
    reason,
  };
}

function spotifyApiMessage(data, fallback = "Spotify API не ответил на поиск.") {
  return cleanText(
    typeof data?.error === "string"
      ? data.error
      : data?.error?.message || data?.message || fallback,
    240,
  );
}

async function readJsonResponse(response) {
  const text = await response.text().catch(() => "");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

async function spotifyToken() {
  const config = spotifyConfig();
  if (!config.configured) return "";
  if (tokenCache.token && tokenCache.clientId === config.clientId && tokenCache.expiresAt > Date.now() + 30_000) return tokenCache.token;

  const basic = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64");
  const response = await fetch(SPOTIFY_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const data = await readJsonResponse(response);
  if (!response.ok || !data?.access_token) {
    tokenCache = { token: "", expiresAt: 0, clientId: "" };
    throw new Error(spotifyApiMessage(data, "Spotify API не выдал токен. Проверь SPOTIFY_CLIENT_ID и SPOTIFY_CLIENT_SECRET."));
  }
  tokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in || 3600) - 30) * 1000,
    clientId: config.clientId,
  };
  return tokenCache.token;
}

function msToDuration(ms = 0) {
  const totalSeconds = Math.round(Number(ms || 0) / 1000);
  if (!totalSeconds) return "";
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function secondsToDuration(seconds = 0) {
  return msToDuration(Number(seconds || 0) * 1000);
}

function mapSpotifyTrack(track = {}, query = "") {
  const artists = Array.isArray(track.artists) ? track.artists.map((artist) => artist.name).filter(Boolean) : [];
  const images = Array.isArray(track.album?.images) ? track.album.images : [];
  const image = images.find((item) => item?.url)?.url || "";
  const url = track.external_urls?.spotify || spotifySearchUrl(query);
  return {
    ok: true,
    configured: true,
    provider: "spotify",
    kind: "track",
    type: "link",
    query: cleanMusicQuery(query),
    id: track.id || "",
    name: cleanText(track.name || query || "Spotify track", 140),
    artist: cleanText(artists.join(", "), 160),
    album: cleanText(track.album?.name || "", 140),
    duration: msToDuration(track.duration_ms),
    durationMs: Number(track.duration_ms || 0),
    explicit: Boolean(track.explicit),
    isrc: cleanText(track.external_ids?.isrc || "", 32),
    thumbnail: image,
    url,
    externalUrl: url,
    previewUrl: track.preview_url || "",
    releaseDate: cleanText(track.album?.release_date || "", 32),
    spotifyUrl: url,
    downloadOptions: musicDownloadOptions(query),
  };
}

function mapDeezerTrack(track = {}, query = "") {
  const url = track.link || deezerSearchUrl(query);
  return {
    ok: true,
    configured: true,
    provider: "deezer",
    kind: "track",
    type: "link",
    query: cleanMusicQuery(query),
    id: track.id ? String(track.id) : "",
    name: cleanText(track.title || track.title_short || query || "Music track", 140),
    artist: cleanText(track.artist?.name || "", 160),
    album: cleanText(track.album?.title || "", 140),
    duration: secondsToDuration(track.duration),
    durationMs: Number(track.duration || 0) * 1000,
    explicit: Boolean(track.explicit_lyrics),
    isrc: "",
    thumbnail: track.album?.cover_medium || track.album?.cover_big || track.album?.cover || "",
    url,
    externalUrl: url,
    previewUrl: track.preview || "",
    releaseDate: "",
    spotifyUrl: spotifySearchUrl(query),
    downloadOptions: musicDownloadOptions(query),
  };
}

function mapItunesTrack(track = {}, query = "") {
  const url = track.trackViewUrl || itunesSearchUrl(query);
  return {
    ok: true,
    configured: true,
    provider: "itunes",
    kind: "track",
    type: "link",
    query: cleanMusicQuery(query),
    id: track.trackId ? String(track.trackId) : "",
    name: cleanText(track.trackName || query || "Music track", 140),
    artist: cleanText(track.artistName || "", 160),
    album: cleanText(track.collectionName || "", 140),
    duration: msToDuration(track.trackTimeMillis),
    durationMs: Number(track.trackTimeMillis || 0),
    explicit: /explicit/i.test(String(track.trackExplicitness || track.collectionExplicitness || "")),
    isrc: "",
    thumbnail: track.artworkUrl100 ? String(track.artworkUrl100).replace("100x100bb", "300x300bb") : "",
    url,
    externalUrl: url,
    previewUrl: track.previewUrl || "",
    releaseDate: cleanText(track.releaseDate || "", 32).slice(0, 10),
    spotifyUrl: spotifySearchUrl(query),
    downloadOptions: musicDownloadOptions(query),
  };
}

async function searchSpotifyOnlyTrack(cleanQuery = "") {
  if (!cleanQuery) throw new Error("Напиши название трека и исполнителя для поиска Spotify.");

  if (!spotifyConfig().configured) return fallbackSpotifyCard(cleanQuery);

  const token = await spotifyToken();
  const url = new URL(SPOTIFY_SEARCH_URL);
  url.searchParams.set("q", cleanQuery);
  url.searchParams.set("type", "track");
  url.searchParams.set("limit", "1");
  url.searchParams.set("market", "US");

  const response = await fetch(url.href, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
  });
  if (response.status === 401) {
    tokenCache = { token: "", expiresAt: 0, clientId: "" };
    throw new Error("Spotify token устарел. Повтори поиск.");
  }
  const data = await readJsonResponse(response);
  if (!response.ok) {
    const message = spotifyApiMessage(data);
    if (response.status === 403 && /premium subscription/i.test(message)) {
      return fallbackSpotifyCard(cleanQuery, "spotify_requires_premium");
    }
    throw new Error(message);
  }

  const track = data?.tracks?.items?.[0];
  if (!track) return fallbackSpotifyCard(cleanQuery, "not_found");
  return mapSpotifyTrack(track, cleanQuery);
}

async function searchDeezerTrack(cleanQuery = "") {
  const url = new URL(DEEZER_SEARCH_URL);
  url.searchParams.set("q", cleanQuery);
  url.searchParams.set("limit", "1");

  const response = await fetch(url.href, { headers: { Accept: "application/json" } });
  const data = await readJsonResponse(response);
  if (!response.ok) throw new Error(spotifyApiMessage(data, "Deezer API не ответил на поиск."));

  const track = data?.data?.[0];
  return track ? mapDeezerTrack(track, cleanQuery) : null;
}

async function searchItunesTrack(cleanQuery = "") {
  const url = new URL(ITUNES_SEARCH_URL);
  url.searchParams.set("term", cleanQuery);
  url.searchParams.set("media", "music");
  url.searchParams.set("entity", "song");
  url.searchParams.set("limit", "1");

  const response = await fetch(url.href, { headers: { Accept: "application/json" } });
  const data = await readJsonResponse(response);
  if (!response.ok) throw new Error(spotifyApiMessage(data, "Apple Music Search не ответил на поиск."));

  const track = data?.results?.[0];
  return track ? mapItunesTrack(track, cleanQuery) : null;
}

export async function searchMusicTrack(query = "") {
  const cleanQuery = cleanMusicQuery(query);
  if (!cleanQuery) throw new Error("Напиши название трека и исполнителя для поиска музыки.");

  const cached = cachedSearchResult(cleanQuery);
  if (cached) return cached;

  try {
    const spotify = await searchSpotifyOnlyTrack(cleanQuery);
    if (spotify?.kind === "track") return rememberSearchResult(cleanQuery, spotify);
  } catch (error) {
    console.warn("Spotify search skipped:", error.message);
  }

  try {
    const deezer = await searchDeezerTrack(cleanQuery);
    if (deezer) return rememberSearchResult(cleanQuery, deezer);
  } catch (error) {
    console.warn("Deezer search skipped:", error.message);
  }

  try {
    const itunes = await searchItunesTrack(cleanQuery);
    if (itunes) return rememberSearchResult(cleanQuery, itunes);
  } catch (error) {
    console.warn("Apple Music search skipped:", error.message);
  }

  return rememberSearchResult(cleanQuery, fallbackSpotifyCard(cleanQuery, spotifyConfig().configured ? "catalog_not_found" : "spotify_credentials_missing"));
}

export const searchSpotifyTrack = searchMusicTrack;
