import * as THREE from 'three';
import type { Tf2Uniforms } from '../materialConfig';
import {
  moveStickerQuadToUv,
  stickerQuadCenter,
  type StickerPlacementQuad,
} from '../../editor/sticker/viewerStickerPlacement';
import { applyStickerPlacementToQuad, stickerCoverageQuad, stickerPlacementFromQuad } from '../../editor/sticker/stickerGeometry';
import {
  deriveStickerGizmoScreenCentre,
  hasUsableStickerGizmoScaleDirection,
  moveStickerQuadByUvDelta,
  rotateStickerQuadByDegrees,
  scaleStickerQuadAxisAroundCentre,
  scaleStickerQuadAroundCentre,
  stickerGizmoScreenAxisRatio,
  stickerGizmoFallbackHandles,
  stickerGizmoIntentForHandle,
  type StickerGizmoHandleKind,
  type StickerGizmoIntent,
  type StickerGizmoScreenPoint,
  type StickerGizmoTool,
  stickerGizmoTurnHandle,
} from '../../editor/sticker/stickerGizmo';
import { createStickerPreviewMaterial } from './stickerPreviewMaterial';
import { StickerGizmoChartResolver } from './stickerGizmoChart';

/** Controls the temporary UV-space sticker shown during an editor gesture. */
export interface StickerPreviewOptions {
  /** Optional linear specular mask paired with an ordinary sticker. */
  readonly specularUrl?: string | null;
  /** Active direct-manipulation affordance shown on the model. */
  readonly tool: StickerGizmoTool;
}

/** Cached compositor inputs used to move a selector-writing group sticker. */
export interface GroupStickerPreviewResources {
  readonly selectorBase: THREE.Texture;
  readonly endpointZero: THREE.Texture;
  readonly endpointOne: THREE.Texture;
  readonly levels: readonly [black: number, white: number, gamma: number];
}

/** A projected, visible sticker transform control. Client coordinates match pointer events. */
interface StickerGizmoHandle {
  readonly kind: StickerGizmoHandleKind;
  readonly clientX: number;
  readonly clientY: number;
}

/** Last projected gizmo controls, used for hit-testing and starting a drag. */
interface StickerGizmoState {
  readonly handles: readonly StickerGizmoHandle[];
  readonly centre: StickerGizmoScreenPoint;
}

export interface StickerGizmoDrag {
  readonly handle: StickerGizmoHandleKind;
  readonly intent: StickerGizmoIntent;
  readonly baseQuad: StickerPlacementQuad;
  readonly startClientX: number;
  readonly startClientY: number;
  /** Required by move; absent for screen-space scale/turn controls. */
  readonly startUv?: readonly [number, number];
  readonly centreClientX: number;
  readonly centreClientY: number;
  readonly handleClientX: number;
  readonly handleClientY: number;
  readonly startAngleRadians: number;
}

export interface StickerGizmoDragResult {
  readonly intent: StickerGizmoIntent;
  readonly quad: StickerPlacementQuad;
}

function configureStickerTexture(texture: THREE.Texture, colorSpace: THREE.ColorSpace): void {
  texture.colorSpace = colorSpace;
  texture.flipY = false; // Same convention as the composited weapon texture.
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
}

/** Edits the rectangle Source paints, then applies the same change to the authored corners so a skewed quad keeps its skew. */
function editPaintedSticker(
  quad: StickerPlacementQuad,
  edit: (painted: StickerPlacementQuad) => StickerPlacementQuad,
): StickerPlacementQuad {
  const next = edit(stickerCoverageQuad(quad));
  const { placement } = stickerPlacementFromQuad(next);
  return (placement && applyStickerPlacementToQuad(quad, placement)) ?? next;
}

/** What the overlay reads from the Viewer that owns it. */
export interface StickerOverlayHost {
  readonly canvas: HTMLCanvasElement;
  readonly scene: THREE.Scene;
  readonly centerGroup: THREE.Group;
  readonly tf2Uniforms: Tf2Uniforms;
  /** The array is replaced on every model load, so read it on each use. */
  readonly getPaintableMeshes: () => THREE.Mesh[];
  readonly getMaterialSide: () => THREE.Side;
  /** The camera the canvas renders with, already synced for the current projection. */
  readonly getActiveProjectionCamera: () => THREE.Camera;
  readonly invalidate: () => void;
  readonly isDisposed: () => boolean;
}

// The editor's sticker preview decal and transform gizmo. The Viewer owns the scene; this
// class adds and removes only its own preview meshes and SVG overlay, reading the rest via host.
export class StickerOverlay {
  private readonly host: StickerOverlayHost;
  private texLoader = new THREE.TextureLoader();
  private raycaster = new THREE.Raycaster();
  private pickNdc = new THREE.Vector2();

