import React, { useEffect, useRef } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Home, Maximize2 } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import type { TranslationKey } from "../i18n/translations";
import type { CameraPresetKey, CameraStepDir, ProjectionMode } from "../types/fanuc";

interface ViewCubeProps {
  cubeRef: React.RefObject<HTMLDivElement | null>;
  projectionMode: ProjectionMode;
  onSelectPreset: (preset: CameraPresetKey) => void;
  onStepView: (dir: CameraStepDir) => void;
  onDragOrbit: (dx: number, dy: number) => void;
  onFitAll: () => void;
  onToggleProjection: () => void;
}

const CUBE_FACES: { preset: CameraPresetKey; labelKey: TranslationKey; cls: string }[] = [
  { preset: "front", labelKey: "cube.front", cls: "face-front" },
  { preset: "back", labelKey: "cube.back", cls: "face-back" },
  { preset: "right", labelKey: "cube.right", cls: "face-right" },
  { preset: "left", labelKey: "cube.left", cls: "face-left" },
  { preset: "top", labelKey: "cube.top", cls: "face-top" },
  { preset: "bottom", labelKey: "cube.bottom", cls: "face-bottom" },
];

const DRAG_THRESHOLD_PX = 4;

export const ViewCube: React.FC<ViewCubeProps> = ({
  cubeRef,
  projectionMode,
  onSelectPreset,
  onStepView,
  onDragOrbit,
  onFitAll,
  onToggleProjection,
}) => {
  const { t } = useI18n();
  const didDragRef = useRef<boolean>(false);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
    };
  }, []);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    didDragRef.current = false;
    const startX = e.clientX;
    const startY = e.clientY;
    let lastX = startX;
    let lastY = startY;

    const onMove = (ev: PointerEvent) => {
      const totalDist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (totalDist > DRAG_THRESHOLD_PX) {
        didDragRef.current = true;
      }
      if (!didDragRef.current) return;
      const dx = ev.clientX - lastX;
      const dy = ev.clientY - lastY;
      lastX = ev.clientX;
      lastY = ev.clientY;
      onDragOrbit(dx, dy);
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      cleanupDragRef.current = null;
    };

    const onUp = () => {
      cleanup();
    };

    cleanupDragRef.current?.();
    cleanupDragRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <div className="viewcube-widget">
      <div className="viewcube-compass">
        <button
          type="button"
          className="viewcube-arrow arrow-up"
          title={t("cube.stepUp")}
          onClick={() => onStepView("up")}
        >
          <ChevronUp size={13} />
        </button>

        <button
          type="button"
          className="viewcube-arrow arrow-left"
          title={t("cube.stepLeft")}
          onClick={() => onStepView("left")}
        >
          <ChevronLeft size={13} />
        </button>

        <div className="viewcube-stage" onPointerDown={handleStagePointerDown}>
          <div ref={cubeRef} className="viewcube-box">
            {CUBE_FACES.map((face) => (
              <button
                key={face.preset}
                type="button"
                className={`viewcube-face ${face.cls}`}
                onClick={() => {
                  if (didDragRef.current) {
                    didDragRef.current = false;
                    return;
                  }
                  onSelectPreset(face.preset);
                }}
              >
                {t(face.labelKey)}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          className="viewcube-arrow arrow-right"
          title={t("cube.stepRight")}
          onClick={() => onStepView("right")}
        >
          <ChevronRight size={13} />
        </button>

        <button
          type="button"
          className="viewcube-arrow arrow-down"
          title={t("cube.stepDown")}
          onClick={() => onStepView("down")}
        >
          <ChevronDown size={13} />
        </button>
      </div>

      <div className="viewcube-actions">
        <button type="button" className="viewcube-btn" title={t("cube.home")} onClick={() => onSelectPreset("iso")}>
          <Home size={12} />
        </button>
        <button type="button" className="viewcube-btn" title={t("cube.fit")} onClick={onFitAll}>
          <Maximize2 size={12} />
        </button>
        <button
          type="button"
          className="viewcube-btn proj-pill"
          title={t("cube.projTitle")}
          onClick={onToggleProjection}
        >
          {projectionMode === "ortho" ? t("cube.projOrthoShort") : t("cube.projPerspShort")}
        </button>
      </div>
    </div>
  );
};
