import * as THREE from 'three';

export function solidTexture(...rgba: [number, number, number, number]): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Uint8Array(rgba), 1, 1);
  texture.needsUpdate = true;
  return texture;
}

/** Shared 1x1 textures for unused sampler slots and constant inputs. */
export class ConstantTextures {
  private readonly dummy = solidTexture(0, 0, 0, 255);
  private readonly white = solidTexture(255, 255, 255, 255);
  private readonly half = solidTexture(128, 128, 128, 255);
  private readonly zero = solidTexture(0, 0, 0, 0);

  dummyTex(): THREE.DataTexture { return this.dummy; }
  constWhite(): THREE.DataTexture { return this.white; }
  constHalf(): THREE.DataTexture { return this.half; }
  constZero(): THREE.DataTexture { return this.zero; }

  dispose(): void {
    for (const texture of [this.dummy, this.white, this.half, this.zero]) texture.dispose();
  }
}
