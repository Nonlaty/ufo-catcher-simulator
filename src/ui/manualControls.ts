import { common as c } from '../config/commonParams';
import type { CraneCommand } from '../core/types';

export class ManualControls {
  private held = new Set<string>();
  private enabled = false;
  private closed = false;
  private x = 0;
  private z = 0;
  private readonly panel: HTMLElement;
  private readonly listeners = new AbortController();
  constructor(host: HTMLElement, private readonly reset: () => void) {
    this.panel = document.createElement('section');
    this.panel.className = 'manual-controls'; this.panel.hidden = true;
    this.panel.innerHTML = ['X-','X+','Z-','Z+','Descend','Close/Open','Lift','Reset'].map(k=>`<button type="button" data-key="${k}">${k}</button>`).join('');
    host.append(this.panel);
    for (const button of this.panel.querySelectorAll<HTMLButtonElement>('button')) {
      const key = button.dataset.key!;
      button.addEventListener('pointerdown', event => {
        event.preventDefault(); button.setPointerCapture(event.pointerId); this.press(key);
      });
      for (const event of ['pointerup','pointercancel','lostpointercapture']) button.addEventListener(event,()=>this.held.delete(key));
      button.addEventListener('click', event => { if (event.detail === 0) { this.press(key); this.held.delete(key); } });
    }
    const map: Record<string,string> = { ArrowLeft:'X-',a:'X-',ArrowRight:'X+',d:'X+',ArrowUp:'Z-',w:'Z-',ArrowDown:'Z+',s:'Z+', ' ':'Descend',c:'Close/Open',r:'Reset',l:'Lift' };
    window.addEventListener('keydown', event => {
      if (!this.enabled || (event.target instanceof HTMLElement && ['INPUT','SELECT','TEXTAREA'].includes(event.target.tagName))) return;
      const key = map[event.key] ?? map[event.key.toLowerCase()];
      if (key) { event.preventDefault(); if (!event.repeat) this.press(key); }
    }, { signal: this.listeners.signal });
    window.addEventListener('keyup', event => { const key = map[event.key] ?? map[event.key.toLowerCase()]; if (key) this.held.delete(key); }, { signal: this.listeners.signal });
    window.addEventListener('blur',()=>this.held.clear(), { signal: this.listeners.signal });
  }
  private press(key: string) {
    if (this.held.has(key)) return;
    this.held.add(key);
    if (key === 'Close/Open') this.closed = !this.closed;
    if (key === 'Reset') { this.x=0; this.z=0; this.closed=false; this.held.clear(); this.reset(); }
  }
  enable(on: boolean) { this.enabled=on; this.panel.hidden=!on; this.held.clear(); }
  dispose() { this.listeners.abort(); this.panel.remove(); this.held.clear(); }
  command(dt: number): CraneCommand {
    this.x = Math.max(-.3,Math.min(.3,this.x + ((this.held.has('X+')?1:0)-(this.held.has('X-')?1:0))*c.gantrySpeed*dt));
    this.z = Math.max(-.25,Math.min(.25,this.z + ((this.held.has('Z+')?1:0)-(this.held.has('Z-')?1:0))*c.gantrySpeed*dt));
    return { x: this.x,z: this.z,y: this.held.has('Descend')?'down':this.held.has('Lift')?'up':'hold',
      left: this.closed?0:c.openAngle,right: this.closed?0:c.openAngle,strength: 1 };
  }
}
