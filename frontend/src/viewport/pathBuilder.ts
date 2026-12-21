import * as THREE from "three";
import { VIEWPORT_CONSTANTS } from "../config/constants";
import type { PathMotionKind, TpCartesianPosition, TrajectoryData, Vec3 } from "../types/fanuc";

export interface BuiltPathScene {
  group: THREE.Group;
  waypointMeshes: THREE.Mesh[];
  setLabelsVisible: (visible: boolean) => void;
  updateActiveWeld: (
    segmentIndex: number,
    segmentU: number,
    selectedPosId: number | null,
    activeLinePosId: number | null,
    worldPerPx: number,
    camUp: THREE.Vector3
  ) => void;
  dispose: () => void;
}

export interface ShadowDataInput {
  trajectory: TrajectoryData;
  selectedIds: Set<number>;
  positions: Record<string, TpCartesianPosition>;
  isRealShadow: boolean;
}

interface ActiveWeldLineEntry {
  segIdx: number;
  samples: Vec3[];
  geometry: THREE.BufferGeometry;
  posAttr: THREE.BufferAttribute;
  isFullDrawn: boolean;
}

interface LabelEntry {
  sprite: THREE.Sprite;
  anchor: Vec3;
}

function createLabelSprite(text: string): {
  sprite: THREE.Sprite;
  texture: THREE.Texture;
  material: THREE.SpriteMaterial;
} {
  const canvas = document.createElement("canvas");
  canvas.width = 126;
  canvas.height = 42;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "rgba(24, 28, 34, 0.85)";
  ctx.fillRect(1, 3, 124, 36);
  ctx.strokeStyle = "#3b4554";
  ctx.lineWidth = 1;
  ctx.strokeRect(1.5, 3.5, 123, 35);
  ctx.fillStyle = "#e6edf3";
  ctx.font = "600 22px Consolas, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 63, 22);

  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(material);
  return { sprite, texture, material };
}

function writeAllSamples(posAttr: THREE.BufferAttribute, samples: Vec3[]): void {
  const arr = posAttr.array as Float32Array;
  for (let i = 0; i < samples.length; i++) {
    const base = i * 3;
    arr[base] = samples[i].x;
    arr[base + 1] = samples[i].y;
    arr[base + 2] = samples[i].z;
  }
  posAttr.needsUpdate = true;
}

function segmentKind(seg: TrajectoryData["segments"][number]): PathMotionKind | "weld" | "air" {
  if (seg.motionType) return seg.motionType;
  return seg.weldOn ? "weld" : "air";
}

function waypointKind(
  trajectory: TrajectoryData,
  lineNumber: number,
  weldOn: boolean
): PathMotionKind | "weld" | "air" {
  const seg = trajectory.segments.find((item) => item.line.lineNumber === lineNumber);
  if (seg?.motionType) return seg.motionType;
  return weldOn ? "weld" : "air";
}

function waypointColor(kind: PathMotionKind | "weld" | "air"): number {
  if (kind === "feed") return VIEWPORT_CONSTANTS.COLORS.WAYPOINT_FEED;
  if (kind === "arc") return VIEWPORT_CONSTANTS.COLORS.WAYPOINT_ARC;
  if (kind === "weld") return VIEWPORT_CONSTANTS.COLORS.WAYPOINT_WELD;
  return VIEWPORT_CONSTANTS.COLORS.WAYPOINT_IDLE;
}

