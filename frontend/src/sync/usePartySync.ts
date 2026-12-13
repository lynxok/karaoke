import { useCallback, useEffect, useRef, useState } from "react";
import { getPin } from "../auth";
import type { LiveSyncState, PartyState, SongRecord } from "../types/karaoke";

const DEFAULT_PARTY: PartyState = {
  queue: [],
  ranking: [],
  ranking_history: [],
  recent_singers: [],
  venue_name: "",
  venue_logo_url: null,
};
const DEFAULT_LIVE: LiveSyncState = {
  tv_mode: "lobby",
  audio_output: "organizer",
  active_entry_id: null,
  active_song_id: null,
  active_singers: "",
  is_playing: false,
  anchor_song_time: 0,
  anchor_server_ms: 0,
  guide_volume: 0,
  pitch_semitones: 0,
  stem_mode: "ai_stem",
  show_video_bg: true,
  show_pitch_lane: true,
  live_mic_score: 0,
  live_mic_note: null,
  live_mic_rating: "silent",
  tv_clients: 0,
  last_celebration: null,
};

interface LocalClockMsg {
  type: "local_clock";
  songTime: number;
  perfNow: number;
  isPlaying: boolean;
  receivedAt: number;
}

export interface RemoteCommand {
  type: "command";
  action: "play" | "pause" | "seek" | "restart" | "handover";
  time?: number;
  play?: boolean;
}

export function usePartySync(
  role: "organizer" | "tv",
  onCommand?: (cmd: RemoteCommand) => void,
  onSongUpdated?: (song: SongRecord) => void
) {
  const [party, setParty] = useState<PartyState>(DEFAULT_PARTY);
  const [live, setLive] = useState<LiveSyncState>(DEFAULT_LIVE);
  const [wsConnected, setWsConnected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const bcRef = useRef<BroadcastChannel | null>(null);
  const serverOffsetMsRef = useRef<number>(0);
  const lastLocalClockRef = useRef<LocalClockMsg | null>(null);
  const liveRef = useRef<LiveSyncState>(DEFAULT_LIVE);
  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  const onSongUpdatedRef = useRef(onSongUpdated);
  onSongUpdatedRef.current = onSongUpdated;

  useEffect(() => {
    liveRef.current = live;
  }, [live]);

  // Same-PC zero-lag BroadcastChannel
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const bc = new BroadcastChannel("lynx-karaoke-bus");
    bcRef.current = bc;
    bc.onmessage = (ev) => {
      const data = ev.data;
      if (data?.type === "local_clock") {
        lastLocalClockRef.current = { ...data, receivedAt: performance.now() };
      }
    };
    return () => {
      bc.close();
      bcRef.current = null;
    };
  }, []);

  // WebSocket + NTP clock offset sync
  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const pin = getPin();
      const ws = new WebSocket(
        `${proto}//${window.location.host}/ws?role=${role}${pin ? `&pin=${encodeURIComponent(pin)}` : ""}`
      );
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        // 3-sample NTP ping burst
        for (let i = 0; i < 3; i++) {
          window.setTimeout(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "ping", client_ms: Date.now() }));
            }
          }, i * 250);
        }
        pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping", client_ms: Date.now() }));
          }
        }, 12000);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "pong" && typeof msg.client_ms === "number") {
            const now = Date.now();
            const rtt = now - msg.client_ms;
            const estOffset = msg.server_ms + rtt / 2 - now;
            serverOffsetMsRef.current =
              serverOffsetMsRef.current === 0
                ? estOffset
                : serverOffsetMsRef.current * 0.6 + estOffset * 0.4;
          } else if (msg.type === "full_state") {
            if (msg.party) setParty(msg.party);
            if (msg.live) setLive(msg.live);
          } else if (msg.type === "live_sync" && msg.live) {
            setLive(msg.live);
          } else if (msg.type === "song_updated" && msg.song) {
            onSongUpdatedRef.current?.(msg.song as SongRecord);
          } else if (msg.type === "command") {
            onCommandRef.current?.(msg as RemoteCommand);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (pingTimer) window.clearInterval(pingTimer);
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (pingTimer) window.clearInterval(pingTimer);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [role]);

  const broadcastClock = useCallback(
    (payload: {
      is_playing: boolean;
      song_time: number;
      guide_volume?: number;
      pitch_semitones?: number;
      stem_mode?: "ai_stem" | "instant_dsp";
      show_video_bg?: boolean;
      show_pitch_lane?: boolean;
      live_mic_score?: number;
      live_mic_note?: string | null;
      live_mic_rating?: string;
    }) => {
      bcRef.current?.postMessage({
        type: "local_clock",
        songTime: payload.song_time,
        perfNow: performance.now(),
        isPlaying: payload.is_playing,
      });

      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "sync_clock", ...payload }));
      }
    },
    []
  );

  const sendCommand = useCallback((cmd: Omit<RemoteCommand, "type">) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "command", ...cmd }));
    }
  }, []);

  const computeSyncedTime = useCallback((): number => {
    const bc = lastLocalClockRef.current;
    if (bc && performance.now() - bc.receivedAt < 1500) {
      return bc.isPlaying
        ? bc.songTime + Math.max(0, (performance.now() - bc.receivedAt) / 1000)
        : bc.songTime;
    }

    const cur = liveRef.current;
    if (!cur.is_playing || cur.anchor_server_ms <= 0) {
      return cur.anchor_song_time;
    }
    const serverNow = Date.now() + serverOffsetMsRef.current;
    const elapsed = Math.max(0, (serverNow - cur.anchor_server_ms) / 1000);
    return cur.anchor_song_time + elapsed;
  }, []);

  const applyPartyResponse = useCallback(
    (data: { party?: PartyState; live?: LiveSyncState }) => {
      if (data.party) setParty(data.party);
      if (data.live) setLive(data.live);
    },
    []
  );

  return {
    party,
    live,
    wsConnected,
    broadcastClock,
    sendCommand,
    computeSyncedTime,
    applyPartyResponse,
  };
}
