import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { GLStats } from './types';
import type { Pose, Shape, Vec3, VisualPart } from '../config/commonParams';
import { common } from '../config/commonParams';

export class SceneRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(38, 1, 0.1, 20);
  private readonly moving = new THREE.Group();
  private readonly bridge = new THREE.Group();
  private bridgeParts: VisualPart[] | null = null;
  private plushScene = false;
  private bodyGroups = new Map<string, THREE.Group>();
  private overlays: THREE.Object3D[] = [];
  private plushMarkers: THREE.Mesh[] = [];
  private showOverlay = false;
  private lastPoses: Record<string, Pose> = {};
  private readonly v = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly light = new THREE.DirectionalLight(0xfff1d6, 3);
  private resources: (THREE.BufferGeometry | THREE.Material)[] = [];
  private readonly resizeObserver: ResizeObserver;
  private resizeFrame: number | null = null;
  private dpr: number;
  private readonly lost: (event: Event) => void;
  private readonly restored: () => void;

  constructor(private readonly host: HTMLElement, log: (message: string, error?: boolean) => void) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2', { antialias: false, alpha: false });
    if (!context) throw new Error('WebGL2 is unavailable');
    this.renderer = new THREE.WebGLRenderer({ canvas, context, antialias: false });
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.scene.background = new THREE.Color(0x101827);
    this.camera.position.set(1.05, 0.85, 1.25);
    this.camera.lookAt(0, 0.12, 0);
    this.light.position.set(0.35, 1, 0.45);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    Object.assign(this.light.shadow.camera, { left: -0.5, right: 0.5, top: 0.5, bottom: -0.5, near: 0.1, far: 3 });
    this.light.shadow.camera.updateProjectionMatrix();
    this.light.shadow.bias = -0.0003;
    this.scene.add(this.light, new THREE.HemisphereLight(0xc4dcff, 0x46536a, 1.7), this.moving, this.bridge);
    this.lost = event => { event.preventDefault(); log('WebGL context lost', true); };
    this.restored = () => log('WebGL context restored');
    canvas.addEventListener('webglcontextlost', this.lost);
    canvas.addEventListener('webglcontextrestored', this.restored);
    host.append(canvas);
    this.createObjects();
    this.resizeObserver = new ResizeObserver(() => {
      if (this.resizeFrame !== null) return;
      this.resizeFrame = requestAnimationFrame(() => {
        this.resizeFrame = null;
        this.resize();
      });
    });
    this.resizeObserver.observe(host);
    this.resize();
  }

  private mesh(geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D, x: number, y: number, z: number) {
    this.resources.push(geometry, material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  private createObjects() {
    if (this.bridgeParts) {
      const geometry = (s: Shape): THREE.BufferGeometry => s.kind === 'capsule'
        ? new THREE.CapsuleGeometry(s.radius, 2*s.halfHeight, 6, 16)
        : s.radius ? new RoundedBoxGeometry(2*s.half.x, 2*s.half.y, 2*s.half.z, 3, s.radius)
          : new THREE.BoxGeometry(2*s.half.x, 2*s.half.y, 2*s.half.z);
      for (const part of this.bridgeParts) {
        let group = this.bodyGroups.get(part.body);
        if (!group) {
          group = new THREE.Group();
          this.bodyGroups.set(part.body, group);
          this.bridge.add(group);
        }
        const shield = this.plushScene && part.id === 'shield';
        const visual = this.mesh(geometry(part.visualShape ?? part.shape),
          new THREE.MeshStandardMaterial({ color: part.color, roughness: .55,
            transparent: shield, opacity: shield ? .12 : 1, depthWrite: !shield }), group, 0, 0, 0);
        visual.position.set(part.offset.x,part.offset.y,part.offset.z);
        if (part.visualOffset) visual.position.add(this.v.set(part.visualOffset.x,part.visualOffset.y,part.visualOffset.z));
        visual.quaternion.set(part.rotation.x,part.rotation.y,part.rotation.z,part.rotation.w);
        const wire = this.mesh(geometry(part.shape), new THREE.MeshBasicMaterial({ color: 0x61f4d1, wireframe: true, transparent: true, opacity: .65 }), group, 0, 0, 0);
        wire.position.set(part.offset.x,part.offset.y,part.offset.z);
        wire.quaternion.copy(visual.quaternion);
        wire.castShadow = false; wire.visible = this.showOverlay; this.overlays.push(wire);
        if (shield) {
          const geometryEdge = new THREE.EdgesGeometry(visual.geometry);
          const materialEdge = new THREE.LineBasicMaterial({ color: 0x9cdef5, transparent: true, opacity: .8 });
          this.resources.push(geometryEdge, materialEdge);
          const edge = new THREE.LineSegments(geometryEdge, materialEdge);
          edge.position.copy(visual.position); edge.quaternion.copy(visual.quaternion); group.add(edge);
        }
      }
      const markerFor = (body: string, position: {x:number;y:number;z:number}, radius: number) => {
        const marker = this.mesh(new THREE.SphereGeometry(radius, 12, 8), new THREE.MeshBasicMaterial({ color: 0xff4060 }), this.bodyGroups.get(body)!, position.x,position.y,position.z);
        marker.visible = this.showOverlay; marker.castShadow = false; this.overlays.push(marker);
      };
      if (this.plushScene) {
        for (const body of this.bodyGroups.keys()) if (body.endsWith('-core')) {
          const marker=this.mesh(new THREE.SphereGeometry(.003,12,8),new THREE.MeshBasicMaterial({color:0xff4060}),this.bridge,0,0,0);
          marker.visible=this.showOverlay; marker.castShadow=false;
          this.plushMarkers.push(marker); this.overlays.push(marker);
        }
      } else if (this.bodyGroups.has('box')) markerFor('box',common.boxCom,.006);
      this.syncPoses(this.lastPoses);
      return;
    }
    this.mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ color: 0x34465a, roughness: 0.85 }), this.scene, 0, 0, 0).rotation.x = -Math.PI / 2;
    for (const x of [-0.19, 0.19]) {
      const bar = this.mesh(new THREE.CapsuleGeometry(0.025, 0.48, 6, 16), new THREE.MeshStandardMaterial({ color: 0xaac5db, metalness: 0.65, roughness: 0.25 }), this.scene, x, 0.055, 0);
      bar.rotation.x = Math.PI / 2;
    }
    this.mesh(new THREE.BoxGeometry(0.16, 0.14, 0.14), new THREE.MeshStandardMaterial({ color: 0xffae48, roughness: 0.45 }), this.moving, 0, 0, 0);
  }

  private clearObjects() {
    for (const child of [...this.scene.children]) {
      if (child instanceof THREE.Mesh) this.scene.remove(child);
    }
    this.moving.clear();
    this.bridge.clear(); this.bodyGroups.clear(); this.overlays = []; this.plushMarkers=[];
    for (const resource of this.resources) resource.dispose();
    this.resources = [];
  }

  private resize() {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  setDpr(dpr: number) { this.dpr = dpr; this.resize(); }
  setBridge(parts: VisualPart[]) {
    this.clearObjects(); this.bridgeParts = parts; this.plushScene = false;
    this.camera.position.set(1.05,.9,1.25); this.camera.lookAt(0,.28,0);
    this.createObjects();
  }
  setPlush(parts: VisualPart[]) {
    this.clearObjects(); this.bridgeParts = parts; this.plushScene = true;
    this.camera.position.set(.60,.53,.72); this.camera.lookAt(0,.12,0);
    this.createObjects();
  }
  setOverlay(show: boolean) { this.showOverlay = show; for (const item of this.overlays) item.visible = show; }
  syncPlushCom(centers:Vec3[]) {
    this.plushMarkers.forEach((marker,i)=>{ const p=centers[i]; if (p) marker.position.set(p.x,p.y,p.z); });
  }
  syncPoses(current: Record<string, Pose>, previous?: Record<string, Pose>, alpha = 1) {
    this.lastPoses = current;
    for (const [id, group] of this.bodyGroups) {
      const end = current[id]; if (!end) continue;
      const start = previous?.[id] ?? end;
      group.position.set(start.position.x,start.position.y,start.position.z)
        .lerp(this.v.set(end.position.x,end.position.y,end.position.z),alpha);
      group.quaternion.set(start.rotation.x,start.rotation.y,start.rotation.z,start.rotation.w)
        .slerp(this.q.set(end.rotation.x,end.rotation.y,end.rotation.z,end.rotation.w),alpha);
    }
  }
  getDpr() { return this.dpr; }
  update(time: number) {
    this.moving.position.y = 0.14 + Math.sin(time * 1.6) * 0.025;
    this.moving.rotation.y = Math.sin(time * 0.8) * 0.45;
  }
  render() {
    const start = performance.now();
    this.renderer.render(this.scene, this.camera);
    return performance.now() - start;
  }
  stats(): GLStats {
    const { memory, render } = this.renderer.info;
    return { geometries: memory.geometries, textures: memory.textures, calls: render.calls };
  }
  disposeTest() {
    this.render();
    const before = this.stats();
    let maxGeometries = before.geometries;
    let maxTextures = before.textures;
    for (let i = 0; i < 10; i++) {
      this.clearObjects();
      this.createObjects();
      this.render();
      const stats = this.stats();
      maxGeometries = Math.max(maxGeometries, stats.geometries);
      maxTextures = Math.max(maxTextures, stats.textures);
    }
    return { before, after: this.stats(), maxGeometries, maxTextures };
  }
  dispose() {
    this.resizeObserver.disconnect();
    if (this.resizeFrame !== null) {
      cancelAnimationFrame(this.resizeFrame);
      this.resizeFrame = null;
    }
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', this.lost);
    canvas.removeEventListener('webglcontextrestored', this.restored);
    this.clearObjects();
    this.light.shadow.dispose();
    this.renderer.dispose();
    canvas.remove();
  }
}
