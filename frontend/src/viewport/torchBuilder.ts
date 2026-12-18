import * as THREE from "three";
import { TORCH_CONSTANTS } from "../config/constants";

export interface TorchRig {
  root: THREE.Group;
  setScaleFromSpan: (spanMm: number) => void;
  dispose: () => void;
}

/* Builds a PBR MIG/MAG welding torch aligned with FANUC tool +Z pointing up from TCP wire tip. */
export function buildWeldingTorch(): TorchRig {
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

  const copperMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xd9864c, metalness: 0.85, roughness: 0.28 }));
  const nozzleMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xc2ccd6, metalness: 0.9, roughness: 0.22 }));
  const insulatorMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x252c36, metalness: 0.15, roughness: 0.72 }));
  const gripMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1e2530, metalness: 0.1, roughness: 0.8 }));
  const accentMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x2563eb, metalness: 0.25, roughness: 0.45 }));

  const zWireEnd = TORCH_CONSTANTS.WIRE_STICKOUT_MM;
  const zTipEnd = zWireEnd + TORCH_CONSTANTS.CONTACT_TIP_LEN_MM;
  const zNozzleEnd = zTipEnd + TORCH_CONSTANTS.NOZZLE_LEN_MM;
  const zCollarEnd = zNozzleEnd + TORCH_CONSTANTS.COLLAR_LEN_MM;

  const wireGeo = trackGeo(
    new THREE.CylinderGeometry(TORCH_CONSTANTS.WIRE_RADIUS_MM, TORCH_CONSTANTS.WIRE_RADIUS_MM, zWireEnd, 12)
  );
  const wireMesh = new THREE.Mesh(wireGeo, copperMat);
  wireMesh.rotation.x = Math.PI / 2;
  wireMesh.position.z = zWireEnd * 0.5;
  root.add(wireMesh);

  const tipGeo = trackGeo(
    new THREE.CylinderGeometry(
      TORCH_CONSTANTS.CONTACT_TIP_R1_MM,
      TORCH_CONSTANTS.CONTACT_TIP_R0_MM,
      TORCH_CONSTANTS.CONTACT_TIP_LEN_MM,
      TORCH_CONSTANTS.RADIAL_SEGMENTS
    )
  );
  const tipMesh = new THREE.Mesh(tipGeo, copperMat);
  tipMesh.rotation.x = Math.PI / 2;
  tipMesh.position.z = zWireEnd + TORCH_CONSTANTS.CONTACT_TIP_LEN_MM * 0.5;
  root.add(tipMesh);

  const nozzleProfile = [
    new THREE.Vector2(TORCH_CONSTANTS.NOZZLE_R0_MM, 0),
    new THREE.Vector2(TORCH_CONSTANTS.NOZZLE_R0_MM * 1.15, TORCH_CONSTANTS.NOZZLE_LEN_MM * 0.25),
    new THREE.Vector2(TORCH_CONSTANTS.NOZZLE_R1_MM, TORCH_CONSTANTS.NOZZLE_LEN_MM * 0.78),
    new THREE.Vector2(TORCH_CONSTANTS.NOZZLE_R1_MM, TORCH_CONSTANTS.NOZZLE_LEN_MM),
  ];
  const nozzleGeo = trackGeo(new THREE.LatheGeometry(nozzleProfile, TORCH_CONSTANTS.RADIAL_SEGMENTS));
  const nozzleMesh = new THREE.Mesh(nozzleGeo, nozzleMat);
  nozzleMesh.rotation.x = Math.PI / 2;
  nozzleMesh.position.z = zTipEnd;
  root.add(nozzleMesh);

  const collarGeo = trackGeo(
    new THREE.CylinderGeometry(
      TORCH_CONSTANTS.COLLAR_R_MM,
      TORCH_CONSTANTS.COLLAR_R_MM,
      TORCH_CONSTANTS.COLLAR_LEN_MM,
      TORCH_CONSTANTS.RADIAL_SEGMENTS
    )
  );
  const collarMesh = new THREE.Mesh(collarGeo, insulatorMat);
  collarMesh.rotation.x = Math.PI / 2;
  collarMesh.position.z = zNozzleEnd + TORCH_CONSTANTS.COLLAR_LEN_MM * 0.5;
  root.add(collarMesh);

  const neckPts: THREE.Vector3[] = [];
  const neckSteps = 14;
  for (let i = 0; i <= neckSteps; i++) {
    const t = (i / neckSteps) * TORCH_CONSTANTS.NECK_ANGLE_RAD;
    neckPts.push(
      new THREE.Vector3(
        TORCH_CONSTANTS.NECK_RADIUS_MM * (1 - Math.cos(t)),
        0,
        zCollarEnd + TORCH_CONSTANTS.NECK_RADIUS_MM * Math.sin(t)
      )
    );
  }
  const neckCurve = new THREE.CatmullRomCurve3(neckPts);
  const neckGeo = trackGeo(new THREE.TubeGeometry(neckCurve, 20, TORCH_CONSTANTS.NECK_R_MM, 16, false));
  root.add(new THREE.Mesh(neckGeo, copperMat));

  const endPt = neckPts[neckPts.length - 1];
  const endTangent = new THREE.Vector3(
    Math.sin(TORCH_CONSTANTS.NECK_ANGLE_RAD),
    0,
    Math.cos(TORCH_CONSTANTS.NECK_ANGLE_RAD)
  ).normalize();

  const handleGroup = new THREE.Group();
  handleGroup.position.copy(endPt);
  handleGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), endTangent);

  const accentLen = 8;
  const accentGeo = trackGeo(
    new THREE.CylinderGeometry(
      TORCH_CONSTANTS.HANDLE_R0_MM * 1.03,
      TORCH_CONSTANTS.HANDLE_R0_MM * 0.96,
      accentLen,
      TORCH_CONSTANTS.RADIAL_SEGMENTS
    )
  );
  const accentMesh = new THREE.Mesh(accentGeo, accentMat);
  accentMesh.position.y = accentLen * 0.5;
  handleGroup.add(accentMesh);

  const gripLen = TORCH_CONSTANTS.HANDLE_LEN_MM - accentLen;
  const gripGeo = trackGeo(
    new THREE.CylinderGeometry(
      TORCH_CONSTANTS.HANDLE_R1_MM,
      TORCH_CONSTANTS.HANDLE_R0_MM,
      gripLen,
      TORCH_CONSTANTS.RADIAL_SEGMENTS
    )
  );
  const gripMesh = new THREE.Mesh(gripGeo, gripMat);
  gripMesh.position.y = accentLen + gripLen * 0.5;
  handleGroup.add(gripMesh);
  root.add(handleGroup);

  const tcpTriad = new THREE.AxesHelper(24);
  root.add(tcpTriad);

  return {
    root,
    setScaleFromSpan(spanMm: number) {
      const targetLen = Math.max(36, Math.min(200, spanMm * 0.22));
      const s = targetLen / TORCH_CONSTANTS.TOTAL_LENGTH_MM;
      root.scale.setScalar(s);
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
