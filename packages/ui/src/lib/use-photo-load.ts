"use client";

import { useEffect, useRef, useState } from "react";

/** How long a photo that failed to load waits before it is asked for once more. */
export const PHOTO_RETRY_MS = 1500;

/**
 * A photo's load, tried a second time before it counts as failed: a busy register answers 503 for a moment, and the
 * dish should not lose its photo for that. Give `key` to the img, so the retry is a new request, and `onError` to its
 * error event. `failed` is true once the second try fails too (or the photo has gone); a new `src` starts again.
 */
export function usePhotoLoad(src: string | null | undefined): { failed: boolean; key: string; onError: () => void } {
  const [state, setState] = useState<{ src: string | null | undefined; tries: number; failed: boolean }>({ src, tries: 0, failed: false });
  const current = state.src === src ? state : { src, tries: 0, failed: false };
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), [src]);
  const onError = () => {
    if (current.tries >= 1) return setState({ src, tries: current.tries, failed: true });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState({ src, tries: 1, failed: false }), PHOTO_RETRY_MS);
  };
  return { failed: current.failed, key: `${src ?? ""}#${current.tries}`, onError };
}
