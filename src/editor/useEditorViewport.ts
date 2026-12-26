import { useEffect, useState } from 'react';
import type { Dispatch, PointerEvent as ReactPointerEvent, SetStateAction } from 'react';
import type { Viewer } from '../viewer/Viewer';
import { snapStickerRotationToCardinal, stickerPlacementFromQuad, stickerPlacementToQuad } from './sticker/stickerGeometry';
import { showStickerPreview } from './sticker/stickerPreview';
import { stickerQuadsEqual, type StickerPlacementQuad } from './sticker/viewerStickerPlacement';
import type { EditorCore } from './useEditorCore';
import type { PartsEditor } from './layers/usePartsEditor';
import type { StickerEditor } from './sticker/useStickerEditor';

interface UseEditorViewportOptions extends
  Pick<EditorCore, 'editorPreviewPending' | 'editorDefinitionGeneration' | 'setSessionStickerQuad'>,
  Pick<PartsEditor, 'groupAssignActive' | 'groupPointerRef' | 'setHoverBucket' | 'sampleEditorSurface' | 'toggleEditorGroup'> {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  viewerRef: React.RefObject<Viewer | null>;
  engineReady: boolean;
  editorTabActive: boolean;
  visibleDefinitionGeneration: number;
  setHintDismissed: Dispatch<SetStateAction<boolean>>;
  sticker: Pick<StickerEditor,
    | 'stickerTransformTool'
    | 'stickerAspectLocked'
    | 'modelPartPickingActive'
    | 'setHiddenModelPartCount'
    | 'selectedStickerTarget'
    | 'selectedStickerUsesComposedArtwork'
    | 'authoredStickerQuad'
    | 'activeGroupStickerResources'
    | 'stickerBaseSurfaceKey'
    | 'stickerDraftActive'
    | 'stickerSpecularUrl'
    | 'stickerPreviewSampling'
    | 'stickerSurfaceComposeKey'
    | 'stickerTextureUrl'
    | 'stickerBaseSurfaceRef'
    | 'stickerDraftRef'
    | 'stickerGestureRef'
    | 'stickerGizmoGestureRef'
    | 'modelPartPointerRef'
    | 'updateStickerDraft'
    | 'stickerPlacementActive'
    | 'stickerPartPickingActive'
    | 'previewStickerDraft'
  >;
}

