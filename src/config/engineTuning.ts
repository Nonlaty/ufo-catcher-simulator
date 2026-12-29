export type Stage = 'A' | 'B';
export type ClawThickness = 2 | 5;
export type Strength = 0 | 1 | 2;
export const joltVersions = { wrapper: '1.1.2', core: '5.7.0', coreCommit: '1a14e5e68d25c425a70fd1f04dcad21339176615' } as const;
export function joltTuning(stage: Stage, thickness: ClawThickness) {
  return {
    stage, thickness: stage === 'A' ? 2 as const : thickness,
    ...(stage === 'B' ? { velocitySteps:14, positionSteps:4, penetrationSlop:.0005,
      speculativeDistance:.002, baumgarte:.15, restitutionVelocity:.8, jointVelocitySteps:24, jointPositionSteps:8,
      sleepThreshold:.005, enhancedEdges:true } : {}),
    armMass:stage === 'A' ? .08 : .22, armature:stage === 'A' ? 0 : .0005,
  };
}
export const apiNotes = [
  'Rapier 0.21.0: modifySolverContacts 非対応。接触ペア別の摩擦上書きは不可。',
  '裸爪 vs シリコンバーは Max 優先（0.90、P3/P4 では摂動倍率を適用）。',
  '個別スリープ閾値の公開 setter なし。操作中 wakeUp()、箱は通常の自動スリープを使用。',
];
export function tuning(stage: Stage, thickness: ClawThickness) {
  return {
    stage, thickness: stage === 'A' ? 2 as const : thickness,
    ...(stage === 'B' ? { normalizedAllowedLinearError: 0.0005, normalizedPredictionDistance: 0.002, numSolverIterations: 10, additionalIterations: 8 } : {}),
    armMass: stage === 'A' ? 0.08 : 0.22,
    armature: stage === 'A' ? 0 : 5e-4,
    frictionRules: { box: 'Average', silicone: 'Max', smooth: 'Min', claw: 'Min' },
    apiNotes,
  };
}
