export interface GcodeArc {
  cx: number;
  cy: number;
  cz: number;
  clockwise: boolean;
  plane: string;
}

export interface GcodeMotion {
  code: string;
  x: number;
  y: number;
  z: number;
  feedMmPerMin: number;
  arc?: GcodeArc | null;
}

export interface GcodeLine {
  lineNumber: number;
  text: string;
  commented: boolean;
  kind: string;
  motion?: GcodeMotion | null;
}

export interface GcodeProgram {
  name: string;
  lines: GcodeLine[];
  warnings: string[];
}
