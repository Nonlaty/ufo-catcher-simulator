// SI units. Local +Z runs from feet to head, local +Y faces up when supine.
export const plush = {
  gravity: -9.81, mass: .04, headMass: .028, coreMass: .012, padMass: .004,
  torsoMass: .008, limbMass: .001, headCenter: { x: 0, y: .0355, z: .0225 },
  coreHalf: { x: .024, y: .026, z: .022 },
  padHalf: { x: .012, y: .035, z: .018 }, padOffset: .026,
  stroke: .012, padHz: 42, padDamping: .7,
  torsoCenter: { x: 0, y: .023, z: -.020 }, torsoHalf: { x: .025, y: .0225, z: .0225 },
  shieldX: -.10, shieldHeight: .070, shieldThickness: .004, pitY: -.25,
  headStart: .40, headMin: .152, headMassCrane: 1.2,
  pivotRadius: .015, armLength: .149, openAngle: Math.PI / 6, motorHz: 6, armComY:-.025,
  torque: .20, releaseTorque: .02, gantrySpeed: .16, downSpeed: .23, upSpeed: .19,
  lift: .15, downForce: 4, tripForce: 2.5, lag: .003,
  metalFriction: .35, siliconeFriction: .75, floorFriction: .30, plushFriction: .60,
  restitution: .15, azimuth: 0, prepSeconds: .8,
} as const;

export type PlushCase = 'A' | 'B' | 'C';
export type Cap = 'metal' | 'silicone';
export type PlushCount = 1 | 3;
