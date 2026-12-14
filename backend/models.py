from typing import Literal
from pydantic import BaseModel, Field

SongStatus = Literal[
    "queued",
    "downloading",
    "previewing",
    "ready_preview",
    "separating",
    "lyrics",
    "done",
    "error",
]

LyricsSource = Literal[
    "lrclib_synced",
    "lrclib_plain_aligned",
    "youtube_subs",
    "whisper_cpu",
    "groq_whisper",
    "manual",
    "none",
]

SectionKind = Literal[
    "intro",
    "verse",
    "chorus",
    "instrumental",
    "bridge",
    "outro",
]


class LyricWord(BaseModel):
    word: str
    start: float
    end: float


class LyricLine(BaseModel):
    start: float
    end: float
    text: str
    words: list[LyricWord] = Field(default_factory=list)
    # Duets: 0 = everyone / not assigned, 1 = singer A, 2 = singer B
    singer: int = 0


class SongSection(BaseModel):
    label: str
    kind: SectionKind
    start: float
    end: float


class PitchPoint(BaseModel):
    t: float
    midi: float


class SongTracks(BaseModel):
    original: str
    instrumental: str | None = None
    instrumental_preview: str | None = None
    vocals: str | None = None
    video: str | None = None


class SongRecord(BaseModel):
    id: str
    title: str
    artist: str | None = None
    youtube_id: str | None = None
    thumbnail: str | None = None
    duration: float = 0.0
    created_at: str
    status: SongStatus = "queued"
    progress: int = 0
    stage_label: str = "En cola..."
    error: str | None = None
    logs: list[str] = Field(default_factory=list)
    lyrics_source: LyricsSource = "none"
    lyric_offset_sec: float = 0.0
    tracks: SongTracks | None = None
    lyrics: list[LyricLine] = Field(default_factory=list)
    sections: list[SongSection] = Field(default_factory=list)
    vocal_pitch: list[PitchPoint] = Field(default_factory=list)
    last_played_at: str | None = None
    duet_names: list[str] = Field(default_factory=list)


class AppSettings(BaseModel):
    separation_mode: Literal["cpu_fast", "cpu_hq", "cloud_replicate"] = "cpu_fast"
    whisper_model: str = "small"
    download_video_bg: bool = True
    groq_api_key: str = ""
    replicate_api_token: str = ""
    # Security: PIN required for LAN devices that are not this PC (empty = open)
    organizer_pin: str = ""
    # Guest song requests from phones (QR)
    guest_requests: Literal["off", "auto"] = "auto"
    guest_max_pending: int = 2
    # WiFi for guests: shown as a "join network" QR on the TV and on the printable table poster
    wifi_ssid: str = ""
    wifi_password: str = ""
    wifi_security: Literal["WPA", "WEP", "nopass"] = "WPA"
    wifi_hidden: bool = False
    wifi_show_qr: bool = True
    # Optional host/IP for the guest QR (e.g. a DHCP-reserved IP) instead of the auto-detected one
    guest_host_override: str = ""


class QueueEntry(BaseModel):
    entry_id: str
    song_id: str
    singers: str
    added_at: str
    status: Literal["waiting", "called", "singing"] = "waiting"
    source: Literal["organizer", "guest"] = "organizer"


class RankingEntry(BaseModel):
    id: str
    singers: str
    song_title: str
    song_artist: str | None = None
    score: int
    source: Literal["mic", "manual", "hybrid"] = "manual"
    created_at: str


class RankingSession(BaseModel):
    id: str
    closed_at: str
    venue_name: str = ""
    entries: list[RankingEntry] = Field(default_factory=list)


class PartyState(BaseModel):
    queue: list[QueueEntry] = Field(default_factory=list)
    ranking: list[RankingEntry] = Field(default_factory=list)
    ranking_history: list[RankingSession] = Field(default_factory=list)
    recent_singers: list[str] = Field(default_factory=list)
    venue_name: str = ""
    venue_logo_url: str | None = None


class LiveSyncState(BaseModel):
    tv_mode: Literal["lobby", "calling", "singing", "celebration"] = "lobby"
    audio_output: Literal["organizer", "tv"] = "organizer"
    active_entry_id: str | None = None
    active_song_id: str | None = None
    active_singers: str = ""
    is_playing: bool = False
    anchor_song_time: float = 0.0
    anchor_server_ms: float = 0.0
    guide_volume: float = 0.0
    pitch_semitones: int = 0
    stem_mode: Literal["ai_stem", "instant_dsp"] = "ai_stem"
    show_video_bg: bool = True
    show_pitch_lane: bool = True
    live_mic_score: int = 0
    live_mic_note: str | None = None
    live_mic_rating: str = "silent"
    tv_clients: int = 0
    last_celebration: RankingEntry | None = None
