export type Vec3 = { x: number; y: number; z: number };
export type Quat = Vec3 & { w: number };
export type Pose = { position: Vec3; rotation: Quat };
export type Shape =
  | { kind: 'box'; half: Vec3; radius: number }
  | { kind: 'capsule'; halfHeight: number; radius: number };
export interface VisualPart {
  id: string;
  body: string;
  shape: Shape;
  visualShape?: Shape;
  visualOffset?: Vec3;
  offset: Vec3;
  rotation: Quat;
  color: number;
}
export const identity: Quat = { x: 0, y: 0, z: 0, w: 1 };
export const zero: Vec3 = { x: 0, y: 0, z: 0 };
export const common = {
  gravity: -9.81, lengthUnit: 1,
  barRadius: 0.012, barLength: 0.6, barY: 0.22, barZ: 0.082,
  boxHalf: { x: 0.06, y: 0.045, z: 0.09 }, boxRadius: 0.002,
  boxMass: 0.25, boxCom: { x: 0, y: -0.01, z: 0.015 },
  headMass: 1.2, pivot: 0.045, armLength: 0.2, armMass: 0.08,
  openAngle: 40 * Math.PI / 180, headStart: 0.60,
  gantrySpeed: 0.16, descendSpeed: 0.23, liftSpeed: 0.19,
  torque: 0.36, motorHz: 14,
  force: [4, 8, 12], trip: [3, 6.5, 10], lag: [0.0025, 0.004, 0.006],
  friction: { box: 0.35, silicone: 0.9, smooth: 0.25, claw: 0.22 },
  restitution: { box: 0.05, bar: 0.02, claw: 0 },
} as const;

export function axisAngle(axis: 'x' | 'y' | 'z', angle: number): Quat {
  const q = { ...identity, w: Math.cos(angle / 2) };
  q[axis] = Math.sin(angle / 2);
  return q;
}
