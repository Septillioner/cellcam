import React, { useRef } from "react";
import { Pause, Play, Repeat, RotateCcw, SkipBack, SkipForward } from "lucide-react";
import { SIM_CONSTANTS } from "../config/constants";
import { useI18n } from "../i18n/I18nContext";
import type { CamStore } from "../store/useCamStore";

interface PlaybackBarProps {
  store: CamStore;
}

export const PlaybackBar: React.FC<PlaybackBarProps> = ({ store }) => {
  const { t } = useI18n();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef<boolean>(false);

  const total = store.trajectory.totalDuration;
  const progressPct = total > 0 ? Math.max(0, Math.min(100, (store.currentTime / total) * 100)) : 0;

  const seekFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el || total <= 0) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    store.seekTime(ratio * total);
  };

  return (
    <div className="cam-playback">
      <div className="playback-transport">
        <button type="button" className="pb-btn" title={t("playback.reset")} onClick={() => store.seekTime(0)}>
          <RotateCcw size={13} />
        </button>

        <button type="button" className="pb-btn" title={t("playback.prev")} onClick={() => store.stepLine(-1)}>
          <SkipBack size={13} />
        </button>

        <button
          type="button"
          className={`pb-btn primary ${store.playing ? "is-playing" : ""}`}
          title={store.playing ? t("playback.pauseTitle") : t("playback.playTitle")}
          onClick={store.togglePlayback}
        >
          {store.playing ? <Pause size={13} /> : <Play size={13} />}
          <span>{store.playing ? t("playback.pause") : t("playback.play")}</span>
        </button>

        <button type="button" className="pb-btn" title={t("playback.next")} onClick={() => store.stepLine(1)}>
          <SkipForward size={13} />
        </button>

        <button
          type="button"
          className={`pb-btn ${store.loopPlayback ? "active" : ""}`}
          title={t("playback.loop")}
          onClick={() => store.setLoopPlayback(!store.loopPlayback)}
        >
          <Repeat size={13} />
        </button>
      </div>

      <div
        ref={trackRef}
        className="timeline-track"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          draggingRef.current = true;
          seekFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          seekFromClientX(e.clientX);
        }}
        onPointerUp={(e) => {
          if (draggingRef.current) {
            draggingRef.current = false;
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
      >
        {total > 0 &&
          store.trajectory.segments.map((seg, idx) => {
            const leftPct = (seg.startTime / total) * 100;
            const widthPct = (seg.duration / total) * 100;
            return (
              <React.Fragment key={`${seg.line.lineNumber}-${idx}`}>
                {(seg.motionType ? seg.motionType !== "rapid" : seg.weldOn) && (
                  <div
                    className="timeline-weld-band"
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  />
                )}
                {idx > 0 && <div className="timeline-tick" style={{ left: `${leftPct}%` }} />}
              </React.Fragment>
            );
          })}

        <div className="timeline-progress" style={{ width: `${progressPct}%` }} />
        <div className="timeline-playhead" style={{ left: `${progressPct}%` }} />
      </div>

      <span className="playback-timecode">
        {store.currentTime.toFixed(1)} / {total.toFixed(1)} {t("unit.sec")}
      </span>

      <select
        className="playback-speed"
        value={store.playbackRate}
        onChange={(e) => store.setPlaybackRate(Number(e.target.value) || 1)}
      >
        {SIM_CONSTANTS.PLAYBACK_SPEEDS.map((spd) => (
          <option key={spd} value={spd}>
            {spd}x
          </option>
        ))}
      </select>
    </div>
  );
};
