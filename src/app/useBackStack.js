import { useCallback, useEffect, useRef } from "react";

const MARK = "bie-session";

/**
 * Gives the analysis and the report one history entry, so the browser Back button (and the Android back gesture)
 * returns to the landing page instead of leaving the app. `enter()` when a session starts, `leave()` for the
 * in-app buttons (Cancel, New file, Escape): they reset at once and then pop the entry that `enter()` pushed.
 */
export function useBackStack(reset) {
  const skipPops = useRef(0);

  useEffect(() => {
    const onPop = () => {
      if (skipPops.current > 0) {
        skipPops.current -= 1;
        return;
      }
      reset();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [reset]);

  const enter = useCallback(() => {
    const entry = { [MARK]: true };
    if (window.history.state && window.history.state[MARK]) window.history.replaceState(entry, "");
    else window.history.pushState(entry, "");
  }, []);

  const leave = useCallback(() => {
    reset();
    if (window.history.state && window.history.state[MARK]) {
      skipPops.current += 1;
      window.history.back();
    }
  }, [reset]);

  return { enter, leave };
}