  // Preview is a copy of the actual weapon geometry, not a world-space plane. The fragment shader
  // maps each mesh UV back to the sticker's local UV, matching the placement that gets exported.
  private stickerPreviewMaterial: THREE.ShaderMaterial | null = null;
  private stickerPreviewMeshes: THREE.Mesh[] = [];
  private stickerPreviewTexture: THREE.Texture | null = null;
  private stickerPreviewSpecTexture: THREE.Texture | null = null;
  private stickerPreviewUrl: string | null = null;
  private stickerPreviewSpecUrl: string | null = null;
  private stickerPreviewMode: 'decal' | 'group' | null = null;
  private stickerPreviewLoadToken = 0;

  // The gizmo lives in an SVG sibling above the canvas so handles keep a recognisable screen size,
  // but every point comes from the weapon's UV geometry and transforms return authored UVs.
  private stickerGizmoQuad: StickerPlacementQuad | null = null;
  private stickerGizmoTool: StickerGizmoTool = 'move';
  private stickerGizmoState: StickerGizmoState | null = null;
  private stickerGizmoOverlay: SVGSVGElement | null = null;
  private stickerGizmoProjectionKey = '';
  private stickerGizmoPointerId: number | null = null;
  private readonly chartResolver: StickerGizmoChartResolver;

  constructor(host: StickerOverlayHost) {
    this.host = host;
    this.chartResolver = new StickerGizmoChartResolver({ getPaintableMeshes: () => this.host.getPaintableMeshes() });
    this.host.canvas.addEventListener('pointermove', this.onStickerGizmoPointerMove);
    this.host.canvas.addEventListener('pointerdown', this.onStickerGizmoPointerDown);
    // React captures editor drags on the canvas wrapper, so the matching up/cancel may miss the canvas.
    // Listening on window keeps cursor state in sync without competing with the gesture.
    window.addEventListener('pointerup', this.onStickerGizmoPointerUp);
    window.addEventListener('pointercancel', this.onStickerGizmoPointerUp);
  }

  private onStickerGizmoPointerMove = (event: PointerEvent) => {
    if (this.host.isDisposed() || !this.stickerGizmoQuad) {
      this.host.canvas.style.cursor = '';
      return;
    }
    const handle = this.hitTestStickerGizmo(event.clientX, event.clientY)?.kind;
    if (!handle) {
      if (this.stickerGizmoPointerId === null) this.host.canvas.style.cursor = '';
      return;
    }
    if (handle === 'move') {
      this.host.canvas.style.cursor = this.stickerGizmoPointerId !== null ? 'grabbing' : 'grab';
      return;
    }
    if (handle === 'rotate') {
      this.host.canvas.style.cursor = this.stickerGizmoPointerId !== null ? 'grabbing' : 'crosshair';
      return;
    }
    if (handle === 'scale-left' || handle === 'scale-right') {
      this.host.canvas.style.cursor = 'ew-resize';
      return;
    }
    if (handle === 'scale-top' || handle === 'scale-bottom') {
      this.host.canvas.style.cursor = 'ns-resize';
      return;
    }
    this.host.canvas.style.cursor = handle === 'scale-top-left' || handle === 'scale-bottom-right'
      ? 'nwse-resize'
      : 'nesw-resize';
  };

  private onStickerGizmoPointerDown = (event: PointerEvent) => {
    if (!this.stickerGizmoQuad || event.button !== 0) return;
    this.stickerGizmoPointerId = this.hitTestStickerGizmo(event.clientX, event.clientY) !== null ? event.pointerId : null;
    if (this.stickerGizmoPointerId !== null) this.onStickerGizmoPointerMove(event);
  };

  private onStickerGizmoPointerUp = (event: PointerEvent) => {
    if (this.stickerGizmoPointerId !== event.pointerId) return;
    this.stickerGizmoPointerId = null;
    this.host.canvas.style.cursor = '';
  };

  /**
   * Returns the first weapon surface under a viewport point, as the geometry's unmodified UV.
   * Weapon textures upload with `flipY = false`, so V increases downward in the image data.
   */
  pickWeaponUv(clientX: number, clientY: number): { uv: [number, number]; chartId: number | null } | null {
    if (this.host.isDisposed() || this.host.getPaintableMeshes().length === 0) return null;
    const rect = this.host.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0
      || clientX < rect.left || clientX > rect.right
      || clientY < rect.top || clientY > rect.bottom) return null;

