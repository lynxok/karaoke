export type SongStatus =
  | "queued"
  | "downloading"
  | "previewing"
  | "ready_preview"
  | "separating"
  | "lyrics"
  | "done"
  | "error";

export type LyricsSource =
  | "lrclib_synced"
  | "lrclib_plain_aligned"
  | "youtube_subs"
  | "whisper_cpu"
  | "groq_whisper"
  | "manual"
  | "none";

export type SectionKind =
  | "intro"
  | "verse"
  | "chorus"
  | "instrumental"
  | "bridge"
  | "outro";

export interface LyricWord {
  word: string;
  start: number;
  end: number;
}

export interface LyricLine {
  start: number;
  end: number;
  text: string;
  words: LyricWord[];
}

export interface SongSection {
  label: string;
  kind: SectionKind;
  start: number;
  end: number;
}

export interface PitchPoint {
  t: number;
  midi: number;
}

export interface SongTracks {
  original: string;
  instrumental?: string | null;
  instrumental_preview?: string | null;
  vocals?: string | null;
  video?: string | null;
}

export interface SongRecord {
  id: string;
  title: string;
  artist?: string | null;
  youtube_id?: string | null;
  thumbnail?: string | null;
  duration: number;
  created_at: string;
  status: SongStatus;
  progress: number;
  stage_label: string;
  error?: string | null;
  lyrics_source: LyricsSource;
  lyric_offset_sec: number;
  tracks?: SongTracks | null;
  lyrics: LyricLine[];
  sections: SongSection[];
  vocal_pitch: PitchPoint[];
}

export interface YouTubeSearchResult {
  video_id: string;
  url: string;
  title: string;
  channel: string;
  duration: number;
  thumbnail: string;
}

export interface AppSettings {
  separation_mode: "cpu_fast" | "cpu_hq" | "cloud_replicate";
  download_video_bg: boolean;
  groq_api_key: string;
  replicate_api_token: string;
}

export type TvMode = "lobby" | "calling" | "singing" | "celebration";

export interface QueueEntry {
  entry_id: string;
  song_id: string;
  singers: string;
  added_at: string;
  status: "waiting" | "called" | "singing";
}

export interface RankingEntry {
  id: string;
  singers: string;
  song_title: string;
  song_artist?: string | null;
  score: number;
  source: "mic" | "manual" | "hybrid";
  created_at: string;
}

export interface PartyState {
  queue: QueueEntry[];
  ranking: RankingEntry[];
  recent_singers: string[];
  venue_name?: string;
  venue_logo_url?: string | null;
}

export interface LiveSyncState {
  tv_mode: TvMode;
  audio_output: "organizer" | "tv";
  active_entry_id: string | null;
  active_song_id: string | null;
  active_singers: string;
  is_playing: boolean;
  anchor_song_time: number;
  anchor_server_ms: number;
  guide_volume: number;
  pitch_semitones: number;
  stem_mode: "ai_stem" | "instant_dsp";
  show_video_bg: boolean;
  live_mic_score: number;
  live_mic_note: string | null;
  live_mic_rating: string;
  tv_clients: number;
  last_celebration: RankingEntry | null;
}

export interface NetworkInfo {
  lan_ip: string;
  port: number;
  tv_url: string;
}