export function buildPathScene(
  trajectory: TrajectoryData,
  spanMm: number,
  shadowData: ShadowDataInput | null,
  originalPositions: Record<string, { kind: string; x?: number; y?: number; z?: number }>,
  labelStyle: "fanuc" | "cnc" = "fanuc"
): BuiltPathScene {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const waypointMeshes: THREE.Mesh[] = [];
  const shadowDots: THREE.Mesh[] = [];
  const labelEntries: LabelEntry[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  const airMat = trackMat(
    new THREE.LineDashedMaterial({
      color: VIEWPORT_CONSTANTS.COLORS.AIR_PATH,
      dashSize: Math.max(4, spanMm * 0.015),
      gapSize: Math.max(2, spanMm * 0.008),
      transparent: true,
      opacity: 0.78,
    })
  );
  const weldIdleMat = trackMat(
    new THREE.LineBasicMaterial({
      color: VIEWPORT_CONSTANTS.COLORS.WELD_IDLE,
    })
  );
  const weldActiveMat = trackMat(
    new THREE.LineBasicMaterial({
      color: VIEWPORT_CONSTANTS.COLORS.WELD_ACTIVE,
    })
  );
  const feedMat = trackMat(
    new THREE.LineBasicMaterial({
      color: VIEWPORT_CONSTANTS.COLORS.FEED_PATH,
    })
  );
  const feedActiveMat = trackMat(
    new THREE.LineBasicMaterial({
      color: VIEWPORT_CONSTANTS.COLORS.FEED_ACTIVE,
    })
  );
  const arcMat = trackMat(
    new THREE.LineBasicMaterial({
      color: VIEWPORT_CONSTANTS.COLORS.ARC_PATH,
    })
  );
  const arcActiveMat = trackMat(
    new THREE.LineBasicMaterial({
      color: VIEWPORT_CONSTANTS.COLORS.ARC_ACTIVE,
    })
  );

  const activeWeldLines: ActiveWeldLineEntry[] = [];

  trajectory.segments.forEach((seg, segIdx) => {
    const pts = seg.samples.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    if (pts.length < 2) return;

    const kind = segmentKind(seg);
    if (kind === "air" || kind === "rapid") {
      const geo = trackGeo(new THREE.BufferGeometry().setFromPoints(pts));
      const line = new THREE.Line(geo, airMat);
      line.computeLineDistances();
      group.add(line);
      return;
    }

    const idleMat = kind === "feed" ? feedMat : kind === "arc" ? arcMat : weldIdleMat;
    const activeMat = kind === "feed" ? feedActiveMat : kind === "arc" ? arcActiveMat : weldActiveMat;
    const idleGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(pts));
    const idleLine = new THREE.Line(idleGeo, idleMat);
    idleLine.renderOrder = 1;
    group.add(idleLine);

    const buf = new Float32Array(seg.samples.length * 3);
    const activeGeo = trackGeo(new THREE.BufferGeometry());
    const posAttr = new THREE.BufferAttribute(buf, 3);
    activeGeo.setAttribute("position", posAttr);
    activeGeo.setDrawRange(0, 0);
    const activeLine = new THREE.Line(activeGeo, activeMat);
    activeLine.renderOrder = 3;
    activeLine.frustumCulled = false;
    group.add(activeLine);

    activeWeldLines.push({
      segIdx,
      samples: seg.samples,
      geometry: activeGeo,
      posAttr,
      isFullDrawn: false,
    });
  });

  const seenWp = new Set<number>();
  const unitSphereGeo = trackGeo(new THREE.SphereGeometry(1, 14, 14));
  const initialWorldScale = Math.max(0.2, spanMm * 0.002);

  for (const wp of trajectory.waypoints) {
    if (seenWp.has(wp.pos.id)) continue;
    seenWp.add(wp.pos.id);

    const kind = waypointKind(trajectory, wp.line.lineNumber, wp.segWeldOn);
    const idleColor = waypointColor(kind);
    const wpMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: idleColor,
        roughness: 0.35,
        metalness: 0.2,
      })
    );
    const mesh = new THREE.Mesh(unitSphereGeo, wpMat);
    mesh.position.set(wp.pos.x, wp.pos.y, wp.pos.z);
    mesh.scale.setScalar(initialWorldScale);
    mesh.userData = { posId: wp.pos.id, idleColor };
    group.add(mesh);
    waypointMeshes.push(mesh);

    const label = createLabelSprite(labelStyle === "cnc" ? String(wp.line.lineNumber) : `P[${wp.pos.id}]`);
    textures.push(label.texture);
    materials.push(label.material);
    label.sprite.scale.set(initialWorldScale * 10, initialWorldScale * (10 / 3), 1);
    label.sprite.position.set(wp.pos.x, wp.pos.y, wp.pos.z + initialWorldScale * 3);
    group.add(label.sprite);
    labelEntries.push({
      sprite: label.sprite,
      anchor: { x: wp.pos.x, y: wp.pos.y, z: wp.pos.z },
    });
  }

  if (shadowData) {
    const shadowColor = shadowData.isRealShadow
      ? VIEWPORT_CONSTANTS.COLORS.SHADOW_REAL
      : VIEWPORT_CONSTANTS.COLORS.SHADOW_VIRTUAL;
    const shadowLineMat = trackMat(
      new THREE.LineDashedMaterial({
        color: shadowColor,
        dashSize: Math.max(3, spanMm * 0.012),
        gapSize: Math.max(2, spanMm * 0.008),
        transparent: true,
        opacity: 0.82,
      })
    );
    const vecMat = trackMat(new THREE.LineBasicMaterial({ color: shadowColor, transparent: true, opacity: 0.5 }));
    const dotMat = trackMat(new THREE.MeshBasicMaterial({ color: shadowColor }));

    for (const seg of shadowData.trajectory.segments) {
      if (!shadowData.selectedIds.has(seg.from.id) && !shadowData.selectedIds.has(seg.to.id)) continue;
      const pts = seg.samples.map((p) => new THREE.Vector3(p.x, p.y, p.z));
      const geo = trackGeo(new THREE.BufferGeometry().setFromPoints(pts));
      const line = new THREE.Line(geo, shadowLineMat);
      line.computeLineDistances();
      group.add(line);
    }

    for (const id of shadowData.selectedIds) {
      const orig = originalPositions[String(id)];
      const ghost = shadowData.positions[String(id)];
      if (!orig || !ghost || orig.x === undefined || orig.y === undefined || orig.z === undefined) continue;

      const dot = new THREE.Mesh(unitSphereGeo, dotMat);
      dot.scale.setScalar(initialWorldScale * 0.75);
      dot.position.set(ghost.x, ghost.y, ghost.z);
      group.add(dot);
      shadowDots.push(dot);

      const vecGeo = trackGeo(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(orig.x, orig.y, orig.z),
          new THREE.Vector3(ghost.x, ghost.y, ghost.z),
        ])
      );
      group.add(new THREE.Line(vecGeo, vecMat));
    }
  }

  return {
    group,
    waypointMeshes,
    setLabelsVisible(visible: boolean) {
      for (const entry of labelEntries) {
        entry.sprite.visible = visible;
      }
    },
    updateActiveWeld(segmentIndex, segmentU, selectedPosId, activeLinePosId, worldPerPx, camUp) {
      const pxScale = Math.max(0.01, worldPerPx);

      for (const mesh of waypointMeshes) {
        const pid = mesh.userData.posId as number;
        const mat = mesh.material as THREE.MeshStandardMaterial;
        if (pid === selectedPosId) {
          mat.color.setHex(VIEWPORT_CONSTANTS.COLORS.WAYPOINT_SELECTED);
          mat.emissive.setHex(0x0284c7);
          mat.emissiveIntensity = 0.6;
          mesh.scale.setScalar(pxScale * VIEWPORT_CONSTANTS.WAYPOINT_PX_SELECTED);
        } else if (pid === activeLinePosId) {
          mat.color.setHex(VIEWPORT_CONSTANTS.COLORS.WAYPOINT_ACTIVE);
          mat.emissive.setHex(0xffffff);
          mat.emissiveIntensity = 0.4;
          mesh.scale.setScalar(pxScale * VIEWPORT_CONSTANTS.WAYPOINT_PX_ACTIVE);
        } else {
          mat.color.setHex(mesh.userData.idleColor as number);
          mat.emissive.setHex(0x000000);
          mat.emissiveIntensity = 0;
          mesh.scale.setScalar(pxScale * VIEWPORT_CONSTANTS.WAYPOINT_PX_IDLE);
        }
      }

      for (const dot of shadowDots) {
        dot.scale.setScalar(pxScale * VIEWPORT_CONSTANTS.SHADOW_DOT_PX);
      }

      const lblW = pxScale * VIEWPORT_CONSTANTS.LABEL_PX_WIDTH;
      const lblH = pxScale * VIEWPORT_CONSTANTS.LABEL_PX_HEIGHT;
      const off = pxScale * VIEWPORT_CONSTANTS.LABEL_PX_OFFSET_Y;
      for (const entry of labelEntries) {
        entry.sprite.scale.set(lblW, lblH, 1);
        entry.sprite.position.set(
          entry.anchor.x + camUp.x * off,
          entry.anchor.y + camUp.y * off,
          entry.anchor.z + camUp.z * off
        );
      }

      for (const item of activeWeldLines) {
        if (item.segIdx > segmentIndex) {
          item.isFullDrawn = false;
          item.geometry.setDrawRange(0, 0);
          continue;
        }

        if (item.segIdx < segmentIndex) {
          if (!item.isFullDrawn) {
            writeAllSamples(item.posAttr, item.samples);
            item.isFullDrawn = true;
          }
          item.geometry.setDrawRange(0, item.samples.length);
          continue;
        }

        item.isFullDrawn = false;
        const clampedU = Math.max(0, Math.min(1, segmentU));
        if (clampedU <= 0 || item.samples.length < 2) {
          item.geometry.setDrawRange(0, 0);
          continue;
        }

        const maxFloat = clampedU * (item.samples.length - 1);
        const lastIdx = Math.floor(maxFloat);
        const frac = maxFloat - lastIdx;
        const arr = item.posAttr.array as Float32Array;

        for (let i = 0; i <= lastIdx; i++) {
          const base = i * 3;
          arr[base] = item.samples[i].x;
          arr[base + 1] = item.samples[i].y;
          arr[base + 2] = item.samples[i].z;
        }

        let drawCount = lastIdx + 1;
        if (frac > 0 && lastIdx + 1 < item.samples.length) {
          const a = item.samples[lastIdx];
          const b = item.samples[lastIdx + 1];
          const tipBase = (lastIdx + 1) * 3;
          arr[tipBase] = a.x + (b.x - a.x) * frac;
          arr[tipBase + 1] = a.y + (b.y - a.y) * frac;
          arr[tipBase + 2] = a.z + (b.z - a.z) * frac;
          drawCount = lastIdx + 2;
        }

        item.posAttr.needsUpdate = true;
        item.geometry.setDrawRange(0, drawCount);
      }
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
    },
  };
}