    this.pickNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    // Input can arrive between renders, so refresh matrixWorld before hit-testing.
    this.host.scene.updateMatrixWorld(true);
    const camera = this.host.getActiveProjectionCamera();
    camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.pickNdc, camera);
    const hit = this.raycaster.intersectObjects<THREE.Mesh>(this.host.getPaintableMeshes(), false)[0];
    if (!hit?.uv || !Number.isFinite(hit.uv.x) || !Number.isFinite(hit.uv.y)) return null;
    return { uv: [hit.uv.x, hit.uv.y], chartId: this.chartResolver.chartIdForRaycastHit(hit) };
  }

  /**
   * Raycasts a pointer into a translated sticker destination without moving the camera.
   * The editor decides when to call it, normally during its placement gesture.
   */
  moveStickerQuadToClientPoint(
    quad: StickerPlacementQuad,
    clientX: number,
    clientY: number,
  ): StickerPlacementQuad | null {
    const hit = this.pickWeaponUv(clientX, clientY);
    if (hit) this.setStickerGizmoAnchorChart(hit.chartId);
    return hit ? editPaintedSticker(quad, (painted) => moveStickerQuadToUv(painted, hit.uv)) : null;
  }

  /**
   * Sets or clears the on-model transform controls for a sticker destination. Unlike
   * setStickerPreview it loads no image, so it suits a panel changing selection.
   */
  setStickerGizmo(quad: StickerPlacementQuad | null, tool: StickerGizmoTool = 'move'): void {
    const toolChanged = this.stickerGizmoTool !== tool;
    this.stickerGizmoQuad = quad && this.isUsableStickerQuad(quad) ? quad : null;
    this.stickerGizmoTool = tool;
    if (!this.stickerGizmoQuad || toolChanged) {
      this.stickerGizmoPointerId = null;
      this.host.canvas.style.cursor = '';
    }
    // Projection walks every paintable UV triangle. A live 2D edit already re-renders, which does
    // this work once; doing it here too scans the mesh twice per pointer move.
    this.host.invalidate();
  }

  /** Forget the selected physical UV copy when the edited sticker changes. */
  resetStickerGizmoAnchor(): void {
    this.chartResolver.clearAnchor();
    this.stickerGizmoProjectionKey = '';
    this.stickerGizmoState = null;
    this.stickerGizmoPointerId = null;
    this.host.canvas.style.cursor = '';
    this.host.invalidate();
  }

  /** Hit-test a viewport pointer against the compact, screen-space handles. */
  private hitTestStickerGizmo(clientX: number, clientY: number): StickerGizmoHandle | null {
    // Runs on pointer down, before InspectControls claims the gesture. Use only the last rendered
    // projection: a pointer down must not trigger a DOM read or a full UV-triangle walk.
    // Check only the active tool's precise controls, leaving empty canvas to InspectControls and
    // stopping inactive affordances from taking a drag.
    for (const handle of this.stickerGizmoState?.handles ?? []) {
      const radius = handle.kind === 'move' ? 11 : handle.kind === 'rotate' ? 12 : 10;
      if (Math.hypot(clientX - handle.clientX, clientY - handle.clientY) <= radius) return handle;
    }
    // The outline is visual context, not a drag target. Only the attached center grip is reserved,
    // so a click on an occluded body still goes to InspectControls.
    return null;
  }

  /**
   * Captures a transform baseline. Pass it back to updateStickerGizmoDrag(); the caller owns
   * pointer capture, so no inspect orbit starts underneath the drag.
   */
  beginStickerGizmoDrag(
    clientX: number,
    clientY: number,
    quad: StickerPlacementQuad,
  ): StickerGizmoDrag | null {
    if (!this.isUsableStickerQuad(quad)) return null;
    const handle = this.hitTestStickerGizmo(clientX, clientY);
    const centre = this.stickerGizmoState?.centre;
    if (!handle || !centre) return null;
    const startHit = handle.kind === 'move' ? this.pickWeaponUv(clientX, clientY) : null;
    if (startHit) this.setStickerGizmoAnchorChart(startHit.chartId);
    const startUv = startHit?.uv;
    // Only movement needs an initial UV hit. Screen-space scale and turn stay
    // active when their pointer leaves the weapon silhouette.
    if (handle.kind === 'move' && !startUv) return null;
    return {
      handle: handle.kind,
      intent: stickerGizmoIntentForHandle(handle.kind),
      baseQuad: quad,
      startClientX: clientX,
      startClientY: clientY,
      startUv,
      centreClientX: centre.x,
      centreClientY: centre.y,
      handleClientX: handle.clientX,
      handleClientY: handle.clientY,
      startAngleRadians: Math.atan2(clientY - centre.y, clientX - centre.x),
    };
  }

  /**
   * Applies a live gizmo drag and returns UV-space destination points.
   * Callers preview with setStickerPreview and commit one undoable edit on release.
   */
  updateStickerGizmoDrag(
    drag: StickerGizmoDrag,
    clientX: number,
    clientY: number,
    preserveAspect: boolean,
  ): StickerGizmoDragResult | null {
    if (drag.intent === 'rotate') {
      const nextAngle = Math.atan2(clientY - drag.centreClientY, clientX - drag.centreClientX);
      const delta = THREE.MathUtils.radToDeg(nextAngle - drag.startAngleRadians);
      return { intent: 'rotate', quad: editPaintedSticker(drag.baseQuad, (painted) => rotateStickerQuadByDegrees(painted, delta)) };
    }
    if (drag.intent === 'move') {
      const hit = this.pickWeaponUv(clientX, clientY);
      const { startUv } = drag;
      if (!hit || !startUv) return null;
      // A direct 3D move explicitly picks a physical surface. Carry that into the controls so they
      // follow across disconnected UV charts rather than staying on the starting island.
      this.setStickerGizmoAnchorChart(hit.chartId);
      return { intent: 'move', quad: editPaintedSticker(drag.baseQuad, (painted) => moveStickerQuadByUvDelta(painted, startUv, hit.uv)) };
    }
    const ratio = stickerGizmoScreenAxisRatio(
      { x: drag.centreClientX, y: drag.centreClientY },
      { x: drag.handleClientX, y: drag.handleClientY },
      { x: drag.startClientX, y: drag.startClientY },
      { x: clientX, y: clientY },
    );
    const axis = preserveAspect ? null
      : drag.handle === 'scale-left' || drag.handle === 'scale-right' ? 'x'
        : drag.handle === 'scale-top' || drag.handle === 'scale-bottom' ? 'y' : null;
    return {
      intent: 'scale',
      quad: editPaintedSticker(drag.baseQuad, (painted) => axis
        ? scaleStickerQuadAxisAroundCentre(painted, axis, ratio)
        : scaleStickerQuadAroundCentre(painted, ratio)),
    };
  }

  /**
   * Shows a temporary sticker in weapon UV space; the composed paint is unchanged. Callers
   * commit the returned quad from `moveStickerQuadToClientPoint` once the gesture completes.
   * Overlapping UV islands cannot be disambiguated by raycast, since Source draws the same
   * sticker on every face sharing those UVs.
   */
  setStickerPreview(textureUrl: string, quad: StickerPlacementQuad, options: StickerPreviewOptions): void {
    if (this.host.isDisposed() || !this.setStickerPreviewQuad(quad)) {
      this.clearStickerPreview();
      return;
    }
    this.setStickerGizmo(quad, options.tool);
    this.loadLitStickerPreviewTextures(textureUrl, options.specularUrl ?? null);
  }

  /**
   * Previews a group sticker from its original mask and cached selector endpoints. Moving it
   * changes only destination uniforms, so nearby stickers are not baked in.
   */
  setGroupStickerPreview(
    maskUrl: string,
    resources: GroupStickerPreviewResources,
    quad: StickerPlacementQuad,
    options: StickerPreviewOptions,
  ): void {
    if (this.host.isDisposed() || !this.setStickerPreviewQuad(quad)) {
      this.clearStickerPreview();
      return;
    }
    this.setStickerGizmo(quad, options.tool);
    const { uniforms } = this.stickerPreviewMaterial ??= createStickerPreviewMaterial(this.host.getMaterialSide(), this.host.tf2Uniforms);
    uniforms.uSelectorBase.value = resources.selectorBase;
    uniforms.uEndpointZero.value = resources.endpointZero;
    uniforms.uEndpointOne.value = resources.endpointOne;
    (uniforms.uGroupLevels.value as THREE.Vector3).fromArray(resources.levels);
    this.loadGroupStickerPreviewTexture(maskUrl, uniforms.uStickerMap);
  }

  /** Detach any decal preview from the model's shared material uniforms. */
  private resetStickerUniforms(): void {
    this.host.tf2Uniforms.uTf2StickerPreview.value = 0;
    this.host.tf2Uniforms.uTf2StickerMap.value = null;
    this.host.tf2Uniforms.uTf2StickerSpecMap.value = null;
    this.host.tf2Uniforms.uTf2StickerHasSpec.value = 0;
  }

  /** Drops the loaded preview textures and whatever still draws them. */
  private releaseStickerPreviewTextures(): void {
    this.teardownStickerPreviewMeshes();
    this.stickerPreviewTexture?.dispose();
    this.stickerPreviewSpecTexture?.dispose();
    this.stickerPreviewTexture = null;
    this.stickerPreviewSpecTexture = null;
    this.resetStickerUniforms();
  }

  private loadGroupStickerPreviewTexture(maskUrl: string, uStickerMap: THREE.IUniform<THREE.Texture | null>): void {
    if (maskUrl === this.stickerPreviewUrl && this.stickerPreviewMode === 'group' && this.stickerPreviewTexture) {
      // Position lives in shader uniforms, so a drag must not recreate every overlay mesh per pointer
      // event. Rebuild only if a model replacement removed them.
      if (this.stickerPreviewMeshes.length === 0) this.rebuildStickerPreviewMeshes();
      this.host.invalidate();
      return;
    }

    const token = ++this.stickerPreviewLoadToken;
    this.stickerPreviewUrl = maskUrl;
    this.stickerPreviewSpecUrl = null;
    this.stickerPreviewMode = 'group';
    this.releaseStickerPreviewTextures();
    uStickerMap.value = null;
    this.texLoader.loadAsync(maskUrl).then((texture) => {
      if (token !== this.stickerPreviewLoadToken) {
        texture.dispose();
        return;
      }
      configureStickerTexture(texture, THREE.NoColorSpace);
      this.stickerPreviewTexture = texture;
      uStickerMap.value = texture;
      this.rebuildStickerPreviewMeshes();
      this.host.invalidate();
    }).catch(() => {
      // A broken optional preview source must not leave stale artwork attached
      // to the model. The editor still retains its authored values.
      if (token !== this.stickerPreviewLoadToken) return;
      this.clearStickerPreview();
    });
  }

  private loadLitStickerPreviewTextures(textureUrl: string, specularUrl: string | null): void {
    if (textureUrl === this.stickerPreviewUrl
      && specularUrl === this.stickerPreviewSpecUrl
      && this.stickerPreviewMode === 'decal'
      && this.stickerPreviewTexture) {
      this.host.tf2Uniforms.uTf2StickerPreview.value = 1;
      this.host.tf2Uniforms.uTf2StickerMap.value = this.stickerPreviewTexture;
      this.host.tf2Uniforms.uTf2StickerSpecMap.value = this.stickerPreviewSpecTexture ?? this.stickerPreviewTexture;
      this.host.tf2Uniforms.uTf2StickerHasSpec.value = this.stickerPreviewSpecTexture ? 1 : 0;
      this.teardownStickerPreviewMeshes();
      this.host.invalidate();
      return;
    }

    const token = ++this.stickerPreviewLoadToken;
    this.stickerPreviewUrl = textureUrl;
    this.stickerPreviewSpecUrl = specularUrl;
    this.stickerPreviewMode = 'decal';
    this.releaseStickerPreviewTextures();

    const base = this.texLoader.loadAsync(textureUrl);
    const spec = specularUrl ? this.texLoader.loadAsync(specularUrl).catch(() => null) : Promise.resolve(null);
    void Promise.all([base, spec]).then(([texture, specular]) => {
      if (token !== this.stickerPreviewLoadToken) {
        texture.dispose();
        specular?.dispose();
        return;
      }
      configureStickerTexture(texture, THREE.SRGBColorSpace);
      if (specular) configureStickerTexture(specular, THREE.NoColorSpace);
      this.stickerPreviewTexture = texture;
      this.stickerPreviewSpecTexture = specular;
      this.host.tf2Uniforms.uTf2StickerMap.value = texture;
      this.host.tf2Uniforms.uTf2StickerSpecMap.value = specular ?? texture;
      this.host.tf2Uniforms.uTf2StickerHasSpec.value = specular ? 1 : 0;
      this.host.tf2Uniforms.uTf2StickerPreview.value = 1;
      this.host.invalidate();
    }).catch(() => {
      if (token !== this.stickerPreviewLoadToken) return;
      this.clearStickerPreview();
    });
  }

  /** Remove the temporary UV decal and release its GPU texture. */
  clearStickerPreview(): void {
    this.stickerPreviewLoadToken++;
    this.stickerPreviewUrl = null;
    this.stickerPreviewSpecUrl = null;
    this.stickerPreviewMode = null;
    this.releaseStickerPreviewTextures();
    if (this.stickerPreviewMaterial) {
      this.stickerPreviewMaterial.uniforms.uStickerMap.value = null;
      this.stickerPreviewMaterial.uniforms.uSelectorBase.value = null;
      this.stickerPreviewMaterial.uniforms.uEndpointZero.value = null;
      this.stickerPreviewMaterial.uniforms.uEndpointOne.value = null;
    }
    this.chartResolver.clearAnchor();
    this.setStickerGizmo(null);
  }

  private setStickerPreviewQuad(authored: StickerPlacementQuad): boolean {
    const quad = stickerCoverageQuad(authored);
    if (!this.isUsableStickerQuad(quad)) return false;
    const { uTf2StickerTl, uTf2StickerTr, uTf2StickerBl, uTf2StickerCenter } = this.host.tf2Uniforms;
    uTf2StickerTl.value.set(...quad.tl);
    uTf2StickerTr.value.set(...quad.tr);
    uTf2StickerBl.value.set(...quad.bl);
    uTf2StickerCenter.value.set(...stickerQuadCenter(quad));
    return true;
  }

  teardownStickerPreviewMeshes() {
    for (const mesh of this.stickerPreviewMeshes) this.host.centerGroup.remove(mesh);
    this.stickerPreviewMeshes = [];
  }

  private rebuildStickerPreviewMeshes() {
    this.teardownStickerPreviewMeshes();
    if (this.stickerPreviewMode !== 'group' || !this.stickerPreviewTexture || !this.stickerPreviewMaterial) return;
    this.stickerPreviewMaterial.side = this.host.getMaterialSide();
    for (const mesh of this.host.getPaintableMeshes()) {
      const preview = new THREE.Mesh(mesh.geometry, this.stickerPreviewMaterial);
      // Draw above the all-layer cue (1) and group cue (2), keeping normal depth testing.
      preview.renderOrder = 3;
      this.host.centerGroup.add(preview);
      this.stickerPreviewMeshes.push(preview);
    }
  }

  private isUsableStickerQuad(quad: StickerPlacementQuad): boolean {
    if (![quad.tl, quad.tr, quad.bl].every((uv) => Number.isFinite(uv[0]) && Number.isFinite(uv[1]))) return false;
    const axisX = new THREE.Vector2(quad.tr[0] - quad.tl[0], quad.tr[1] - quad.tl[1]);
    const axisY = new THREE.Vector2(quad.bl[0] - quad.tl[0], quad.bl[1] - quad.tl[1]);
    return Math.abs(axisX.cross(axisY)) >= 1e-8;
  }

  resetStickerUvTopology() {
    this.chartResolver.reset();
    this.stickerGizmoProjectionKey = '';
  }

  private setStickerGizmoAnchorChart(chartId: number | null) {
    if (this.chartResolver.selectAnchor(chartId)) {
      this.stickerGizmoProjectionKey = '';
      this.host.invalidate();
    }
  }

  private ensureStickerGizmoOverlay(): SVGSVGElement | null {
    if (this.stickerGizmoOverlay?.isConnected) return this.stickerGizmoOverlay;
    const host = this.host.canvas.parentElement;
    if (!host) return null;
    const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.setAttribute('focusable', 'false');
    overlay.style.cssText = 'position:absolute;inset:0;z-index:2;overflow:visible;pointer-events:none;';
    host.append(overlay);
    this.stickerGizmoOverlay = overlay;
    return overlay;
  }

  private hideStickerGizmoOverlay() {
    this.stickerGizmoState = null;
    // A reopened session can show the same quad and camera, so clear the projection key or the
    // hidden SVG looks unchanged.
    this.stickerGizmoProjectionKey = '';
    if (!this.stickerGizmoOverlay) return;
    this.stickerGizmoOverlay.replaceChildren();
    this.stickerGizmoOverlay.style.display = 'none';
  }

  private appendStickerGizmoElement(
    overlay: SVGSVGElement,
    name: string,
    attributes: Record<string, string>,
  ) {
    const element = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    overlay.append(element);
  }

  updateStickerGizmoOverlay() {
    const authored = this.stickerGizmoQuad;
    if (this.host.isDisposed() || !authored) {
      this.hideStickerGizmoOverlay();
      return;
    }
    const quad = stickerCoverageQuad(authored);
    const rect = this.host.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || this.host.getPaintableMeshes().length === 0) {
      this.hideStickerGizmoOverlay();
      return;
    }
    this.host.scene.updateMatrixWorld(true);
    const camera = this.host.getActiveProjectionCamera();
    camera.updateMatrixWorld();
    // Visible points need a UV-triangle lookup, so skip it during unrelated animated passes
    // (sheens, unusuals) when the camera, model, quad and viewport are unchanged.
    const key = [
      rect.left, rect.top, rect.width, rect.height,
      ...quad.tl, ...quad.tr, ...quad.bl,
      this.stickerGizmoTool,
      ...camera.matrixWorld.elements,
      ...camera.projectionMatrix.elements,
      ...this.host.centerGroup.matrixWorld.elements,
    ].join(',');
    if (key === this.stickerGizmoProjectionKey) return;
    this.stickerGizmoProjectionKey = key;
    const br: [number, number] = [quad.tr[0] + quad.bl[0] - quad.tl[0], quad.tr[1] + quad.bl[1] - quad.tl[1]];
    const centreUv = stickerQuadCenter(quad);
    const midpointUv = (first: readonly [number, number], second: readonly [number, number]): [number, number] => [
      (first[0] + second[0]) * 0.5,
      (first[1] + second[1]) * 0.5,
    ];
    const boundarySamples: readonly { kind: Exclude<StickerGizmoHandleKind, 'move' | 'rotate'>; uv: readonly [number, number] }[] = [
      { kind: 'scale-top-left', uv: quad.tl },
      { kind: 'scale-top', uv: midpointUv(quad.tl, quad.tr) },
      { kind: 'scale-top-right', uv: quad.tr },
      { kind: 'scale-right', uv: midpointUv(quad.tr, br) },
      { kind: 'scale-bottom-right', uv: br },
      { kind: 'scale-bottom', uv: midpointUv(quad.bl, br) },
      { kind: 'scale-bottom-left', uv: quad.bl },
      { kind: 'scale-left', uv: midpointUv(quad.tl, quad.bl) },
    ];
    const project = (point: THREE.Vector3 | null): StickerGizmoScreenPoint | null => {
      if (!point) return null;
      const ndc = point.clone().project(camera);
      if (!Number.isFinite(ndc.x) || !Number.isFinite(ndc.y) || ndc.z < -1 || ndc.z > 1) return null;
      const x = rect.left + (ndc.x + 1) * rect.width * 0.5;
      const y = rect.top + (1 - ndc.y) * rect.height * 0.5;
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom ? { x, y } : null;
    };
    const visibleChart = this.chartResolver.findVisibleChart(
      [centreUv, ...boundarySamples.map((sample) => sample.uv)],
      camera,
    );
    if (!visibleChart) {
      this.hideStickerGizmoOverlay();
      return;
    }
    const projected = visibleChart.points.map((sample) => project(sample.point));
    const [projectedCentre, ...projectedBoundary] = projected;
    const visibleBoundary = boundarySamples.map((sample, index) => ({ ...sample, point: projectedBoundary[index] ?? null }));
    // Direct manipulation must stay on the actual UV-space center. A boundary-derived substitute
    // looks plausible but puts the transform origin off the authored decal's center.
    // If another weapon detail covers the exact center, attach to the nearest visible sample on the
    // same chart. Scale and turn use it only as a screen-space origin; their UV math stays on the center.
    const gripPoint = deriveStickerGizmoScreenCentre(projectedCentre, centreUv, visibleBoundary);
    if (!gripPoint) {
      this.hideStickerGizmoOverlay();
      return;
    }
    const boundaryByKind = new Map(visibleBoundary.flatMap((sample) => sample.point ? [[sample.kind, sample.point] as const] : []));
    // A partial convex hull can join unrelated edge samples into a false triangle. Draw the outline
    // only when this chart supplies all four decal corners in authored order.
    const outlineCornerKinds = ['scale-top-left', 'scale-top-right', 'scale-bottom-right', 'scale-bottom-left'] as const;
    const outlinePoints = outlineCornerKinds.map((kind) => boundaryByKind.get(kind));
    const fullOutline = outlinePoints.every((point): point is StickerGizmoScreenPoint => point !== undefined)
      ? outlinePoints
      : [];
    const handle = (kind: StickerGizmoHandleKind, point: StickerGizmoScreenPoint): StickerGizmoHandle => ({
      kind,
      clientX: point.x,
      clientY: point.y,
    });
    const fallbackHandles = stickerGizmoFallbackHandles(gripPoint);
    // These grips all start at a visible sample on the selected chart, so they recover without
    // pretending an occluded boundary was projected onscreen.
    if (!hasUsableStickerGizmoScaleDirection(gripPoint, boundaryByKind.get('scale-right'))) {
      boundaryByKind.set('scale-right', fallbackHandles.x);
    }
    if (!hasUsableStickerGizmoScaleDirection(gripPoint, boundaryByKind.get('scale-bottom'))) {
      boundaryByKind.set('scale-bottom', fallbackHandles.y);
    }
    if (!hasUsableStickerGizmoScaleDirection(gripPoint, boundaryByKind.get('scale-bottom-right'))) {
      boundaryByKind.set('scale-bottom-right', fallbackHandles.uniform);
    }
    const activeHandleKinds: readonly StickerGizmoHandleKind[] = this.stickerGizmoTool === 'move'
      ? ['move']
      : this.stickerGizmoTool === 'scale'
        ? ['scale-top-left', 'scale-top', 'scale-top-right', 'scale-right', 'scale-bottom-right', 'scale-bottom', 'scale-bottom-left', 'scale-left']
        : ['rotate'];
    const topPoint = boundaryByKind.get('scale-top');
    const rotatePoint = topPoint ? stickerGizmoTurnHandle(gripPoint, topPoint) : fallbackHandles.turn;
    const activeHandles = activeHandleKinds.flatMap((kind) => {
      if (kind === 'move') return [handle(kind, gripPoint)];
      if (kind === 'rotate') return [handle(kind, rotatePoint)];
      const point = boundaryByKind.get(kind);
      // A center fallback can coincide with the only visible boundary point. That scale handle has no
      // screen direction and would always yield a ratio of one, so leave it out.
      if (!point || !hasUsableStickerGizmoScaleDirection(gripPoint, point)) return [];
      return [handle(kind, point)];
    });
    this.stickerGizmoState = { handles: activeHandles, centre: gripPoint };
    const overlay = this.ensureStickerGizmoOverlay();
    if (!overlay) return;
    overlay.style.display = '';
    overlay.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
    overlay.setAttribute('width', `${rect.width}`);
    overlay.setAttribute('height', `${rect.height}`);
    overlay.replaceChildren();
    const local = (point: StickerGizmoScreenPoint) => ({ x: point.x - rect.left, y: point.y - rect.top });
    const localOutline = fullOutline.map(local);
    if (localOutline.length === 4) {
      this.appendStickerGizmoElement(overlay, 'polyline', {
        points: [...localOutline, localOutline[0]].map((point) => `${point.x},${point.y}`).join(' '),
        fill: this.stickerGizmoTool === 'move' ? 'rgb(47 111 219 / 10%)' : 'none', stroke: '#8fb6ff', 'stroke-width': '1.5',
      });
    }
    if (this.stickerGizmoTool === 'turn') {
      const localCentre = local(gripPoint);
      const localRotate = local(rotatePoint);
      this.appendStickerGizmoElement(overlay, 'line', {
        x1: `${localCentre.x}`, y1: `${localCentre.y}`,
        x2: `${localRotate.x}`, y2: `${localRotate.y}`,
        stroke: '#d5a13b', 'stroke-width': '1.5',
      });
      this.appendStickerGizmoElement(overlay, 'circle', {
        cx: `${localRotate.x}`, cy: `${localRotate.y}`, r: '6', fill: '#1c1f24', stroke: '#d5a13b', 'stroke-width': '2',
      });
    } else if (this.stickerGizmoTool === 'scale') {
      const activeScaleHandles = new Map(
        activeHandles.map((handle) => [handle.kind, { x: handle.clientX, y: handle.clientY }] as const),
      );
      for (const kind of ['scale-top-left', 'scale-top-right', 'scale-bottom-right', 'scale-bottom-left'] as const) {
        const point = activeScaleHandles.get(kind);
        if (!point) continue;
        const localPoint = local(point);
        this.appendStickerGizmoElement(overlay, 'rect', {
          x: `${localPoint.x - 3.5}`, y: `${localPoint.y - 3.5}`, width: '7', height: '7', rx: '1', fill: '#1c1f24', stroke: '#83bfa5', 'stroke-width': '1.5',
        });
      }
      for (const kind of ['scale-top', 'scale-right', 'scale-bottom', 'scale-left'] as const) {
        const point = activeScaleHandles.get(kind);
        if (!point) continue;
        const localPoint = local(point);
        this.appendStickerGizmoElement(overlay, 'circle', {
          cx: `${localPoint.x}`, cy: `${localPoint.y}`, r: '2.75', fill: '#1c1f24', stroke: '#718496', 'stroke-width': '1.25',
        });
      }
    } else {
      const move = local(gripPoint);
      this.appendStickerGizmoElement(overlay, 'circle', { cx: `${move.x}`, cy: `${move.y}`, r: '6', fill: '#2f6fdb', stroke: '#d9e7ff', 'stroke-width': '1.5' });
      this.appendStickerGizmoElement(overlay, 'path', {
        d: `M ${move.x - 9} ${move.y} H ${move.x + 9} M ${move.x} ${move.y - 9} V ${move.y + 9}`,
        stroke: '#8fb6ff', 'stroke-width': '1.25', 'stroke-linecap': 'round',
      });
    }
  }

  /** Whether a gizmo handle is under the pointer, so InspectControls leaves the gesture to the editor. */
  shouldExcludeCameraPointer(event: PointerEvent): boolean {
    return this.stickerGizmoQuad !== null
      && this.hitTestStickerGizmo(event.clientX, event.clientY) !== null;
  }

  /** Drop the last projected controls, for example after a part was hidden or restored. */
  clearStickerGizmoState(): void {
    this.stickerGizmoState = null;
  }

  /** Re-attach a loaded group preview to the meshes of a newly loaded model. */
  rebuildStickerPreviewMeshesIfLoaded(): void {
    if (this.stickerPreviewTexture && this.stickerPreviewMaterial) this.rebuildStickerPreviewMeshes();
  }

  dispose(): void {
    this.host.canvas.removeEventListener('pointermove', this.onStickerGizmoPointerMove);
    this.host.canvas.removeEventListener('pointerdown', this.onStickerGizmoPointerDown);
    window.removeEventListener('pointerup', this.onStickerGizmoPointerUp);
    window.removeEventListener('pointercancel', this.onStickerGizmoPointerUp);
    this.host.canvas.style.cursor = '';
    this.clearStickerPreview();
    this.stickerGizmoOverlay?.remove();
    this.stickerGizmoOverlay = null;
    this.stickerPreviewMaterial?.dispose();
    this.stickerPreviewMaterial = null;
  }
}
