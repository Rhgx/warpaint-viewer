import { useEffect } from 'react';
import type { Viewer } from '../viewer/Viewer';
import { matchesMobileLayout } from '../device';
import type { MobilePanel } from '../ui/stage/MobileTabStrip';

interface UseMobileViewInsetOptions {
  viewer: Viewer | null;
  inspectorEl: HTMLElement | null;
  mobilePanel: MobilePanel;
  firstPersonActive: boolean;
}

export function useMobileViewInset({
  viewer,
  inspectorEl,
  mobilePanel,
  firstPersonActive,
}: UseMobileViewInsetOptions) {
  // Keep the weapon in the canvas area that an open mobile Controls panel leaves
  // uncovered. Measures the layout box, which the slide transform does not change.
  // First Person is a dependency only because it changes the sheet height.
  useEffect(() => {
    if (!viewer) return;
    const update = () => {
      const panel = mobilePanel === 'controls' && matchesMobileLayout() ? inspectorEl : null;
      if (!panel) viewer.setViewInset(0, 0);
      else if (window.matchMedia('(orientation: portrait)').matches) viewer.setViewInset(0, panel.offsetHeight);
      else viewer.setViewInset(panel.offsetWidth, 0);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [viewer, inspectorEl, mobilePanel, firstPersonActive]);
}
