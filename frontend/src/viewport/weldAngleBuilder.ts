import * as THREE from "three";
import { SIM_CONSTANTS, WELD_VIEW_CONSTANTS } from "../config/constants";
import { computeWeldAngleVectors } from "../core/weldGeometry";
import type { EvaluatedWeldDatum, Vec3 } from "../types/fanuc";

export interface WeldAngleOverlay {
  group: THREE.Group;
  update: (
    pose: { pos: Vec3; w: number; p: number; r: number } | null,
    datum: EvaluatedWeldDatum | null,
    worldPerPx: number,
    showTorchAngle: boolean,
    showPushAngle: boolean
  ) => void;
  dispose: () => void;
}

const UP_Y = new THREE.Vector3(0, 1, 0);
const tmpDir = new THREE.Vector3();
const tmpEnd = new THREE.Vector3();
const tmpArcNormal = new THREE.Vector3();
const tmpBinormal = new THREE.Vector3();

function orientBar(mesh: THREE.Mesh, origin: Vec3, dir: Vec3, length: number, radius: number): void {
  if (length <= 1e-5) {
    mesh.visible = false;
    return;
  }
  mesh.visible = true;
  tmpDir.set(dir.x, dir.y, dir.z).normalize();
  mesh.position.set(
    origin.x + tmpDir.x * (length * 0.5),
    origin.y + tmpDir.y * (length * 0.5),
    origin.z + tmpDir.z * (length * 0.5)
  );
  mesh.quaternion.setFromUnitVectors(UP_Y, tmpDir);
  mesh.scale.set(radius, length, radius);
}

function orientTipCone(mesh: THREE.Mesh, origin: Vec3, dir: Vec3, dist: number, radius: number, coneLen: number): void {
  tmpDir.set(dir.x, dir.y, dir.z).normalize();
  tmpEnd.set(
    origin.x + tmpDir.x * dist,
    origin.y + tmpDir.y * dist,
    origin.z + tmpDir.z * dist
  );
  mesh.position.copy(tmpEnd);
  mesh.quaternion.setFromUnitVectors(UP_Y, tmpDir);
  mesh.scale.set(radius, coneLen, radius);
}

function rotateAroundAxis(v: Vec3, axis: Vec3, angleRad: number): Vec3 {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const dot = v.x * axis.x + v.y * axis.y + v.z * axis.z;
  const cx = axis.y * v.z - axis.z * v.y;
  const cy = axis.z * v.x - axis.x * v.z;
  const cz = axis.x * v.y - axis.y * v.x;
  return {
    x: v.x * c + cx * s + axis.x * dot * (1 - c),
    y: v.y * c + cy * s + axis.y * dot * (1 - c),
    z: v.z * c + cz * s + axis.z * dot * (1 - c),
  };
}

function fillSignedArcRibbonAndWedge(
  ribbonAttr: THREE.BufferAttribute,
  wedgeAttr: THREE.BufferAttribute,
  origin: Vec3,
  startDir: Vec3,
  rotAxis: Vec3,
  signedAngleDeg: number,
  radius: number,
  halfWidth: number,
  segments: number
): void {
  const totalRad = signedAngleDeg * SIM_CONSTANTS.DEG_TO_RAD;
  const rInner = Math.max(0.01, radius - halfWidth);
  const rOuter = radius + halfWidth;

  let prevX = origin.x + startDir.x * radius;
  let prevY = origin.y + startDir.y * radius;
  let prevZ = origin.z + startDir.z * radius;
  let prevInX = origin.x + startDir.x * rInner;
  let prevInY = origin.y + startDir.y * rInner;
  let prevInZ = origin.z + startDir.z * rInner;
  let prevOutX = origin.x + startDir.x * rOuter;
  let prevOutY = origin.y + startDir.y * rOuter;
  let prevOutZ = origin.z + startDir.z * rOuter;

  for (let i = 1; i <= segments; i++) {
    const dir = rotateAroundAxis(startDir, rotAxis, (i / segments) * totalRad);
    const curX = origin.x + dir.x * radius;
    const curY = origin.y + dir.y * radius;
    const curZ = origin.z + dir.z * radius;
    const curInX = origin.x + dir.x * rInner;
    const curInY = origin.y + dir.y * rInner;
    const curInZ = origin.z + dir.z * rInner;
    const curOutX = origin.x + dir.x * rOuter;
    const curOutY = origin.y + dir.y * rOuter;
    const curOutZ = origin.z + dir.z * rOuter;

    const triBase = (i - 1) * 3;
    wedgeAttr.setXYZ(triBase, origin.x, origin.y, origin.z);
    wedgeAttr.setXYZ(triBase + 1, prevX, prevY, prevZ);
    wedgeAttr.setXYZ(triBase + 2, curX, curY, curZ);

    const quadBase = (i - 1) * 6;
    ribbonAttr.setXYZ(quadBase, prevInX, prevInY, prevInZ);
    ribbonAttr.setXYZ(quadBase + 1, prevOutX, prevOutY, prevOutZ);
    ribbonAttr.setXYZ(quadBase + 2, curOutX, curOutY, curOutZ);
    ribbonAttr.setXYZ(quadBase + 3, prevInX, prevInY, prevInZ);
    ribbonAttr.setXYZ(quadBase + 4, curOutX, curOutY, curOutZ);
    ribbonAttr.setXYZ(quadBase + 5, curInX, curInY, curInZ);

    prevX = curX;
    prevY = curY;
    prevZ = curZ;
    prevInX = curInX;
    prevInY = curInY;
    prevInZ = curInZ;
    prevOutX = curOutX;
    prevOutY = curOutY;
    prevOutZ = curOutZ;
  }

  ribbonAttr.needsUpdate = true;
  wedgeAttr.needsUpdate = true;
}

