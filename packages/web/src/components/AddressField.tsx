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
  const suggestions = useAddressSuggestions(api, lookup ? props.value : "");
  if (!lookup) {
    const { value, onChange, ...rest } = props;
    return <TextField {...rest} value={value} onChange={onChange} />;
  }
  return <ComboField {...props} suggestions={suggestions} />;
}

/** Suggestions for the text, asked for 250 ms after the last keystroke; an answer to older text is dropped. */
export function useAddressSuggestions(api: ApiClient, text: string): ComboSuggestion[] {
  const [found, setFound] = useState<{ q: string; list: ComboSuggestion[] }>({ q: "", list: [] });
  const asked = useRef(0);
  const q = text.trim();
  useEffect(() => {
    const seq = ++asked.current;
    if (q.length < MIN_CHARS) return;
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await api.GET("/v1/addresses/search", { params: { query: { q } }, signal: ctl.signal });
        if (seq !== asked.current || !res.data) return;
        setFound({ q, list: res.data.data.map((s) => ({ id: s.label, label: s.label })) });
      } catch {
        // No suggestions: the field stays a text field.
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [api, q]);
  // Only the answer for the text as it stands now; a chosen suggestion is its own text, so it suggests nothing.
  return found.q === q ? found.list.filter((s) => s.label !== q) : [];
}
