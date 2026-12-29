import type { ScenarioResult } from './types';

export function finishSuiteChecks(results: ScenarioResult[]) {
  if (results.length < 2) return;
  const [a,b]=results;
  const diff=Math.hypot(...['finalX','finalY','finalZ'].map(k=>Number(a.values[k])-Number(b.values[k])))*1000;
  b.values.repeatDiffMm=diff; b.checks.repeatability=diff<.5;
  b.passed=Object.values(b.checks).every(Boolean);
  const suiteResults=results.slice(2);
  for (let p=0;p<5;p++) {
    const strengths=[0,1,2].map(s=>suiteResults.find(r=>r.caseId==='A' && r.pattern===p && r.strength===s));
    if (strengths.every(Boolean)) {
      const [weak,mid,strong]=strengths as ScenarioResult[];
      const ordered=(key: 'stopForceN'|'downwardImpulseNs') => {
        const values=[weak,mid,strong].map(r=>r.values[key]);
        return values.every(v=>typeof v === 'number' && Number.isFinite(v)) &&
          Number(values[0])<Number(values[1]) && Number(values[1])<Number(values[2]);
      };
      const order=ordered('stopForceN') || ordered('downwardImpulseNs');
      for (const r of strengths as ScenarioResult[]) { r.checks.forceOrder=order; r.passed=Object.values(r.checks).every(Boolean); }
    }
  }
}
