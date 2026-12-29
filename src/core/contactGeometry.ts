import { common as c, type Vec3 } from '../config/commonParams';

// Shared swept-tip checks. Keep the original Rapier sampling and boundaries.
export function crossesBox(a: Vec3, b: Vec3, half: Vec3) {
  const inside = (p: Vec3) => Math.abs(p.x)<half.x && Math.abs(p.y)<half.y && Math.abs(p.z)<half.z;
  if (inside(a) || inside(b)) return false;
  let lo=0, hi=1;
  for (const k of ['x','y','z'] as const) {
    const d=b[k]-a[k];
    if (Math.abs(d)<1e-10) { if (Math.abs(a[k])>half[k]) return false; continue; }
    const t1=(-half[k]-a[k])/d, t2=(half[k]-a[k])/d;
    lo=Math.max(lo,Math.min(t1,t2)); hi=Math.min(hi,Math.max(t1,t2));
  }
  return lo < hi;
}
export function crossesBar(a: Vec3, b: Vec3, z: number) {
  const dist = (p: Vec3) => Math.hypot(p.x-Math.max(-.288,Math.min(.288,p.x)),p.y-c.barY,p.z-z);
  if (dist(a)<=c.barRadius || dist(b)<=c.barRadius) return false;
  for (let i=1;i<8;i++) {
    const t=i/8;
    if (dist({ x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t }) < c.barRadius) return true;
  }
  return false;
}
