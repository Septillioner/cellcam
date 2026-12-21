import React, { useEffect, useRef, useState } from "react";
import { Activity, Box, Compass, Eye, EyeOff, Plus, RefreshCw, Sliders, Target, Trash2, Upload, Wrench } from "lucide-react";
import { getWeldPointIdSet } from "../core/trajectory";
import { computeTorchAnglesForDatum } from "../core/weldGeometry";
import { useI18n } from "../i18n/I18nContext";
import type { CamStore } from "../store/useCamStore";
import type { MotionType, TermType, ToolFrameMode, ToolScope, VirtualCenterMode, WeldAction } from "../types/fanuc";

interface InspectorPanelProps {
  store: CamStore;
}

const AXIS_LABELS: { key: "x" | "y" | "z" | "w" | "p" | "r"; label: string; unit: string }[] = [
  { key: "x", label: "X", unit: "mm" },
  { key: "y", label: "Y", unit: "mm" },
  { key: "z", label: "Z", unit: "mm" },
  { key: "w", label: "W", unit: "deg" },
  { key: "p", label: "P", unit: "deg" },
  { key: "r", label: "R", unit: "deg" },
];

const OFFSET_FIELDS: { key: "dx" | "dy" | "dz" | "dw" | "dp" | "dr"; label: string; unit: string }[] = [
  { key: "dx", label: "dX", unit: "mm" },
  { key: "dy", label: "dY", unit: "mm" },
  { key: "dz", label: "dZ", unit: "mm" },
  { key: "dw", label: "dW", unit: "deg" },
  { key: "dp", label: "dP", unit: "deg" },
  { key: "dr", label: "dR", unit: "deg" },
];

