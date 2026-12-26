import * as THREE from 'three';

import type { EmitterConfig, ParsedConstraint, ParsedForce, ParsedInit, ParsedOp, UnusualSystemDef } from './parse';
import type { HitboxJson } from './util';
import { parseConstraints, parseEmitters, parseFixedOrientation, parseForces, parseInitializers, parseOperators } from './parse';
import type { ParticleIndex, ParticleSheet } from './util';
import { colorFromArray, numOr, resolveParticleTexture, warnOnce } from './util';
import type { ControlPoint } from './controlPoint';
import { applyParticleConstraints } from './constraints';
import { addForce } from './forces';
import { biasCurve, lerp, smooth } from './math';
import { releaseOrientedMaterial, releaseParticleMaterial, takeOrientedMaterial, takeParticleMaterial } from './particleMaterialPool';
import type { SimParticle } from './simShared';
import { applyInitializer } from './simInitializers';
import { tmpC1, tmpV1 } from './simShared';

// Corner signs of an oriented sprite's quad, in the order its indices expect.
const QUAD_CORNERS = [-1, -1, 1, -1, -1, 1, 1, 1];
const accel = new THREE.Vector3();

interface ParticleAttributes {
  readonly position: THREE.BufferAttribute;
  readonly size: THREE.BufferAttribute;
  readonly alpha: THREE.BufferAttribute;
  readonly color: THREE.BufferAttribute;
  readonly frame: THREE.BufferAttribute;
  readonly rotation: THREE.BufferAttribute;
  readonly yaw: THREE.BufferAttribute;
  readonly uvRect: THREE.BufferAttribute;
}

export class SystemInstance {
  readonly name: string;
  readonly children: SystemInstance[] = [];
  // Points for sprites that face the camera, a mesh of quads for a fixed orientation.
  object: THREE.Points | THREE.Mesh | null = null;
  // Dynamic CP overrides over the effect's shared anchored table, written by this system's own
  // Set Control Point Positions op.
  private readonly cpOverrides = new Map<number, ControlPoint>();

  private geometry: THREE.BufferGeometry | null = null;
  private material: THREE.ShaderMaterial | null = null;
  // Handles to the geometry's per-particle attributes, flagged for upload each frame.
  private attributes: ParticleAttributes | null = null;

  // Set once the material's index entry resolves; null for materials without an embedded
  // sprite sheet (only particle/smoke1/smoke1_additive.vmt has one among the extracted VTFs).
  sheet: ParticleSheet | null = null;

  // The control point (-1 for world axes) a fixed orientation follows, null when facing the camera.
  private readonly orientationCp: number | null;
  private readonly vertsPerParticle: number;

  private inits: ParsedInit[];
  private ops: ParsedOp[];
  private forces: ParsedForce[];
  private constraints: ParsedConstraint[];
  private emitters: EmitterConfig[];
  private hasKillOp: boolean;
  private particles: SimParticle[];
  private slotCount: number;
  private uvRectsDirty = false;

  private defaultRadius: number;
  private defaultColor: THREE.Color;
  private defaultAlpha: number;
  private safeRadius: number;
  hitboxes: HitboxJson[];
  geometryToWorld: (point: THREE.Vector3) => THREE.Vector3;

  private systemAge = 0;
  private emitAccumulators: number[];
  private disposed = false;

  private readonly anchoredCp: (index: number) => ControlPoint;
  readonly getCp = (index: number): ControlPoint => this.cpOverrides.get(index) ?? this.anchoredCp(index);
  private createDynamicCp: (index: number) => ControlPoint;

