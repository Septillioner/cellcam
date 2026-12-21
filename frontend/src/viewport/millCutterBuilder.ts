import * as THREE from "three";
import { MILL_CUTTER_CONSTANTS } from "../config/constants";

export interface MillCutterRig {
  root: THREE.Group;
  setScaleFromSpan: (spanMm: number) => void;
  dispose: () => void;
}

/* Vertical end mill with the cutting tip at the TCP and the shank along world +Z. */
export function buildMillCutter(): MillCutterRig {
  const root = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  const fluteMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xc5d0dc, metalness: 0.82, roughness: 0.28 }));
  const shankMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x8b97a6, metalness: 0.7, roughness: 0.34 }));
  const holderMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x2a3340, metalness: 0.35, roughness: 0.55 }));
  const tipMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xf0c14a, metalness: 0.45, roughness: 0.32 }));

  const cutterLen = MILL_CUTTER_CONSTANTS.CUTTER_LEN_MM;
  const shankLen = MILL_CUTTER_CONSTANTS.SHANK_LEN_MM;
  const holderLen = MILL_CUTTER_CONSTANTS.HOLDER_LEN_MM;

  const tipGeo = trackGeo(
    new THREE.ConeGeometry(MILL_CUTTER_CONSTANTS.CUTTER_RADIUS_MM, MILL_CUTTER_CONSTANTS.CUTTER_RADIUS_MM, MILL_CUTTER_CONSTANTS.RADIAL_SEGMENTS)
  );
  const tipMesh = new THREE.Mesh(tipGeo, tipMat);
  tipMesh.rotation.x = -Math.PI / 2;
  tipMesh.position.z = MILL_CUTTER_CONSTANTS.CUTTER_RADIUS_MM * 0.5;
  root.add(tipMesh);

  const fluteGeo = trackGeo(
    new THREE.CylinderGeometry(
      MILL_CUTTER_CONSTANTS.CUTTER_RADIUS_MM,
      MILL_CUTTER_CONSTANTS.CUTTER_RADIUS_MM,
      cutterLen,
      MILL_CUTTER_CONSTANTS.RADIAL_SEGMENTS
    )
  );
  const fluteMesh = new THREE.Mesh(fluteGeo, fluteMat);
  fluteMesh.rotation.x = Math.PI / 2;
  fluteMesh.position.z = MILL_CUTTER_CONSTANTS.CUTTER_RADIUS_MM + cutterLen * 0.5;
  root.add(fluteMesh);

  const shankGeo = trackGeo(
    new THREE.CylinderGeometry(
      MILL_CUTTER_CONSTANTS.SHANK_RADIUS_MM,
      MILL_CUTTER_CONSTANTS.SHANK_RADIUS_MM,
      shankLen,
      MILL_CUTTER_CONSTANTS.RADIAL_SEGMENTS
    )
  );
  const shankMesh = new THREE.Mesh(shankGeo, shankMat);
  shankMesh.rotation.x = Math.PI / 2;
  shankMesh.position.z = MILL_CUTTER_CONSTANTS.CUTTER_RADIUS_MM + cutterLen + shankLen * 0.5;
  root.add(shankMesh);

  const holderGeo = trackGeo(
    new THREE.CylinderGeometry(
      MILL_CUTTER_CONSTANTS.HOLDER_RADIUS_MM,
      MILL_CUTTER_CONSTANTS.HOLDER_RADIUS_MM * 0.92,
      holderLen,
      MILL_CUTTER_CONSTANTS.RADIAL_SEGMENTS
    )
  );
  const holderMesh = new THREE.Mesh(holderGeo, holderMat);
  holderMesh.rotation.x = Math.PI / 2;
  holderMesh.position.z = MILL_CUTTER_CONSTANTS.CUTTER_RADIUS_MM + cutterLen + shankLen + holderLen * 0.5;
  root.add(holderMesh);

  return {
    root,
    setScaleFromSpan(spanMm: number) {
      const targetLen = Math.max(
        MILL_CUTTER_CONSTANTS.SCALE_MIN_MM,
        Math.min(MILL_CUTTER_CONSTANTS.SCALE_MAX_MM, spanMm * MILL_CUTTER_CONSTANTS.SCALE_SPAN_FACTOR)
      );
      root.scale.setScalar(targetLen / MILL_CUTTER_CONSTANTS.TOTAL_LENGTH_MM);
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
