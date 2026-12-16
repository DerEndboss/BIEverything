import { useCallback, useLayoutEffect, useState } from "react";

const KEY = "bie:theme";

function initialTheme() {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === "light" || saved === "dark" ? saved : "dark";
  } catch {
    return "dark";
  }
}

/** Dark by default. Only an active choice is stored (localStorage, no cookie). */
export function useTheme() {
  const [theme, setTheme] = useState(initialTheme);
  // layout effect: the canvas field reads the palette in a normal effect, which runs after this one
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const choose = useCallback((next) => {
    setTheme(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // private mode: the choice just does not persist
    }
  }, []);
  return [theme, choose];
}