  constructor(
    name: string,
    def: UnusualSystemDef,
    modelRadius: number,
    anchoredCp: (index: number) => ControlPoint,
    createDynamicCp: (index: number) => ControlPoint,
    particleIndex: ParticleIndex,
    hitboxes: HitboxJson[],
    geometryToWorld: (point: THREE.Vector3) => THREE.Vector3,
  ) {
    this.name = name;
    this.anchoredCp = anchoredCp;
    this.createDynamicCp = createDynamicCp;
    this.hitboxes = hitboxes;
    this.geometryToWorld = geometryToWorld;
    this.inits = parseInitializers(def.initializers);
    this.ops = parseOperators(def.operators);
    this.forces = parseForces(def.forces);
    this.constraints = parseConstraints(def.constraints);
    this.emitters = parseEmitters(def.emitters);
    // Source particles only die through decay operators.
    this.hasKillOp = this.ops.some((o) => o.kind === 'lifespanDecay' || o.kind === 'fadeAndKill');

    this.orientationCp = parseFixedOrientation(def.renderers);
    this.vertsPerParticle = this.orientationCp === null ? 1 : 4;

    this.defaultRadius = numOr(def.attributes.radius, 5);
    this.defaultColor = colorFromArray(def.attributes.color) ?? new THREE.Color(1, 1, 1);
    this.defaultAlpha = Array.isArray(def.attributes.color) ? numOr(def.attributes.color[3], 255) / 255 : 1;
    this.safeRadius = Math.max(1, modelRadius) * 2.5;

    const wantsParticles = def.renderers.length > 0 || this.emitters.length > 0 || this.inits.length > 0;
    this.slotCount = wantsParticles
      ? Math.max(1, Math.round(numOr(def.attributes.max_particles, 32)))
      : 0;
    this.emitAccumulators = this.emitters.map(() => 0);

    this.particles = Array.from({ length: this.slotCount }, () => ({
      alive: false,
      age: 0,
      lifetime: 0,
      systemAgeAtSpawn: 0,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      baseRadius: this.defaultRadius,
      alphaBase: this.defaultAlpha,
      rotationDeg: 0,
      yawDeg: 0,
      colorInit: this.defaultColor.clone(),
      rndFadeIn: 0,
      rndFadeOut: 0,
      rndLockStart: 0,
      rndLockEnd: 0,
      rndPhase: 0,
      uvRect: [0, 0, 1, 1],
    }));

    // Missing materials (index.json `missing`) draw nothing.
    const materialRef = def.attributes.material;
    const materialMissing = typeof materialRef === 'string' && particleIndex[materialRef]?.missing === true;

    if (def.renderers.length > 0 && this.slotCount > 0 && !materialMissing) {
      const n = this.slotCount * this.vertsPerParticle;
      const attributes: ParticleAttributes = {
        position: new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage),
        size: new THREE.BufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage),
        alpha: new THREE.BufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage),
        color: new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage),
        frame: new THREE.BufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage),
        rotation: new THREE.BufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage),
        yaw: new THREE.BufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage),
        uvRect: new THREE.BufferAttribute(new Float32Array(n * 4), 4),
      };
      // Default every slot to the full-texture rect so particles on
      // materials without a sheet (or before one resolves) sample normally.
      for (let i = 0; i < n; i++) attributes.uvRect.setXYZW(i, 0, 0, 1, 1);
      this.geometry = new THREE.BufferGeometry();
      this.geometry.setAttribute('position', attributes.position);
      this.geometry.setAttribute('aSize', attributes.size);
      this.geometry.setAttribute('aAlpha', attributes.alpha);
      this.geometry.setAttribute('aColor', attributes.color);
      this.geometry.setAttribute('aFrame', attributes.frame);
      this.geometry.setAttribute('aRotation', attributes.rotation);
      this.geometry.setAttribute('aUvRect', attributes.uvRect);
      this.attributes = attributes;

      if (this.orientationCp === null) {
        this.geometry.setAttribute('aYaw', attributes.yaw);
        this.material = takeParticleMaterial();
        this.object = new THREE.Points(this.geometry, this.material);
      } else {
        this.addQuads(this.geometry);
        this.material = takeOrientedMaterial();
        this.object = new THREE.Mesh(this.geometry, this.material);
      }
      this.object.name = name;
      this.object.frustumCulled = false;
      this.object.renderOrder = 2;

      void resolveParticleTexture(def.attributes.material).then(({ texture, frames, additive, sheet }) => {
        if (this.disposed || !this.material) return;
        this.material.uniforms.uMap.value = texture;
        this.material.uniforms.uFrames.value = frames;
        if (!additive) this.material.blending = THREE.NormalBlending;
        // Sheets and strip animation never co-occur in the extracted data, so one
        // `sheet` field on the system is unambiguous.
        this.sheet = sheet;
      });
    }
  }

  private addQuads(geometry: THREE.BufferGeometry) {
    const corners = new Float32Array(this.slotCount * 8);
    const indices = new Uint32Array(this.slotCount * 6);
    for (let i = 0; i < this.slotCount; i++) {
      const v = i * 4;
      corners.set(QUAD_CORNERS, i * 8);
      indices.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], i * 6);
    }
    geometry.setAttribute('aCorner', new THREE.BufferAttribute(corners, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  }

  // The quads span the control point's local Y and Z axes, so they face along its X (forward).
  private updateOrientation() {
    if (this.orientationCp === null || !this.material) return;
    const axisX = this.material.uniforms.uAxisX.value as THREE.Vector3;
    const axisY = this.material.uniforms.uAxisY.value as THREE.Vector3;
    if (this.orientationCp < 0) {
      // Source world Y and Z in the Y-up scene.
      axisX.set(0, 0, 1);
      axisY.set(0, 1, 0);
      return;
    }
    const quat = this.getCp(this.orientationCp).worldQuat;
    axisX.set(0, 1, 0).applyQuaternion(quat);
    axisY.set(0, 0, 1).applyQuaternion(quat);
  }

  private findDeadSlot(): number {
    for (let i = 0; i < this.particles.length; i++) if (!this.particles[i].alive) return i;
    return -1;
  }

  private spawnParticle(p: SimParticle, slotIndex: number) {
    p.alive = true;
    p.age = 0;
    p.lifetime = 1;
    p.systemAgeAtSpawn = this.systemAge;
    p.pos.set(0, 0, 0);
    p.vel.set(0, 0, 0);
    p.baseRadius = this.defaultRadius;
    p.alphaBase = this.defaultAlpha;
    p.rotationDeg = 0;
    p.yawDeg = 0;
    p.colorInit.copy(this.defaultColor);
    p.rndFadeIn = Math.random();
    p.rndFadeOut = Math.random();
    p.rndLockStart = Math.random();
    p.rndLockEnd = Math.random();
    p.rndPhase = Math.random();
    p.uvRect[0] = 0; p.uvRect[1] = 0; p.uvRect[2] = 1; p.uvRect[3] = 1;

    let anchorCp: ControlPoint | null = null;

    for (const init of this.inits) {
      const anchor = applyInitializer(init, p, this);
      if (anchor) anchorCp = anchor;
    }

    // Position initializers are all CP-relative; systems with no position
    // initializer at all (bare emitters) start at CP0.
    if (!anchorCp && p.pos.lengthSq() === 0) {
      const cp0 = this.getCp(0);
      p.pos.add(cp0.worldPos);
      anchorCp = cp0;
    }

    // Sanity clamp relative to the spawning control point, never the absolute
    // position (the control point itself may sit far from the model origin).
    if (anchorCp) {
      tmpV1.subVectors(p.pos, anchorCp.worldPos);
      if (tmpV1.length() > this.safeRadius) {
        tmpV1.setLength(this.safeRadius);
        p.pos.copy(anchorCp.worldPos).add(tmpV1);
      }
    }

    // Apply the path constraint once at spawn so the particle snaps onto the path instead of
    // flashing at its initializer's spawn point for a frame.
    applyParticleConstraints(p, this.constraints, this.getCp);

    if (this.attributes) {
      for (let k = 0; k < this.vertsPerParticle; k++) this.attributes.uvRect.set(p.uvRect, (slotIndex * this.vertsPerParticle + k) * 4);
      this.uvRectsDirty = true;
    }
  }

  // Carries every alive particle (and children) through a teleport: pos through the full
  // transform, vel through its rotation only, so none is left at the old position for a tick.
  applyRigidTransform(deltaM: THREE.Matrix4, deltaQuat: THREE.Quaternion) {
    for (const p of this.particles) {
      if (!p.alive) continue;
      p.pos.applyMatrix4(deltaM);
      p.vel.applyQuaternion(deltaQuat);
    }
    for (const child of this.children) child.applyRigidTransform(deltaM, deltaQuat);
  }

  update(dt: number) {
    this.systemAge += dt;

    for (let e = 0; e < this.emitters.length; e++) {
      const em = this.emitters[e];
      if (this.systemAge < em.startTime) continue;
      if (em.duration > 0 && this.systemAge > em.startTime + em.duration) continue;
      this.emitAccumulators[e] += em.rate * dt;
      while (this.emitAccumulators[e] >= 1) {
        this.emitAccumulators[e] -= 1;
        const idx = this.findDeadSlot();
        if (idx < 0) { this.emitAccumulators[e] %= 1; break; }
        this.spawnParticle(this.particles[idx], idx);
      }
    }

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      if (!p.alive) {
        this.writeVertex(i, p, 0, 0, tmpC1.set(0, 0, 0), 0);
        continue;
      }
      p.age += dt;

      // Lifespan Decay and Alpha Fade and Decay (C_OP_FadeAndKill) both kill at
      // age >= lifetime. A system with neither is immortal.
      if (this.hasKillOp && p.age >= p.lifetime) {
        p.alive = false;
        this.writeVertex(i, p, 0, 0, tmpC1.set(0, 0, 0), 0);
        continue;
      }

      const lifeFrac = THREE.MathUtils.clamp(p.age / p.lifetime, 0, 1);
      let alphaScale = 1;
      let radiusMult = 1;
      const frameColor = tmpC1.copy(p.colorInit);

      for (const op of this.ops) {
        switch (op.kind) {
          case 'movement': {
            const m = op.movement;
            accel.copy(m.gravity);
            for (const force of this.forces) addForce(accel, force, p.pos, this.getCp(force.cp));
            p.vel.addScaledVector(accel, dt);
            // Movement Basic drag is a per-tick factor at a 30 Hz reference (vel *= 1 - drag each tick),
            // not a per-second coefficient.
            p.vel.multiplyScalar(Math.pow(Math.max(0, 1 - m.drag), dt * 30));
            p.pos.addScaledVector(p.vel, dt);
            break;
          }
          case 'fadeAndKill': {
            const f = op.fadeAndKill;
            if (lifeFrac <= f.startFadeIn) {
              // Alpha stays at 1 before the fade-in.
            } else if (lifeFrac < f.endFadeIn) {
              const t = (lifeFrac - f.startFadeIn) / (f.endFadeIn - f.startFadeIn);
              alphaScale *= lerp(f.startAlphaFactor, 1, smooth(t));
            } else if (lifeFrac < f.startFadeOut) {
              // Holds at the post-fade-in value, 1.
            } else if (lifeFrac < f.endFadeOut) {
              const t = (lifeFrac - f.startFadeOut) / (f.endFadeOut - f.startFadeOut);
              alphaScale *= lerp(1, f.endAlphaFactor, smooth(t));
            }
            break;
          }
          case 'fadeIn': {
            const f = op.fade;
            const t = lerp(f.min, f.max, p.rndFadeIn);
            const T = f.proportional ? t * p.lifetime : t;
            if (T > 0 && p.age < T) alphaScale *= p.age / T;
            break;
          }
          case 'fadeOut': {
            const f = op.fade;
            const t = lerp(f.min, f.max, p.rndFadeOut);
            const T = f.proportional ? t * p.lifetime : t;
            if (T > 0) {
              const fadeStart = p.lifetime - T;
              if (p.age > fadeStart) {
                let k = THREE.MathUtils.clamp(1 - (p.age - fadeStart) / T, 0, 1);
                if (f.ease) k = smooth(k);
                alphaScale *= k;
              }
            }
            break;
          }
          case 'radiusScale': {
            const r = op.radiusScale;
            const span = Math.max(1e-4, r.endTime - r.startTime);
            let t = THREE.MathUtils.clamp((lifeFrac - r.startTime) / span, 0, 1);
            t = biasCurve(t, r.bias);
            if (r.ease) t = smooth(t);
            radiusMult *= lerp(r.start, r.end, t);
            break;
          }
          case 'colorFade': {
            const c = op.colorFade;
            const span = Math.max(1e-4, c.end - c.start);
            let t = THREE.MathUtils.clamp((lifeFrac - c.start) / span, 0, 1);
            if (c.ease) t = smooth(t);
            frameColor.lerp(c.color, t);
            break;
          }
          case 'spin': {
            const s = op.spin;
            if (s.stopTime <= 0 || p.age < s.stopTime) p.rotationDeg += s.rate * dt;
            else p.rotationDeg += s.rateMin * dt;
            break;
          }
          case 'lock': {
            // C_OP_PositionLock: particles follow the control point's frame-to-frame motion, fading off
            // between the start and end windows. This keeps the effect glued to the weapon.
            const l = op.lock;
            const cp = this.getCp(l.cp);
            const start = lerp(l.startMin, l.startMax, p.rndLockStart) * p.lifetime;
            const end = lerp(l.endMin, l.endMax, p.rndLockEnd) * p.lifetime;
            let s = 1;
            if (end > start && p.age > start) {
              s = THREE.MathUtils.clamp(1 - (p.age - start) / (end - start), 0, 1);
            }
            // Source takes the previous transform at the particle's creation time, so a particle born
            // this tick, already placed at the moved point, does not follow this tick's move.
            if (p.systemAgeAtSpawn === this.systemAge) s = 0;
            followControlPoint(p, cp, s, l.lockRot);
            break;
          }
          case 'lockToBone': {
            // C_OP_LockToBone keeps a particle at its spawn point on the hitbox it was created on.
            // The weapon is rigid with its control point, so following that point's motion and
            // rotation is the same transform. Strength fades between the lifetime fractions.
            const l = op.lockBone;
            let s = 1;
            if (l.fadeEnd > l.fadeStart && lifeFrac > l.fadeStart) {
              s = THREE.MathUtils.clamp(1 - (lifeFrac - l.fadeStart) / (l.fadeEnd - l.fadeStart), 0, 1);
            }
            followControlPoint(p, this.getCp(l.cp), s, true);
            break;
          }
          case 'oscillate': {
            // Approximates C_OP_OscillateVector as a sinusoidal wobble. Field 4 is ROTATION, the only
            // target in these files.
            const o = op.oscillate;
            const phase = (o.startPhase + p.rndPhase) * Math.PI * 2;
            if (o.field === 4) {
              const rate = lerp(o.rateMin[0], o.rateMax[0], p.rndPhase);
              const freq = lerp(o.freqMin[0], o.freqMax[0], p.rndPhase);
              p.rotationDeg += Math.sin(phase + p.age * freq * Math.PI * 2) * rate * o.multiplier * dt;
            } else {
              warnOnce(`osc-${o.field}`, `Oscillate Vector field ${o.field} not represented`);
            }
            break;
          }
        }
      }

      // Constraints run after every position-affecting operator has ticked
      // for the frame, matching the SDK's constraint pass ordering.
      applyParticleConstraints(p, this.constraints, this.getCp);

      this.writeVertex(i, p, p.baseRadius * radiusMult, p.alphaBase * alphaScale, frameColor, THREE.MathUtils.degToRad(p.rotationDeg), THREE.MathUtils.degToRad(p.yawDeg));
    }

    // A control point written here is read from the next tick on.
    for (const op of this.ops) {
      if (op.kind !== 'setCpPositions') continue;
      const s = op.setCpPositions;
      // The game sets the reference from its attachment every frame, so one this op overwrites
      // must not build on its last output.
      const ref = this.anchoredCp(s.offsetFromCp);
      for (const e of s.entries) {
        let cp = this.cpOverrides.get(e.cp);
        if (!cp) {
          cp = this.createDynamicCp(e.cp);
          this.cpOverrides.set(e.cp, cp);
        }
        tmpV1.set(e.location[0], e.location[1], e.location[2]);
        if (!s.worldSpace) tmpV1.applyQuaternion(ref.worldQuat);
        cp.worldPos.copy(ref.worldPos).add(tmpV1);
        cp.worldQuat.copy(ref.worldQuat);
      }
    }

    this.updateOrientation();
    if (this.attributes) {
      this.attributes.position.needsUpdate = true;
      this.attributes.size.needsUpdate = true;
      this.attributes.alpha.needsUpdate = true;
      this.attributes.color.needsUpdate = true;
      this.attributes.frame.needsUpdate = true;
      this.attributes.rotation.needsUpdate = true;
      this.attributes.yaw.needsUpdate = true;
      if (this.uvRectsDirty) {
        this.attributes.uvRect.needsUpdate = true;
        this.uvRectsDirty = false;
      }
    }

    for (const child of this.children) child.update(dt);
  }

  private writeVertex(i: number, p: SimParticle, radius: number, alpha: number, color: THREE.Color, rotationRad: number, yawRad = 0) {
    const { attributes, material } = this;
    if (!attributes || !material) return;
    // One playthrough of the sprite animation per particle lifetime.
    const frameCount = material.uniforms.uFrames.value as number;
    const frame = p.lifetime > 0 ? Math.min(frameCount - 1, (p.age / p.lifetime) * frameCount) : 0;
    const first = i * this.vertsPerParticle;
    for (let v = first; v < first + this.vertsPerParticle; v++) {
      attributes.position.setXYZ(v, p.pos.x, p.pos.y, p.pos.z);
      attributes.size.setX(v, radius * 2);
      attributes.alpha.setX(v, alpha);
      attributes.color.setXYZ(v, color.r, color.g, color.b);
      attributes.frame.setX(v, frame);
      attributes.rotation.setX(v, rotationRad);
      attributes.yaw.setX(v, yawRad);
    }
  }

  dispose() {
    this.disposed = true;
    this.geometry?.dispose();
    if (this.material) {
      if (this.orientationCp === null) releaseParticleMaterial(this.material);
      else releaseOrientedMaterial(this.material);
    }
    for (const child of this.children) child.dispose();
    // Sprite textures are cached at module level and shared across effects;
    // they are intentionally not disposed here.
  }
}

// Carries a particle with its control point's motion this tick, weighted by s (0..1).
function followControlPoint(p: SimParticle, cp: ControlPoint, s: number, withRotation: boolean) {
  if (s <= 0) return;
  if (withRotation) {
    tmpV1.subVectors(p.pos, cp.prevPos).applyQuaternion(cp.deltaQuat).add(cp.worldPos);
    p.pos.lerp(tmpV1, s);
    if (s >= 1) p.vel.applyQuaternion(cp.deltaQuat);
  } else {
    p.pos.addScaledVector(cp.deltaPos, s);
  }
}