/* Pre-allocated 3D overlay displaying Torch pitch arc and prominent AB/AC Push vectors toward the weld center. */
export function buildWeldAngleOverlay(): WeldAngleOverlay {
  const group = new THREE.Group();
  const segs = WELD_VIEW_CONSTANTS.ARC_SEGMENTS;
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];

  const sharedCylGeo = new THREE.CylinderGeometry(1, 1, 1, 8);
  const sharedConeGeo = new THREE.ConeGeometry(1, 1, 10);
  geos.push(sharedCylGeo, sharedConeGeo);

  const makeMat = (color: number, opacity: number, doubleSide = false) => {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: opacity < 1,
      opacity,
      side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
      depthTest: false,
      depthWrite: false,
    });
    mats.push(mat);
    return mat;
  };

  const makeBar = (mat: THREE.Material, order: number) => {
    const mesh = new THREE.Mesh(sharedCylGeo, mat);
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  };

  const makeCone = (mat: THREE.Material, order: number) => {
    const mesh = new THREE.Mesh(sharedConeGeo, mat);
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  };

  const makeTriMesh = (triCount: number, mat: THREE.Material, order: number) => {
    const geo = new THREE.BufferGeometry();
    const attr = new THREE.BufferAttribute(new Float32Array(triCount * 3 * 3), 3);
    geo.setAttribute("position", attr);
    geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    group.add(mesh);
    return { obj: mesh, attr };
  };

  const torchAxisMat = makeMat(WELD_VIEW_CONSTANTS.TORCH_AXIS_COLOR, 0.9);
  const torchPlaneMat = makeMat(WELD_VIEW_CONSTANTS.TORCH_ANGLE_COLOR, 0.85);
  const torchArcMat = makeMat(WELD_VIEW_CONSTANTS.TORCH_ANGLE_COLOR, 0.98, true);
  const torchWedgeMat = makeMat(WELD_VIEW_CONSTANTS.TORCH_ANGLE_COLOR, WELD_VIEW_CONSTANTS.WEDGE_OPACITY, true);

  const pushACMat = makeMat(WELD_VIEW_CONSTANTS.PUSH_ANGLE_COLOR, 0.85);
  const pushABMat = makeMat(WELD_VIEW_CONSTANTS.PUSH_ANGLE_COLOR, 1);
  const pushWedgeMat = makeMat(WELD_VIEW_CONSTANTS.PUSH_ANGLE_COLOR, WELD_VIEW_CONSTANTS.WEDGE_OPACITY, true);

  const torchAxisBar = makeBar(torchAxisMat, 26);
  const torchPlaneBar = makeBar(torchPlaneMat, 26);
  const torchArcRibbon = makeTriMesh(segs * 2, torchArcMat, 26);
  const torchWedge = makeTriMesh(segs, torchWedgeMat, 24);

  const pushACBar = makeBar(pushACMat, 27);
  const pushABBar = makeBar(pushABMat, 27);
  const pushABArrow = makeCone(pushABMat, 28);
  const pushACDot = makeBar(pushACMat, 28);
  const pushArcRibbon = makeTriMesh(segs * 2, pushABMat, 27);
  const pushWedge = makeTriMesh(segs, pushWedgeMat, 24);

  return {
    group,
    update(pose, datum, worldPerPx, showTorchAngle, showPushAngle) {
      if (!pose || (!showTorchAngle && !showPushAngle)) {
        group.visible = false;
        return;
      }

      const vecs = computeWeldAngleVectors(pose, datum);
      const radius = worldPerPx * WELD_VIEW_CONSTANTS.ARC_PX_RADIUS;
      const rayLen = worldPerPx * WELD_VIEW_CONSTANTS.RAY_PX_LENGTH;
      const barRad = worldPerPx * WELD_VIEW_CONSTANTS.VECTOR_PX_RADIUS;
      const arcHalfW = worldPerPx * WELD_VIEW_CONSTANTS.ARC_PX_HALF_WIDTH;
      const arrowRad = worldPerPx * WELD_VIEW_CONSTANTS.ARROW_PX_RADIUS;
      const arrowLen = worldPerPx * WELD_VIEW_CONSTANTS.ARROW_PX_LEN;
      const origin = pose.pos;

      group.visible = true;
      torchAxisBar.visible = showTorchAngle;
      torchPlaneBar.visible = showTorchAngle;
      torchArcRibbon.obj.visible = showTorchAngle;
      torchWedge.obj.visible = showTorchAngle;

      if (showTorchAngle) {
        orientBar(torchAxisBar, origin, vecs.torchZ, rayLen, barRad * 0.85);
        orientBar(torchPlaneBar, origin, vecs.planeProjDir, rayLen, barRad * 0.85);
        // Rotate along planeProjDir -> torchZ using cross(planeProjDir, planeNormal)
        tmpArcNormal.set(
          vecs.planeProjDir.y * vecs.planeNormal.z - vecs.planeProjDir.z * vecs.planeNormal.y,
          vecs.planeProjDir.z * vecs.planeNormal.x - vecs.planeProjDir.x * vecs.planeNormal.z,
          vecs.planeProjDir.x * vecs.planeNormal.y - vecs.planeProjDir.y * vecs.planeNormal.x
        );
        if (tmpArcNormal.lengthSq() > 1e-10) {
          tmpArcNormal.normalize();
        } else {
          tmpBinormal.set(0, 0, 1);
          tmpArcNormal.crossVectors(
            tmpBinormal.set(vecs.planeProjDir.x, vecs.planeProjDir.y, vecs.planeProjDir.z),
            tmpEnd.set(0, 0, 1)
          ).normalize();
        }
        fillSignedArcRibbonAndWedge(
          torchArcRibbon.attr,
          torchWedge.attr,
          origin,
          vecs.planeProjDir,
          tmpArcNormal,
          vecs.torchAngleDeg,
          radius,
          arcHalfW,
          segs
        );
      }

      const canPush = Boolean(showPushAngle && vecs.acDir && vecs.abDir && vecs.pushAngleDeg !== null);
      pushACBar.visible = canPush;
      pushABBar.visible = canPush;
      pushABArrow.visible = canPush;
      pushACDot.visible = canPush;
      pushArcRibbon.obj.visible = canPush;
      pushWedge.obj.visible = canPush;

      if (canPush && vecs.acDir && vecs.abDir && vecs.pushAngleDeg !== null) {
        const hasCenterSpan = vecs.centerDistInPlane > 1e-3;
        const acLen = hasCenterSpan ? vecs.centerDistInPlane : rayLen;
        const abLen = hasCenterSpan
          ? Math.min(Math.max(acLen * 1.1, rayLen * 0.85), acLen * 1.35)
          : rayLen;
        const pushArcRadius = Math.min(radius, Math.max(radius * 0.55, acLen * 0.72));

        orientBar(pushACBar, origin, vecs.acDir, acLen, barRad);
        pushACDot.position.set(
          origin.x + vecs.acDir.x * acLen,
          origin.y + vecs.acDir.y * acLen,
          origin.z + vecs.acDir.z * acLen
        );
        tmpBinormal.set(vecs.planeNormal.x, vecs.planeNormal.y, vecs.planeNormal.z).normalize();
        pushACDot.quaternion.setFromUnitVectors(UP_Y, tmpBinormal);
        pushACDot.scale.set(barRad * 2.4, barRad * 0.8, barRad * 2.4);

        orientBar(pushABBar, origin, vecs.abDir, Math.max(1e-4, abLen - arrowLen * 0.4), barRad * 1.15);
        orientTipCone(pushABArrow, origin, vecs.abDir, abLen, arrowRad, arrowLen);

        fillSignedArcRibbonAndWedge(
          pushArcRibbon.attr,
          pushWedge.attr,
          origin,
          vecs.acDir,
          vecs.planeNormal,
          vecs.pushAngleDeg,
          pushArcRadius,
          arcHalfW * 1.1,
          segs
        );
      }
    },
    dispose() {
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
    },
  };
}