export const InspectorPanel: React.FC<InspectorPanelProps> = ({ store }) => {
  const { t } = useI18n();
  const wpFileRef = useRef<HTMLInputElement | null>(null);
  const [profileNameInput, setProfileNameInput] = useState<string>("");
  const [manualOpen, setManualOpen] = useState<boolean>(false);
  const [manualName, setManualName] = useState<string>("");
  const [manualCenterMode, setManualCenterMode] = useState<VirtualCenterMode>("auto");
  const [manualPoints, setManualPoints] = useState<Record<number, boolean>>({});
  const [workAngleDeg, setWorkAngleDeg] = useState<number>(0);
  const [travelAngleDeg, setTravelAngleDeg] = useState<number>(0);
  const [rollDeg, setRollDeg] = useState<number>(0);

  useEffect(() => {
    const found = store.toolProfiles.find((p) => p.id === store.selectedProfileId);
    if (found) setProfileNameInput(found.name);
  }, [store.selectedProfileId, store.toolProfiles]);

  const prog = store.activeProgram;
  const activeLine = prog?.lines.find((l) => l.lineNumber === store.activeLineNumber) ?? null;
  const activePos =
    store.selectedPosId && prog ? prog.positions[String(store.selectedPosId)] : null;
  const cartPos = activePos?.kind === "cartesian" ? activePos : null;
  const weldSet = getWeldPointIdSet(prog);
  const allPosIds = prog
    ? Object.keys(prog.positions)
        .map((k) => Number(k))
        .sort((a, b) => a - b)
    : [];
  const cartesianPosIds = allPosIds.filter((id) => prog?.positions[String(id)]?.kind === "cartesian");

  const selectedEval =
    store.evaluatedDatums.find((e) => e.datum.id === store.selectedDatumId) ??
    store.evaluatedDatums[0] ??
    null;

  const selectedManualIds = cartesianPosIds.filter((id) => manualPoints[id]);
  const previewWpr =
    selectedEval && selectedEval.valid && cartPos
      ? computeTorchAnglesForDatum(cartPos, selectedEval, { workAngleDeg, travelAngleDeg, rollDeg })
      : null;

  const handleOpenManual = () => {
    if (!manualOpen) {
      const init: Record<number, boolean> = {};
      for (const id of weldSet) init[id] = true;
      setManualPoints(init);
      setManualName(`${t("datum.manualPrefix")} ${store.virtualDatums.length + 1}`);
    }
    setManualOpen(!manualOpen);
  };

  const handleCreateManual = () => {
    if (selectedManualIds.length === 0) return;
    store.createManualDatum(manualName, selectedManualIds, manualCenterMode);
    setManualOpen(false);
  };

  return (
    <aside className="cam-panel-right">
      <div className="panel-header">
        <span>{t("inspector.title")}</span>
        <span className="mono-muted">{t("inspector.ops", { count: store.dirtyCount })}</span>
      </div>

      <div className="inspector-tabs">
        {(store.fanucEnabled || store.cncEnabled) && (
        <button
          type="button"
          className={`tab-btn ${store.inspectorTab === "edit" ? "active" : ""}`}
          onClick={() => store.setInspectorTab("edit")}
        >
          <Sliders size={11} />
          <span>{t("tab.edit")}</span>
        </button>
        )}
        {store.weldingEnabled && (
        <button
          type="button"
          className={`tab-btn ${store.inspectorTab === "datum" ? "active" : ""}`}
          onClick={() => store.setInspectorTab("datum")}
        >
          <Compass size={11} />
          <span>{t("tab.datum")}</span>
        </button>
        )}
        <button
          type="button"
          className={`tab-btn ${store.inspectorTab === "workpiece" ? "active" : ""}`}
          onClick={() => store.setInspectorTab("workpiece")}
        >
          <Box size={11} />
          <span>{t("tab.workpiece")}</span>
        </button>
        {store.weldingEnabled && (
        <button
          type="button"
          className={`tab-btn ${store.inspectorTab === "analysis" ? "active" : ""}`}
          onClick={() => store.setInspectorTab("analysis")}
        >
          <Activity size={11} />
          <span>{t("tab.analysis")}</span>
        </button>
        )}
        {store.weldingEnabled && (
        <button
          type="button"
          className={`tab-btn ${store.inspectorTab === "tool" ? "active" : ""}`}
          onClick={() => store.setInspectorTab("tool")}
        >
          <Wrench size={11} />
          <span>{t("tab.tool")}</span>
        </button>
        )}
      </div>

      <div className="inspector-body">
        {store.cncEnabled && store.inspectorTab === "edit" && (
          <>
            <section className="prop-section">
              <div className="prop-section-header">
                <span>{t("edit.lineTitle", { num: store.activeLineNumber })}</span>
                <span className="mono-muted">{store.gcodeProgram?.lines.find((line) => line.lineNumber === store.activeLineNumber)?.kind ?? "-"}</span>
              </div>
              <div className="prop-grid">
                <div className="prop-row">
                  <span className="prop-label">{t("edit.gcodeText")}</span>
                  <div className="prop-input-wrap">
                    <input
                      type="text"
                      value={store.gcodeProgram?.lines.find((line) => line.lineNumber === store.activeLineNumber)?.text ?? ""}
                      onChange={(e) => store.updateLine(store.activeLineNumber, { text: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            </section>
            {(() => {
              const line = store.gcodeProgram?.lines.find((item) => item.lineNumber === store.activeLineNumber);
              const motion = line?.motion;
              if (!motion) {
                return <div className="prop-empty">{t("edit.noMotion")}</div>;
              }
              return (
                <section className="prop-section">
                  <div className="prop-section-header">
                    <span>{motion.code}</span>
                    <span className="mono-muted">{t("edit.feed")}</span>
                  </div>
                  <div className="prop-grid">
                    {(["x", "y", "z"] as const).map((axis) => (
                      <div key={axis} className="prop-row">
                        <span className="prop-label">{axis.toUpperCase()}</span>
                        <div className="prop-input-wrap">
                          <input
                            type="number"
                            step={0.1}
                            value={Number(motion[axis].toFixed(3))}
                            onChange={(e) => {
                              const value = parseFloat(e.target.value);
                              if (Number.isFinite(value)) store.updateGcodePose(line.lineNumber, { [axis]: value });
                            }}
                          />
                          <span className="prop-unit">mm</span>
                        </div>
                      </div>
                    ))}
                    <div className="prop-row">
                      <span className="prop-label">{t("edit.feed")}</span>
                      <div className="prop-input-wrap">
                        <input
                          type="number"
                          min={0}
                          step={1}
                          disabled={motion.code === "G0"}
                          value={Number(motion.feedMmPerMin.toFixed(1))}
                          onChange={(e) => {
                            const value = parseFloat(e.target.value);
                            if (Number.isFinite(value)) store.updateGcodePose(line.lineNumber, { feed: Math.max(0, value) });
                          }}
                        />
                        <span className="prop-unit">mm/min</span>
                      </div>
                    </div>
                  </div>
                </section>
              );
            })()}
          </>
        )}

        {store.fanucEnabled && store.inspectorTab === "edit" && (
          <>
            <section className="prop-section">
              <div className="prop-section-header">
                <span>{t("edit.lineTitle", { num: activeLine ? activeLine.lineNumber : "-" })}</span>
                <span className="mono-muted">{activeLine?.kind ?? "-"}</span>
              </div>

              {activeLine?.kind === "motion" && (
                <div className="prop-grid">
                  <div className="prop-row">
                    <span className="prop-label">{t("edit.motionType")}</span>
                    <div className="prop-input-wrap">
                      <select
                        value={activeLine.motionType ?? "J"}
                        onChange={(e) => store.updateLine(activeLine.lineNumber, { motionType: e.target.value as MotionType })}
                      >
                        <option value="J">J</option>
                        <option value="L">L</option>
                        <option value="A">A</option>
                        <option value="C">C</option>
                      </select>
                    </div>
                  </div>

                  <div className="prop-row">
                    <span className="prop-label">{t("edit.targetPoint")}</span>
                    <div className="prop-input-wrap">
                      <select
                        value={activeLine.posIndex ?? 1}
                        onChange={(e) => {
                          const pid = Number(e.target.value);
                          store.updateLine(activeLine.lineNumber, { posType: "P", posIndex: pid });
                          store.setSelectedPosId(pid);
                        }}
                      >
                        {allPosIds.map((pid) => (
                          <option key={pid} value={pid}>
                            P[{pid}]
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="prop-row">
                    <span className="prop-label">{t("edit.speed")}</span>
                    <div className="prop-input-wrap">
                      <input
                        type="number"
                        min={0}
                        disabled={activeLine.speedUnit === "WELD_SPEED"}
                        value={activeLine.speed ?? 0}
                        onChange={(e) =>
                          store.updateLine(activeLine.lineNumber, { speed: Math.max(0, Number(e.target.value) || 0) })
                        }
                      />
                    </div>
                  </div>

                  <div className="prop-row">
                    <span className="prop-label">{t("edit.speedUnit")}</span>
                    <div className="prop-input-wrap">
                      <select
                        value={activeLine.speedUnit ?? "%"}
                        onChange={(e) => {
                          const unit = e.target.value;
                          store.updateLine(activeLine.lineNumber, {
                            speedUnit: unit,
                            speed: unit === "WELD_SPEED" ? 0 : activeLine.speed || 100,
                          });
                        }}
                      >
                        <option value="%">%</option>
                        <option value="mm/sec">mm/sec</option>
                        <option value="cm/min">cm/min</option>
                        <option value="WELD_SPEED">WELD_SPEED</option>
                      </select>
                    </div>
                  </div>

                  <div className="prop-row">
                    <span className="prop-label">{t("edit.termination")}</span>
                    <div className="prop-input-wrap">
                      <select
                        value={activeLine.termType ?? "FINE"}
                        onChange={(e) => {
                          const tt = e.target.value as TermType;
                          store.updateLine(activeLine.lineNumber, {
                            termType: tt,
                            termValue: tt === "CNT" ? activeLine.termValue || 100 : 0,
                          });
                        }}
                      >
                        <option value="FINE">FINE</option>
                        <option value="CNT">CNT</option>
                      </select>
                    </div>
                  </div>

                  <div className="prop-row">
                    <span className="prop-label">{t("edit.cntValue")}</span>
                    <div className="prop-input-wrap">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        disabled={activeLine.termType !== "CNT"}
                        value={activeLine.termValue ?? 0}
                        onChange={(e) =>
                          store.updateLine(activeLine.lineNumber, {
                            termValue: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                          })
                        }
                      />
                    </div>
                  </div>

                  <div className="prop-row">
                    <span className="prop-label">{t("edit.weld")}</span>
                    <div className="prop-input-wrap">
                      <select
                        value={activeLine.weldAction ?? ""}
                        onChange={(e) => {
                          const val = (e.target.value || null) as WeldAction;
                          store.updateLine(activeLine.lineNumber, {
                            weldAction: val,
                            weldParams: val ? activeLine.weldParams ?? [1, 4] : null,
                          });
                        }}
                      >
                        <option value="">{t("edit.weldNone")}</option>
                        <option value="start">Weld Start</option>
                        <option value="end">Weld End</option>
                      </select>
                    </div>
                  </div>

                  {activeLine.weldAction && (
                    <div className="prop-row">
                      <span className="prop-label">{t("edit.weldProcCond")}</span>
                      <div className="prop-input-pair">
                        <input
                          type="number"
                          min={0}
                          value={activeLine.weldParams?.[0] ?? 1}
                          onChange={(e) =>
                            store.updateLine(activeLine.lineNumber, {
                              weldParams: [Number(e.target.value) || 0, activeLine.weldParams?.[1] ?? 1],
                            })
                          }
                        />
                        <input
                          type="number"
                          min={0}
                          value={activeLine.weldParams?.[1] ?? 1}
                          onChange={(e) =>
                            store.updateLine(activeLine.lineNumber, {
                              weldParams: [activeLine.weldParams?.[0] ?? 1, Number(e.target.value) || 0],
                            })
                          }
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {activeLine?.kind === "remark" && (
                <div className="prop-grid">
                  <div className="prop-row">
                    <span className="prop-label">{t("edit.remarkText")}</span>
                    <div className="prop-input-wrap">
                      <input
                        type="text"
                        value={activeLine.remarkText ?? ""}
                        onChange={(e) => store.updateLine(activeLine.lineNumber, { remarkText: e.target.value })}
                      />
                    </div>
                  </div>
                </div>
              )}

              {activeLine?.kind === "call" && (
                <div className="prop-grid">
                  <div className="prop-row">
                    <span className="prop-label">{t("edit.callTarget")}</span>
                    <div className="prop-input-wrap">
                      <input
                        type="text"
                        value={activeLine.callTarget ?? ""}
                        onChange={(e) => store.updateLine(activeLine.lineNumber, { callTarget: e.target.value })}
                      />
                    </div>
                  </div>
                </div>
              )}

              {activeLine?.kind === "wait" && activeLine.waitSec !== undefined && (
                <div className="prop-grid">
                  <div className="prop-row">
                    <span className="prop-label">{t("edit.waitTime")}</span>
                    <div className="prop-input-wrap">
                      <input
                        type="number"
                        step={0.1}
                        min={0}
                        value={activeLine.waitSec}
                        onChange={(e) =>
                          store.updateLine(activeLine.lineNumber, { waitSec: Math.max(0, Number(e.target.value) || 0) })
                        }
                      />
                      <span className="prop-unit">{t("unit.sec")}</span>
                    </div>
                  </div>
                </div>
              )}
            </section>

            <section className="prop-section">
              <div className="prop-section-header">
                <span>{t("edit.pointTitle", { label: cartPos ? `P[${cartPos.id}]` : "-" })}</span>
                <button
                  type="button"
                  className="mini-btn"
                  disabled={!prog}
                  onClick={() => store.addOrClonePosition(store.selectedPosId)}
                >
                  <Plus size={11} />
                  <span>{t("edit.clone")}</span>
                </button>
              </div>

              {cartPos ? (
                <div className="prop-grid">
                  {AXIS_LABELS.map(({ key, label, unit }) => (
                    <div key={key} className="prop-row">
                      <span className="prop-label">{label}</span>
                      <div className="prop-input-wrap">
                        <input
                          type="number"
                          step={0.1}
                          value={Number(cartPos[key].toFixed(3))}
                          onChange={(e) => {
                            const v = parseFloat(e.target.value);
                            if (Number.isFinite(v)) store.updatePosition(cartPos.id, { [key]: v });
                          }}
                        />
                        <span className="prop-unit">{unit}</span>
                      </div>
                    </div>
                  ))}

                  <div className="prop-row">
                    <span className="prop-label">{t("edit.turn")}</span>
                    <div className="prop-input-triple">
                      {[0, 1, 2].map((idx) => (
                        <input
                          key={idx}
                          type="number"
                          step={1}
                          value={cartPos.turns[idx]}
                          onChange={(e) => {
                            const next: [number, number, number] = [...cartPos.turns] as [number, number, number];
                            next[idx] = parseInt(e.target.value, 10) || 0;
                            store.updatePosition(cartPos.id, { turns: next });
                          }}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="prop-empty">{t("edit.noCartesian")}</div>
              )}
            </section>
          </>
        )}

        {store.inspectorTab === "datum" && (
          <>
            <section className="prop-section">
              <div className="prop-section-header">
                <span>{t("datum.sectionTitle")}</span>
                <div className="datum-header-btns">
                  <button
                    type="button"
                    className="mini-btn"
                    title={t("datum.autoTitle")}
                    disabled={!prog}
                    onClick={store.regenerateAutoDatums}
                  >
                    <RefreshCw size={11} />
                    <span>{t("datum.autoBtn")}</span>
                  </button>
                  <button
                    type="button"
                    className="mini-btn"
                    disabled={!prog}
                    onClick={handleOpenManual}
                  >
                    <Plus size={11} />
                    <span>{t("datum.manualBtn")}</span>
                  </button>
                </div>
              </div>

              {manualOpen && (
                <div className="datum-create-box">
                  <div className="prop-grid">
                    <div className="prop-row">
                      <span className="prop-label">{t("datum.name")}</span>
                      <div className="prop-input-wrap">
                        <input
                          type="text"
                          value={manualName}
                          onChange={(e) => setManualName(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="prop-row">
                      <span className="prop-label">{t("datum.centerMode")}</span>
                      <div className="prop-input-wrap">
                        <select
                          value={manualCenterMode}
                          onChange={(e) => setManualCenterMode(e.target.value as VirtualCenterMode)}
                        >
                          <option value="auto">{t("datum.modeAuto")}</option>
                          <option value="circle">{t("datum.modeCircle")}</option>
                          <option value="centroid">{t("datum.modeCentroid")}</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="datum-quick-row">
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => {
                        const next: Record<number, boolean> = {};
                        for (const id of weldSet) next[id] = true;
                        setManualPoints(next);
                      }}
                    >
                      {t("datum.weldPointsBtn")}
                    </button>
                    <span className="mono-muted">{t("datum.pointCount", { count: selectedManualIds.length })}</span>
                  </div>

                  <div className="point-chips">
                    {cartesianPosIds.map((pid) => (
                      <label key={pid} className={`point-chip ${weldSet.has(pid) ? "weld" : ""}`}>
                        <input
                          type="checkbox"
                          checked={Boolean(manualPoints[pid])}
                          onChange={(e) =>
                            setManualPoints((prev) => ({ ...prev, [pid]: e.target.checked }))
                          }
                        />
                        <span>P[{pid}]</span>
                      </label>
                    ))}
                  </div>

                  <div className="prop-actions">
                    <button type="button" className="prop-btn" onClick={() => setManualOpen(false)}>
                      {t("datum.cancel")}
                    </button>
                    <button
                      type="button"
                      className="prop-btn primary"
                      disabled={selectedManualIds.length === 0}
                      onClick={handleCreateManual}
                    >
                      {t("datum.create")}
                    </button>
                  </div>
                </div>
              )}

              {store.evaluatedDatums.length === 0 ? (
                <div className="prop-empty">{t("datum.empty")}</div>
              ) : (
                <div className="datum-list">
                  {store.evaluatedDatums.map((ev) => {
                    const isSel = selectedEval?.datum.id === ev.datum.id;
                    return (
                      <div
                        key={ev.datum.id}
                        className={`datum-item ${isSel ? "active" : ""}`}
                        onClick={() => store.setSelectedDatumId(ev.datum.id)}
                      >
                        <button
                          type="button"
                          className="datum-vis-btn"
                          title={ev.datum.visible ? t("datum.showHideHide") : t("datum.showHideShow")}
                          onClick={(e) => {
                            e.stopPropagation();
                            store.updateDatum(ev.datum.id, { visible: !ev.datum.visible });
                          }}
                        >
                          {ev.datum.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                        </button>
                        <span className="datum-color-dot" style={{ background: ev.datum.color }} />
                        <span className="datum-name">{ev.datum.name}</span>
                        <span className="datum-badge">
                          {ev.fitKind === "circle" ? t("datum.fitCircle") : t("datum.fitCentroid")}
                        </span>
                        <button
                          type="button"
                          className="datum-del-btn"
                          title={t("datum.delete")}
                          onClick={(e) => {
                            e.stopPropagation();
                            store.deleteDatum(ev.datum.id);
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {selectedEval && (
              <>
                <section className="prop-section">
                  <div className="prop-section-header">
                    <span>{t("datum.selectedTitle", { name: selectedEval.datum.name })}</span>
                  </div>

                  <div className="prop-actions">
                    <button
                      type="button"
                      className="prop-btn"
                      disabled={!selectedEval.valid}
                      onClick={() => store.focusDatumPlane(selectedEval.datum.id)}
                    >
                      {t("datum.alignNormal")}
                    </button>
                    <button
                      type="button"
                      className="prop-btn primary"
                      title={t("datum.centerWeldTitle")}
                      disabled={!selectedEval.valid || store.busy}
                      onClick={() => void store.centerWeldToOrigin(selectedEval.datum.id)}
                    >
                      <Target size={12} />
                      <span>{t("datum.centerWeld")}</span>
                    </button>
                  </div>

                  <div className="prop-checks">
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={selectedEval.datum.showPlane}
                        onChange={(e) => store.updateDatum(selectedEval.datum.id, { showPlane: e.target.checked })}
                      />
                      <span>{t("datum.chkPlane")}</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={selectedEval.datum.showCenter}
                        onChange={(e) => store.updateDatum(selectedEval.datum.id, { showCenter: e.target.checked })}
                      />
                      <span>{t("datum.chkCenter")}</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={selectedEval.datum.showCircle}
                        onChange={(e) => store.updateDatum(selectedEval.datum.id, { showCircle: e.target.checked })}
                      />
                      <span>{t("datum.chkCircle")}</span>
                    </label>
                  </div>

                  <div className="prop-grid">
                    <div className="prop-row">
                      <span className="prop-label">{t("datum.centerMode")}</span>
                      <div className="prop-input-wrap">
                        <select
                          value={selectedEval.datum.centerMode}
                          onChange={(e) =>
                            store.updateDatum(selectedEval.datum.id, {
                              centerMode: e.target.value as VirtualCenterMode,
                            })
                          }
                        >
                          <option value="auto">{t("datum.modeAuto")}</option>
                          <option value="circle">{t("datum.modeCircle")}</option>
                          <option value="centroid">{t("datum.modeCentroid")}</option>
                        </select>
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">{t("datum.planeScale")}</span>
                      <div className="prop-input-wrap">
                        <input
                          type="number"
                          step={0.1}
                          min={0.8}
                          max={4.0}
                          value={selectedEval.datum.planeScale}
                          onChange={(e) =>
                            store.updateDatum(selectedEval.datum.id, {
                              planeScale: Math.max(0.8, Math.min(4.0, Number(e.target.value) || 1.8)),
                            })
                          }
                        />
                        <span className="prop-unit">x</span>
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">{t("datum.centerXYZ")}</span>
                      <span className="prop-readonly mono">
                        {selectedEval.valid
                          ? `${selectedEval.center.x.toFixed(2)}, ${selectedEval.center.y.toFixed(2)}, ${selectedEval.center.z.toFixed(2)}`
                          : "-"}
                      </span>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">{t("datum.normalVec")}</span>
                      <span className="prop-readonly mono">
                        {selectedEval.valid
                          ? `${selectedEval.normal.x.toFixed(3)}, ${selectedEval.normal.y.toFixed(3)}, ${selectedEval.normal.z.toFixed(3)}`
                          : "-"}
                      </span>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">{t("datum.tiltAngle")}</span>
                      <span className="prop-readonly mono">
                        {selectedEval.valid ? `${selectedEval.tiltDeg.toFixed(2)} deg` : "-"}
                      </span>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">{t("datum.radiusDiam")}</span>
                      <span className="prop-readonly mono">
                        {selectedEval.radiusMm !== null && selectedEval.diameterMm !== null
                          ? `R ${selectedEval.radiusMm.toFixed(2)} / D ${selectedEval.diameterMm.toFixed(2)} mm`
                          : "-"}
                      </span>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">{t("datum.planeDev")}</span>
                      <span className="prop-readonly mono">
                        {selectedEval.valid
                          ? `${selectedEval.planeMaxDevMm.toFixed(3)} / ${selectedEval.planeRmsMm.toFixed(3)} mm`
                          : "-"}
                      </span>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">{t("datum.radialDev")}</span>
                      <span className="prop-readonly mono">
                        {selectedEval.radialMaxDevMm !== null && selectedEval.radialRmsMm !== null
                          ? `${selectedEval.radialMaxDevMm.toFixed(3)} / ${selectedEval.radialRmsMm.toFixed(3)} mm`
                          : "-"}
                      </span>
                    </div>
                  </div>
                </section>

                <section className="prop-section">
                  <div className="prop-section-header">
                    <span>{t("datum.deviationsTitle")}</span>
                    <span className="mono-muted">{selectedEval.deviations.length}</span>
                  </div>

                  {selectedEval.deviations.length === 0 ? (
                    <div className="prop-empty">{t("datum.noPoints")}</div>
                  ) : (
                  <div className="dev-table">
                      <div className="dev-head">
                        <span>{t("datum.colPoint")}</span>
                        <span>{t("datum.colPlaneMm")}</span>
                        <span>{t("datum.colRadialMm")}</span>
                      </div>
                      {selectedEval.deviations.map((dev) => (
                        <button
                          key={dev.posId}
                          type="button"
                          className={`dev-row ${store.selectedPosId === dev.posId ? "active" : ""}`}
                          onClick={() => store.setSelectedPosId(dev.posId)}
                        >
                          <span>P[{dev.posId}]</span>
                          <span>{dev.planeDevMm >= 0 ? `+${dev.planeDevMm.toFixed(3)}` : dev.planeDevMm.toFixed(3)}</span>
                          <span>
                            {dev.radialDevMm !== null
                              ? dev.radialDevMm >= 0
                                ? `+${dev.radialDevMm.toFixed(3)}`
                                : dev.radialDevMm.toFixed(3)
                              : "-"}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                <section className="prop-section">
                  <div className="prop-section-header">
                    <span>{t("datum.orientTitle")}</span>
                  </div>

                  <div className="datum-preset-row">
                    <button type="button" className="mini-btn" onClick={() => setWorkAngleDeg(0)}>
                      {t("datum.presetPerp")}
                    </button>
                    <button type="button" className="mini-btn" onClick={() => setWorkAngleDeg(45)}>
                      {t("datum.presetFillet")}
                    </button>
                    <button type="button" className="mini-btn" onClick={() => setWorkAngleDeg(90)}>
                      {t("datum.presetRadial")}
                    </button>
                  </div>

                  <div className="prop-grid">
                    <div className="prop-row">
                      <span className="prop-label">{t("datum.workAngle")}</span>
                      <div className="prop-input-wrap">
                        <input
                          type="number"
                          step={1}
                          min={-90}
                          max={90}
                          value={workAngleDeg}
                          onChange={(e) =>
                            setWorkAngleDeg(Math.max(-90, Math.min(90, parseFloat(e.target.value) || 0)))
                          }
                        />
                        <span className="prop-unit">deg</span>
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">{t("datum.travelAngle")}</span>
                      <div className="prop-input-wrap">
                        <input
                          type="number"
                          step={1}
                          min={-60}
                          max={60}
                          value={travelAngleDeg}
                          onChange={(e) =>
                            setTravelAngleDeg(Math.max(-60, Math.min(60, parseFloat(e.target.value) || 0)))
                          }
                        />
                        <span className="prop-unit">deg</span>
                      </div>
                    </div>

                    <div className="prop-row">
                      <span className="prop-label">{t("datum.rollAngle")}</span>
                      <div className="prop-input-wrap">
                        <input
                          type="number"
                          step={1}
                          min={-180}
                          max={180}
                          value={rollDeg}
                          onChange={(e) =>
                            setRollDeg(Math.max(-180, Math.min(180, parseFloat(e.target.value) || 0)))
                          }
                        />
                        <span className="prop-unit">deg</span>
                      </div>
                    </div>

                    {previewWpr && cartPos && (
                      <div className="prop-row">
                        <span className="prop-label">{t("datum.previewWpr", { label: `P[${cartPos.id}]` })}</span>
                        <span className="prop-readonly mono">
                          {previewWpr.w.toFixed(2)}, {previewWpr.p.toFixed(2)}, {previewWpr.r.toFixed(2)}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="prop-actions">
                    <button
                      type="button"
                      className="prop-btn"
                      disabled={!selectedEval.valid || !cartPos}
                      onClick={() =>
                        store.applyDatumOrientation(selectedEval.datum.id, "selected", {
                          workAngleDeg,
                          travelAngleDeg,
                          rollDeg,
                        })
                      }
                    >
                      {t("datum.applySelected")}
                    </button>
                    <button
                      type="button"
                      className="prop-btn primary"
                      disabled={!selectedEval.valid}
                      onClick={() =>
                        store.applyDatumOrientation(selectedEval.datum.id, "all", {
                          workAngleDeg,
                          travelAngleDeg,
                          rollDeg,
                        })
                      }
                    >
                      {t("datum.applyAll")}
                    </button>
                  </div>
                </section>
              </>
            )}
          </>
        )}

        {store.inspectorTab === "workpiece" && (
          <section className="prop-section">
            <div className="prop-section-header">
              <span>{t("wp.title")}</span>
            </div>

            <div className="prop-actions">
              <button
                type="button"
                className="prop-btn"
                onClick={() => {
                  if (store.desktopMode) void store.loadWorkpieceViaDialog();
                  else wpFileRef.current?.click();
                }}
              >
                <Upload size={13} />
                <span>{t("wp.loadModel")}</span>
              </button>
              {store.workpieceConfig && (
                <button type="button" className="prop-btn" onClick={store.clearWorkpiece}>
                  <Trash2 size={13} />
                  <span>{t("wp.remove")}</span>
                </button>
              )}
              <input
                ref={wpFileRef}
                type="file"
                accept=".stl,.STL,.obj,.OBJ"
                className="hidden-input"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) store.loadWorkpieceFile(file);
                  e.target.value = "";
                }}
              />
            </div>

            {store.workpieceConfig ? (
              <div className="prop-grid">
                <div className="prop-file-name">{store.workpieceConfig.filename}</div>
                {(["x", "y", "z", "rx", "ry", "rz"] as const).map((field) => (
                  <div key={field} className="prop-row">
                    <span className="prop-label">{field.toUpperCase()}</span>
                    <div className="prop-input-wrap">
                      <input
                        type="number"
                        step={1}
                        value={store.workpieceConfig![field]}
                        onChange={(e) => store.updateWorkpieceConfig({ [field]: Number(e.target.value) || 0 })}
                      />
                      <span className="prop-unit">{field.startsWith("r") ? "deg" : "mm"}</span>
                    </div>
                  </div>
                ))}

                <div className="prop-row">
                  <span className="prop-label">{t("wp.scale")}</span>
                  <div className="prop-input-wrap">
                    <input
                      type="number"
                      step={0.1}
                      min={0.01}
                      value={store.workpieceConfig.scale}
                      onChange={(e) =>
                        store.updateWorkpieceConfig({ scale: Math.max(0.01, Number(e.target.value) || 1) })
                      }
                    />
                  </div>
                </div>

                <div className="prop-row">
                  <span className="prop-label">{t("wp.opacity")}</span>
                  <div className="prop-input-wrap">
                    <input
                      type="number"
                      step={0.05}
                      min={0.05}
                      max={1}
                      value={store.workpieceConfig.opacity}
                      onChange={(e) =>
                        store.updateWorkpieceConfig({
                          opacity: Math.max(0.05, Math.min(1, Number(e.target.value) || 0.7)),
                        })
                      }
                    />
                  </div>
                </div>

                <div className="prop-checks">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={store.workpieceConfig.wireframe}
                      onChange={(e) => store.updateWorkpieceConfig({ wireframe: e.target.checked })}
                    />
                    <span>{t("wp.wireframe")}</span>
                  </label>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={store.workpieceConfig.visible}
                      onChange={(e) => store.updateWorkpieceConfig({ visible: e.target.checked })}
                    />
                    <span>{t("wp.visible")}</span>
                  </label>
                </div>
              </div>
            ) : (
              <div className="prop-empty">{t("wp.empty")}</div>
            )}
          </section>
        )}

        {store.inspectorTab === "analysis" && (
          <>
            <section className="prop-section">
              <div className="prop-section-header">
                <span>{t("analysis.summaryTitle")}</span>
              </div>
              <div className="metric-grid">
                <div>
                  <span className="metric-label">{t("analysis.totalDur")}</span>
                  <strong>
                    {store.analysis.totalDurationSec.toFixed(2)} {t("unit.sec")}
                  </strong>
                </div>
                <div>
                  <span className="metric-label">{t("analysis.weldDur")}</span>
                  <strong>
                    {store.analysis.weldDurationSec.toFixed(2)} {t("unit.sec")}
                  </strong>
                </div>
                <div>
                  <span className="metric-label">{t("analysis.weldPath")}</span>
                  <strong>{store.analysis.weldLengthMm.toFixed(1)} mm</strong>
                </div>
                <div>
                  <span className="metric-label">{t("analysis.airPath")}</span>
                  <strong>{store.analysis.airLengthMm.toFixed(1)} mm</strong>
                </div>
                <div>
                  <span className="metric-label">{t("analysis.maxAngleStep")}</span>
                  <strong>{store.analysis.maxAngleDeltaDeg.toFixed(1)} deg</strong>
                </div>
                <div>
                  <span className="metric-label">{t("analysis.segmentCount")}</span>
                  <strong>{store.analysis.segmentMetrics.length}</strong>
                </div>
              </div>
            </section>

            <section className="prop-section">
              <div className="prop-section-header">
                <span>{t("analysis.diagTitle")}</span>
                <span className="mono-muted">{store.analysis.diagnostics.length}</span>
              </div>
              {store.analysis.diagnostics.length === 0 ? (
                <div className="prop-empty">{t("analysis.noWarnings")}</div>
              ) : (
                <div className="diag-list">
                  {store.analysis.diagnostics.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className={`diag-item ${d.severity}`}
                      onClick={() => store.jumpToLine(d.lineNumber)}
                    >
                      <span className="mono-muted">
                        {t("hud.linePrefix")}
                        {d.lineNumber}
                      </span>
                      <span>{d.message}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {store.inspectorTab === "tool" && (
          <>
            <section className="prop-section">
              <div className="prop-section-header">
                <span>{t("tool.profilesTitle")}</span>
              </div>
              <div className="prop-grid">
                <div className="prop-row">
                  <span className="prop-label">{t("tool.profile")}</span>
                  <div className="prop-input-wrap">
                    <select
                      value={store.selectedProfileId}
                      onChange={(e) => {
                        const id = e.target.value;
                        store.selectToolProfile(id);
                        const found = store.toolProfiles.find((p) => p.id === id);
                        setProfileNameInput(found ? found.name : "");
                      }}
                    >
                      <option value="">{t("tool.customValue")}</option>
                      {store.toolProfiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.frame})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="prop-row">
                  <span className="prop-label">{t("tool.profileName")}</span>
                  <div className="prop-input-wrap">
                    <input
                      type="text"
                      placeholder="G3_Torch_Ofset"
                      value={profileNameInput}
                      onChange={(e) => setProfileNameInput(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="prop-actions">
                <button
                  type="button"
                  className="prop-btn"
                  disabled={!profileNameInput.trim()}
                  onClick={() => store.saveToolProfile(profileNameInput)}
                >
                  {t("tool.profileSave")}
                </button>
                <button
                  type="button"
                  className="prop-btn"
                  disabled={!store.selectedProfileId}
                  onClick={() => {
                    const p = store.toolProfiles.find((x) => x.id === store.selectedProfileId);
                    if (window.confirm(t("tool.profileDeleteConfirm", { name: p?.name ?? store.selectedProfileId }))) {
                      store.deleteToolProfile(store.selectedProfileId);
                      setProfileNameInput("");
                    }
                  }}
                >
                  {t("datum.delete")}
                </button>
              </div>
            </section>

            <section className="prop-section">
              <div className="prop-section-header">
                <span>{t("tool.offsetTitle")}</span>
              </div>
              <div className="prop-grid">
                <div className="prop-row">
                  <span className="prop-label">{t("tool.frame")}</span>
                  <div className="prop-input-wrap">
                    <select
                      value={store.toolOffset.frame}
                      onChange={(e) => store.updateToolOffset({ frame: e.target.value as ToolFrameMode })}
                    >
                      <option value="tool">{t("tool.frameTool")}</option>
                      <option value="user">{t("tool.frameUser")}</option>
                    </select>
                  </div>
                </div>

                {OFFSET_FIELDS.map(({ key, label, unit }) => (
                  <div key={key} className="prop-row">
                    <span className="prop-label">{label}</span>
                    <div className="prop-input-wrap">
                      <input
                        type="number"
                        step={0.1}
                        value={store.toolOffset[key]}
                        onChange={(e) => store.updateToolOffset({ [key]: parseFloat(e.target.value) || 0 })}
                      />
                      <span className="prop-unit">{unit}</span>
                    </div>
                  </div>
                ))}

                <div className="prop-row">
                  <span className="prop-label">{t("tool.scope")}</span>
                  <div className="prop-input-wrap">
                    <select value={store.toolScope} onChange={(e) => store.updateToolScope(e.target.value as ToolScope)}>
                      <option value="weld">{t("tool.scopeWeld")}</option>
                      <option value="all">{t("tool.scopeAll")}</option>
                      <option value="custom">{t("tool.scopeCustom")}</option>
                    </select>
                  </div>
                </div>
              </div>

              {store.toolScope === "custom" && (
                <div className="point-chips">
                  {allPosIds.map((pid) => (
                    <label key={pid} className={`point-chip ${weldSet.has(pid) ? "weld" : ""}`}>
                      <input
                        type="checkbox"
                        checked={Boolean(store.customToolPointIds[pid])}
                        onChange={(e) => store.toggleCustomPoint(pid, e.target.checked)}
                      />
                      <span>P[{pid}]</span>
                    </label>
                  ))}
                </div>
              )}

              <div className="prop-checks">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={store.showShadow}
                    onChange={(e) => store.setShowShadow(e.target.checked)}
                  />
                  <span>{t("tool.showShiftPreview")}</span>
                </label>
              </div>

            </section>
          </>
        )}
      </div>
    </aside>
  );
};
