"use client";

import { ComboField, TextField, type ComboFieldProps, type ComboSuggestion } from "@sail/ui";
import { useEffect, useRef, useState } from "react";
import type { ApiClient } from "@/lib/api";

const MIN_CHARS = 3;
const DEBOUNCE_MS = 250;

type Props = Omit<ComboFieldProps, "suggestions" | "onChoose"> & {
  api: ApiClient;
  /** The merchant's `address_lookup`: off, the field is the plain text field it always was. */
  lookup: boolean;
};

/**
 * An address field that suggests Singapore addresses as someone types, when the server has address lookup on. What is
 * typed is always kept as typed; a suggestion fills the field only when chosen. A failed or slow lookup shows nothing.
 */
export function AddressField({ api, lookup, ...props }: Props) {
  const chosen = useRef<string | null>(null);
  const suggestions = useAddressSuggestions(api, lookup ? props.value : "", chosen);
  if (!lookup) {
    const { value, onChange, ...rest } = props;
    return <TextField {...rest} value={value} onChange={onChange} />;
  }
  return <ComboField {...props} suggestions={suggestions} onChoose={(s) => (chosen.current = s.label)} />;
}

/**
 * Suggestions for the text, asked for 250 ms after the last keystroke; an answer to older text is dropped. The last
 * list stays until the next answer arrives (or the text falls under 3 characters), and a label just chosen is not
 * looked up again.
 */
export function useAddressSuggestions(api: ApiClient, text: string, chosen?: { current: string | null }): ComboSuggestion[] {
  const [found, setFound] = useState<ComboSuggestion[]>([]);
  const asked = useRef(0);
  const q = text.trim();
  // Under 3 characters the last list goes (set while rendering, so it never shows again for later text).
  if (q.length < MIN_CHARS && found.length > 0) setFound([]);
  useEffect(() => {
    const seq = ++asked.current;
    if (q.length < MIN_CHARS) return;
    if (chosen && q === chosen.current?.trim()) return;
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await api.GET("/v1/addresses/search", { params: { query: { q } }, signal: ctl.signal });
        if (seq !== asked.current || !res.data) return;
        setFound(res.data.data.map((s) => ({ id: s.label, label: s.label })));
      } catch {
        // No suggestions: the field stays a text field.
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [api, q, chosen]);
  // A chosen suggestion is its own text, so it does not suggest itself.
  return found.filter((s) => s.label !== q);
}
