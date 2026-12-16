import { useEffect, useState } from "react";
import { readSample } from "./byte-sample.js";

/** The real byte sample of the files being analysed (null until read, and for files with no readable bytes). */
export function useSample(files, active) {
  const [sample, setSample] = useState(null);
  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    readSample(files).then((s) => {
      if (live) setSample(s);
    });
    return () => {
      live = false;
      setSample(null);
    };
  }, [files, active]);
  return sample;
}
