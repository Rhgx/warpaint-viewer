import { useCallback, useEffect, useRef, useState } from 'react';

/** Two-step confirmation for destructive buttons: the first click arms, and the arm lapses after 3 seconds. */
export function useArmedConfirm(): [armed: boolean, arm: () => void, disarm: () => void] {
  const [armed, setArmed] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  const disarm = useCallback(() => {
    window.clearTimeout(timerRef.current);
    setArmed(false);
  }, []);

  const arm = useCallback(() => {
    window.clearTimeout(timerRef.current);
    setArmed(true);
    timerRef.current = window.setTimeout(disarm, 3000);
  }, [disarm]);

  // Reads the ref at cleanup so the timer pending at unmount is cleared, not the first render's.
  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  return [armed, arm, disarm];
}
