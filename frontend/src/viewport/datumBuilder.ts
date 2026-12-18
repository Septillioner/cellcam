import * as THREE from "three";
import { DATUM_CONSTANTS } from "../config/constants";
import type { EvaluatedWeldDatum } from "../types/fanuc";

export interface BuiltDatumScene {
  group: THREE.Group;
  updateScreenScale: (worldPerPx: number) => void;
  dispose: () => void;
}

export function buildDatumScene(
  datums: EvaluatedWeldDatum[],
  selectedDatumId: string | null
): BuiltDatumScene {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const screenScaledCenters: THREE.Group[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  const centerSphereGeo = trackGeo(new THREE.SphereGeometry(DATUM_CONSTANTS.CENTER_DOT_PX, 12, 12));
  const crossLen = DATUM_CONSTANTS.CENTER_CROSS_PX;
  const crossVerts = [
    -crossLen, 0, 0, crossLen, 0, 0,
    0, -crossLen, 0, 0, crossLen, 0,
    0, 0, -crossLen, 0, 0, crossLen,
  ];
  const centerCrossGeo = trackGeo(new THREE.BufferGeometry());
  centerCrossGeo.setAttribute("position", new THREE.Float32BufferAttribute(crossVerts, 3));

  for (const ev of datums) {
    if (!ev.valid || !ev.datum.visible) continue;

    const isSelected = ev.datum.id === selectedDatumId;
    const color = new THREE.Color(ev.datum.color || DATUM_CONSTANTS.DEFAULT_COLORS[0]);

    const localRoot = new THREE.Group();
    localRoot.position.set(ev.center.x, ev.center.y, ev.center.z);
    const basisMat = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(ev.uAxis.x, ev.uAxis.y, ev.uAxis.z),
      new THREE.Vector3(ev.vAxis.x, ev.vAxis.y, ev.vAxis.z),
      new THREE.Vector3(ev.normal.x, ev.normal.y, ev.normal.z)
    );
    localRoot.quaternion.setFromRotationMatrix(basisMat);

    if (ev.datum.showPlane) {
      const size = ev.planeSizeMm;
      const half = size * 0.5;

      const planeGeo = trackGeo(new THREE.PlaneGeometry(size, size));
      const planeMat = trackMat(
        new THREE.MeshBasicMaterial({
          color,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: isSelected ? 0.22 : 0.11,
          depthWrite: false,
        })
      );
      const planeMesh = new THREE.Mesh(planeGeo, planeMat);
      planeMesh.renderOrder = 1;
      localRoot.add(planeMesh);

      const borderGeo = trackGeo(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-half, -half, 0),
          new THREE.Vector3(half, -half, 0),
          new THREE.Vector3(half, half, 0),
          new THREE.Vector3(-half, half, 0),
        ])
      );
      const borderMat = trackMat(
        new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: isSelected ? 0.95 : 0.65,
        })
      );
      const borderLoop = new THREE.LineLoop(borderGeo, borderMat);
      borderLoop.renderOrder = 2;
      localRoot.add(borderLoop);

      const axisGeo = trackGeo(new THREE.BufferGeometry());
      axisGeo.setAttribute(
        "position",
        new THREE.Float32BufferAttribute(
          [-half, 0, 0, half, 0, 0, 0, -half, 0, 0, half, 0],
          3
        )
      );
      const axisMat = trackMat(
        new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: 0.35,
        })
      );
      localRoot.add(new THREE.LineSegments(axisGeo, axisMat));
    }

    if (ev.datum.showCircle && ev.radiusMm !== null) {
      const segs = DATUM_CONSTANTS.CIRCLE_SEGMENTS;
      const circlePts: THREE.Vector3[] = [];
      for (let i = 0; i < segs; i++) {
        const theta = (i / segs) * Math.PI * 2;
        circlePts.push(new THREE.Vector3(Math.cos(theta) * ev.radiusMm, Math.sin(theta) * ev.radiusMm, 0));
      }
      const circleGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(circlePts));
      const circleMat = trackMat(
        new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: isSelected ? 0.98 : 0.8,
        })
      );
      const circleLoop = new THREE.LineLoop(circleGeo, circleMat);
      circleLoop.renderOrder = 2;
      localRoot.add(circleLoop);
    }

    if (ev.datum.showCenter) {
      const centerGroup = new THREE.Group();
      const dotMat = trackMat(new THREE.MeshBasicMaterial({ color }));
      const crossMat = trackMat(
        new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: 0.95,
          depthTest: false,
        })
      );
      const dotMesh = new THREE.Mesh(centerSphereGeo, dotMat);
      dotMesh.renderOrder = 4;
      const crossSegs = new THREE.LineSegments(centerCrossGeo, crossMat);
      crossSegs.renderOrder = 4;
      centerGroup.add(dotMesh);
      centerGroup.add(crossSegs);
      localRoot.add(centerGroup);
      screenScaledCenters.push(centerGroup);

      const normalLen = Math.max(18, ev.planeSizeMm * 0.42);
      const shaftGeo = trackGeo(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, 0, normalLen),
        ])
      );
      const shaftMat = trackMat(
        new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: isSelected ? 0.95 : 0.72,
        })
      );
      localRoot.add(new THREE.Line(shaftGeo, shaftMat));

      const coneH = Math.max(3.5, normalLen * 0.18);
      const coneR = Math.max(1.2, coneH * 0.36);
      const coneGeo = trackGeo(new THREE.ConeGeometry(coneR, coneH, 10));
      const coneMat = trackMat(new THREE.MeshBasicMaterial({ color }));
      const coneMesh = new THREE.Mesh(coneGeo, coneMat);
      coneMesh.rotation.x = Math.PI / 2;
      coneMesh.position.z = normalLen - coneH * 0.5;
      localRoot.add(coneMesh);
    }

    group.add(localRoot);
  }

  return {
    group,
    updateScreenScale(worldPerPx: number) {
      const s = Math.max(0.01, worldPerPx);
      for (const cg of screenScaledCenters) {
        cg.scale.setScalar(s);
      }
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
