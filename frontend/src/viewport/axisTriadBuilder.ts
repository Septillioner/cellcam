import * as THREE from "three";
import { VIEWPORT_CONSTANTS } from "../config/constants";

export interface AxisTriadRig {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  syncFromCamera: (source: THREE.Camera) => void;
  dispose: () => void;
}

function hexCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, "0")}`;
}

function makeLabel(text: string, color: number): { sprite: THREE.Sprite; texture: THREE.Texture; material: THREE.SpriteMaterial } {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = hexCss(color);
  ctx.font = "700 44px Consolas, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 32, 34);

  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.setScalar(VIEWPORT_CONSTANTS.AXIS_TRIAD_LABEL_SCALE);
  sprite.renderOrder = 2;
  return { sprite, texture, material };
}

function addAxis(
  root: THREE.Group,
  direction: THREE.Vector3,
  color: number,
  label: string,
  geometries: THREE.BufferGeometry[],
  materials: THREE.Material[],
  textures: THREE.Texture[]
): void {
  const shaftLen = VIEWPORT_CONSTANTS.AXIS_TRIAD_SHAFT_LEN;
  const headLen = VIEWPORT_CONSTANTS.AXIS_TRIAD_HEAD_LEN;
  const segs = VIEWPORT_CONSTANTS.AXIS_TRIAD_RADIAL_SEGMENTS;
  const mat = new THREE.MeshBasicMaterial({ color });
  materials.push(mat);

  const shaftGeo = new THREE.CylinderGeometry(
    VIEWPORT_CONSTANTS.AXIS_TRIAD_SHAFT_RADIUS,
    VIEWPORT_CONSTANTS.AXIS_TRIAD_SHAFT_RADIUS,
    shaftLen,
    segs
  );
  geometries.push(shaftGeo);
  const shaft = new THREE.Mesh(shaftGeo, mat);
  shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  shaft.position.copy(direction).multiplyScalar(shaftLen * 0.5);
  root.add(shaft);

  const headGeo = new THREE.ConeGeometry(VIEWPORT_CONSTANTS.AXIS_TRIAD_HEAD_RADIUS, headLen, segs);
  geometries.push(headGeo);
  const head = new THREE.Mesh(headGeo, mat);
  head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  head.position.copy(direction).multiplyScalar(shaftLen + headLen * 0.5);
  root.add(head);

  const tag = makeLabel(label, color);
  textures.push(tag.texture);
  materials.push(tag.material);
  tag.sprite.position.copy(direction).multiplyScalar(VIEWPORT_CONSTANTS.AXIS_TRIAD_LABEL_OFFSET);
  root.add(tag.sprite);
}

/* Screen-corner XYZ triad; camera orientation follows the main viewport. */
export function buildAxisTriad(): AxisTriadRig {
  const scene = new THREE.Scene();
  const root = new THREE.Group();
  scene.add(root);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  addAxis(root, new THREE.Vector3(1, 0, 0), VIEWPORT_CONSTANTS.COLORS.AXIS_X, "X", geometries, materials, textures);
  addAxis(root, new THREE.Vector3(0, 1, 0), VIEWPORT_CONSTANTS.COLORS.AXIS_Y, "Y", geometries, materials, textures);
  addAxis(root, new THREE.Vector3(0, 0, 1), VIEWPORT_CONSTANTS.COLORS.AXIS_Z, "Z", geometries, materials, textures);

  const camera = new THREE.PerspectiveCamera(
    VIEWPORT_CONSTANTS.AXIS_TRIAD_CAM_FOV_DEG,
    1,
    0.1,
    10
  );
  camera.up.set(0, 0, 1);

  const offset = new THREE.Vector3();

  return {
    scene,
    camera,
    syncFromCamera(source: THREE.Camera) {
      camera.quaternion.copy(source.quaternion);
      camera.up.copy(source.up);
      offset.set(0, 0, VIEWPORT_CONSTANTS.AXIS_TRIAD_CAM_DIST).applyQuaternion(source.quaternion);
      camera.position.copy(offset);
      camera.updateMatrixWorld();
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
    },
  };
}
