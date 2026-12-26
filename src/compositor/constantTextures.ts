import * as THREE from 'three';

export function solidTexture(...rgba: [number, number, number, number]): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array(rgba), 1, 1);
  texture.needsUpdate = true;
  return texture;
}

/** Shared 1x1 textures for unused sampler slots and constant inputs. */
export class ConstantTextures {
  readonly dummy = solidTexture(0, 0, 0, 255);
  readonly white = solidTexture(255, 255, 255, 255);
  readonly half = solidTexture(128, 128, 128, 255);
  readonly zero = solidTexture(0, 0, 0, 0);

  dispose(): void {
    for (const texture of [this.dummy, this.white, this.half, this.zero]) texture.dispose();
  }
}
