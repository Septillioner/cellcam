import * as THREE from "three";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { SIM_CONSTANTS, VIEWPORT_CONSTANTS } from "../config/constants";
import type { WorkpieceConfig } from "../types/fanuc";

export interface LoadedWorkpiece {
  group: THREE.Group;
  applyConfig: (cfg: WorkpieceConfig) => void;
  dispose: () => void;
}

export function createWorkpieceFromBuffer(buffer: ArrayBuffer, config: WorkpieceConfig): LoadedWorkpiece {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const material = new THREE.MeshStandardMaterial({
    color: VIEWPORT_CONSTANTS.COLORS.WORKPIECE_DEFAULT,
    metalness: 0.45,
    roughness: 0.48,
    transparent: true,
    opacity: config.opacity,
    wireframe: config.wireframe,
    side: THREE.DoubleSide,
  });
  materials.push(material);

  if (config.format === "stl") {
    const loader = new STLLoader();
    const geo = loader.parse(buffer);
    geo.computeVertexNormals();
    geometries.push(geo);
    group.add(new THREE.Mesh(geo, material));
  } else {
    const text = new TextDecoder().decode(buffer);
    const loader = new OBJLoader();
    const obj = loader.parse(text);
    obj.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        geometries.push(mesh.geometry);
        mesh.material = material;
      }
    });
    group.add(obj);
  }

  const applyConfig = (cfg: WorkpieceConfig) => {
    group.visible = cfg.visible;
    group.position.set(cfg.x, cfg.y, cfg.z);
    group.rotation.set(
      cfg.rx * SIM_CONSTANTS.DEG_TO_RAD,
      cfg.ry * SIM_CONSTANTS.DEG_TO_RAD,
      cfg.rz * SIM_CONSTANTS.DEG_TO_RAD,
      "ZYX"
    );
    group.scale.setScalar(Math.max(0.001, cfg.scale));
    material.opacity = cfg.opacity;
    material.transparent = cfg.opacity < 0.99;
    material.wireframe = cfg.wireframe;
    material.needsUpdate = true;
  };

  applyConfig(config);

  return {
    group,
    applyConfig,
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