/** Editor-to-canvas bridge: camera and selection modes on the viewer, the live sticker preview, and the pointer router. */
export function useEditorViewport({
  editorPreviewPending,
  editorDefinitionGeneration,
  setSessionStickerQuad,
  groupAssignActive,
  groupPointerRef,
  setHoverBucket,
  sampleEditorSurface,
  toggleEditorGroup,
  canvasRef,
  viewerRef,
  engineReady,
  editorTabActive,
  visibleDefinitionGeneration,
  setHintDismissed,
  sticker,
}: UseEditorViewportOptions) {
  const {
    stickerTransformTool,
    stickerAspectLocked,
    modelPartPickingActive,
    setHiddenModelPartCount,
    selectedStickerTarget,
    selectedStickerUsesComposedArtwork,
    authoredStickerQuad,
    activeGroupStickerResources,
    stickerBaseSurfaceKey,
    stickerDraftActive,
    stickerSpecularUrl,
    stickerPreviewSampling,
    stickerSurfaceComposeKey,
    stickerTextureUrl,
    stickerBaseSurfaceRef,
    stickerDraftRef,
    stickerGestureRef,
    stickerGizmoGestureRef,
    modelPartPointerRef,
    updateStickerDraft,
    stickerPlacementActive,
    stickerPartPickingActive,
    previewStickerDraft,
  } = sticker;
  const [editorSelectionHeld, setEditorSelectionHeld] = useState(false);
  const editorInteractionActive = groupAssignActive || stickerPlacementActive;
  if (!editorInteractionActive && editorSelectionHeld) setEditorSelectionHeld(false);

  // Paint-area selection uses Shift+click. Keep free-fly out and show the modifier through the cursor before the pointer reaches a part.
  useEffect(() => {
    const viewer = viewerRef.current;
    viewer?.setAdvancedCameraAvailable(!editorTabActive);
    viewer?.setEditorSelectionActive(editorInteractionActive);
    viewer?.setStickerPlacementActive(stickerPlacementActive);
    if (!editorInteractionActive) return;

    const updateSelectionModifier = (event: KeyboardEvent) => {
      if (event.key === 'Shift') setEditorSelectionHeld(event.type === 'keydown');
    };
    const clearSelectionModifier = () => setEditorSelectionHeld(false);
    window.addEventListener('keydown', updateSelectionModifier);
    window.addEventListener('keyup', updateSelectionModifier);
    window.addEventListener('blur', clearSelectionModifier);
    return () => {
      window.removeEventListener('keydown', updateSelectionModifier);
      window.removeEventListener('keyup', updateSelectionModifier);
      window.removeEventListener('blur', clearSelectionModifier);
    };
  }, [editorInteractionActive, editorTabActive, engineReady, stickerPlacementActive, viewerRef]);

  useEffect(() => {
    if (!editorSelectionHeld) setHoverBucket(null);
  }, [editorSelectionHeld, setHoverBucket]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const surface = stickerBaseSurfaceRef.current?.result;
    const quad = stickerDraftRef.current ?? authoredStickerQuad;
    const awaitingNormalComposition = !stickerPlacementActive
      && (editorPreviewPending || visibleDefinitionGeneration < editorDefinitionGeneration);
    const canPreview = (stickerPlacementActive || awaitingNormalComposition)
      && stickerBaseSurfaceKey === stickerSurfaceComposeKey
      && surface
      && stickerTextureUrl
      && quad;
    if (canPreview) {
      // Swap the material source first: the base recipe excludes only this sticker, so no old baked position shows.
      viewer.setStickerEditorBaseMap(surface.texture);
      showStickerPreview(viewer, quad, {
        groupResources: selectedStickerUsesComposedArtwork ? activeGroupStickerResources : null,
        textureUrl: stickerTextureUrl,
        specularUrl: stickerSpecularUrl,
        ...stickerPreviewSampling(),
        tool: stickerTransformTool,
      });
      if (!stickerPlacementActive || modelPartPickingActive) viewer.setStickerGizmo(null);
    } else {
      viewer.setStickerEditorBaseMap(null);
      viewer.clearStickerPreview();
      if (stickerPlacementActive && authoredStickerQuad && !modelPartPickingActive) {
        viewer.setStickerGizmo(authoredStickerQuad, stickerTransformTool);
      }
    }
  }, [
    authoredStickerQuad,
    activeGroupStickerResources,
    editorDefinitionGeneration,
    editorPreviewPending,
    engineReady,
    stickerBaseSurfaceKey,
    stickerDraftActive,
    selectedStickerUsesComposedArtwork,
    stickerPlacementActive,
    modelPartPickingActive,
    stickerSpecularUrl,
    stickerPreviewSampling,
    stickerSurfaceComposeKey,
    stickerTextureUrl,
    stickerTransformTool,
    visibleDefinitionGeneration,
    stickerDraftRef,
    stickerBaseSurfaceRef,
    viewerRef,
  ]);

  const beginEditorPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (stickerPartPickingActive && event.button === 0 && event.target === canvasRef.current) {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      groupPointerRef.current = null;
      stickerGestureRef.current = null;
      stickerGizmoGestureRef.current = null;
      updateStickerDraft(null);
      setHoverBucket(null);
      setHintDismissed(true);
      const pick = viewerRef.current?.pickModelPartAt(event.clientX, event.clientY) ?? null;
      viewerRef.current?.setModelPartHover(pick);
      modelPartPointerRef.current = {
        pointerId: event.pointerId,
        captureTarget: event.currentTarget,
        x: event.clientX,
        y: event.clientY,
        moved: false,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    // The last drag's draft is newer than the authored quad until its commit arrives.
    const currentQuad = stickerDraftRef.current ?? authoredStickerQuad;
    if (stickerPlacementActive && event.button === 0 && event.target === canvasRef.current
      && currentQuad) {
      const viewer = viewerRef.current;
      const drag = viewer?.beginStickerGizmoDrag(event.clientX, event.clientY, currentQuad);
      if (drag) {
        event.preventDefault();
        event.stopPropagation();
        // Explicit ownership for later canvas listeners; the viewer reserves the same native layer as a backstop.
        event.nativeEvent.stopImmediatePropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        stickerGizmoGestureRef.current = {
          pointerId: event.pointerId,
          drag,
          preserveAspect: event.shiftKey ? !stickerAspectLocked : stickerAspectLocked,
          base: currentQuad,
          latest: currentQuad,
        };
        return;
      }
    }
    if (stickerPlacementActive && event.shiftKey && event.button === 0
      && event.target === canvasRef.current && currentQuad) {
      const moved = viewerRef.current?.moveStickerQuadToClientPoint(
        currentQuad,
        event.clientX,
        event.clientY,
      );
      if (!moved) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      stickerGestureRef.current = {
        pointerId: event.pointerId,
        base: currentQuad,
        latest: moved,
      };
      previewStickerDraft(moved);
      updateStickerDraft(moved);
      return;
    }
    if (!groupAssignActive || !event.shiftKey || event.button !== 0 || event.target !== canvasRef.current) return;
    groupPointerRef.current = { x: event.clientX, y: event.clientY, moved: false };
  };

  const previewEditorSurface = (event: ReactPointerEvent<HTMLDivElement>) => {
    const modelPartGesture = modelPartPointerRef.current;
    if (modelPartGesture && modelPartGesture.pointerId === event.pointerId) {
      if (Math.hypot(event.clientX - modelPartGesture.x, event.clientY - modelPartGesture.y) > 4) {
        modelPartGesture.moved = true;
      }
      const pick = viewerRef.current?.pickModelPartAt(event.clientX, event.clientY) ?? null;
      viewerRef.current?.setModelPartHover(pick);
      return;
    }
    if (stickerPartPickingActive && event.target === canvasRef.current) {
      const pick = viewerRef.current?.pickModelPartAt(event.clientX, event.clientY) ?? null;
      viewerRef.current?.setModelPartHover(pick);
      return;
    }
    const gizmoGesture = stickerGizmoGestureRef.current;
    if (gizmoGesture && gizmoGesture.pointerId === event.pointerId) {
      const dragged = viewerRef.current?.updateStickerGizmoDrag(
        gizmoGesture.drag,
        event.clientX,
        event.clientY,
        gizmoGesture.preserveAspect,
      );
      if (dragged) {
        let nextQuad = dragged;
        if (gizmoGesture.drag.handle === 'rotate' && !event.shiftKey) {
          const read = stickerPlacementFromQuad(dragged);
          if (read.editable && read.placement) {
            nextQuad = stickerPlacementToQuad({
              ...read.placement,
              rotation: snapStickerRotationToCardinal(read.placement.rotation),
            });
          }
        }
        gizmoGesture.latest = nextQuad;
        previewStickerDraft(nextQuad);
        updateStickerDraft(nextQuad);
      }
      return;
    }
    const stickerGesture = stickerGestureRef.current;
    if (stickerGesture && stickerGesture.pointerId === event.pointerId) {
      const moved = viewerRef.current?.moveStickerQuadToClientPoint(
        stickerGesture.base,
        event.clientX,
        event.clientY,
      );
      if (moved) {
        stickerGesture.latest = moved;
        previewStickerDraft(moved);
        updateStickerDraft(moved);
      }
      return;
    }
    if (!groupAssignActive || event.target !== canvasRef.current) return;
    if (!event.shiftKey) {
      groupPointerRef.current = null;
      setHoverBucket(null);
      return;
    }
    const start = groupPointerRef.current;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) start.moved = true;
    sampleEditorSurface(event.clientX, event.clientY);
  };

  // Ends a sticker drag: commit the quad if it moved, else drop the draft unless its own commit is still settling.
  const endStickerGesture = (gesture: { base: StickerPlacementQuad; latest: StickerPlacementQuad }) => {
    if (!stickerQuadsEqual(gesture.latest, gesture.base)
      && selectedStickerTarget?.editable) {
      if (!setSessionStickerQuad(selectedStickerTarget.target, gesture.latest)) updateStickerDraft(null);
    } else if (!authoredStickerQuad || stickerQuadsEqual(gesture.latest, authoredStickerQuad)) {
      updateStickerDraft(null);
    }
  };

  const finishEditorPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    const modelPartGesture = modelPartPointerRef.current;
    if (modelPartGesture && modelPartGesture.pointerId === event.pointerId) {
      const moved = modelPartGesture.moved
        || Math.hypot(event.clientX - modelPartGesture.x, event.clientY - modelPartGesture.y) > 4;
      const viewer = viewerRef.current;
      modelPartPointerRef.current = null;
      event.preventDefault();
      event.stopPropagation();
      const pick = viewer?.pickModelPartAt(event.clientX, event.clientY) ?? null;
      const count = !moved && event.button === 0 && pick ? viewer?.toggleModelPart(pick) : null;
      if (count !== null && count !== undefined) setHiddenModelPartCount(count);
      viewer?.setModelPartHover(stickerPartPickingActive ? pick : null);
      return;
    }
    const gizmoGesture = stickerGizmoGestureRef.current;
    if (gizmoGesture && gizmoGesture.pointerId === event.pointerId) {
      stickerGizmoGestureRef.current = null;
      endStickerGesture(gizmoGesture);
      return;
    }
    const stickerGesture = stickerGestureRef.current;
    if (stickerGesture && stickerGesture.pointerId === event.pointerId) {
      stickerGestureRef.current = null;
      endStickerGesture(stickerGesture);
      return;
    }
    const start = groupPointerRef.current;
    groupPointerRef.current = null;
    if (!groupAssignActive || !event.shiftKey || !start || start.moved || event.button !== 0 || event.target !== canvasRef.current) return;
    const sampled = sampleEditorSurface(event.clientX, event.clientY);
    if (sampled && sampled.bucket > 0) toggleEditorGroup(sampled.bucket);
  };

  const cancelEditorPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    groupPointerRef.current = null;
    if (modelPartPointerRef.current?.pointerId === event.pointerId) {
      modelPartPointerRef.current = null;
      viewerRef.current?.clearModelPartHover();
    }
    if (stickerGizmoGestureRef.current?.pointerId === event.pointerId) {
      stickerGizmoGestureRef.current = null;
      updateStickerDraft(null);
    }
    if (stickerGestureRef.current?.pointerId === event.pointerId) {
      stickerGestureRef.current = null;
      updateStickerDraft(null);
    }
  };

  const canvasHandlers = {
    onPointerDownCapture: beginEditorPointer,
    onPointerMoveCapture: previewEditorSurface,
    onPointerUpCapture: finishEditorPointer,
    onPointerCancelCapture: cancelEditorPointer,
    onPointerLeave: () => {
      groupPointerRef.current = null;
      if (!modelPartPointerRef.current) viewerRef.current?.clearModelPartHover();
      if (groupAssignActive) setHoverBucket(null);
    },
  };

  return { editorSelectionHeld, editorInteractionActive, canvasHandlers };
}
