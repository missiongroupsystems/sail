"use client";

import { ComboField, type ComboFieldProps, type ComboSuggestion } from "@sail/ui";
import { useEffect, useRef, useState } from "react";
import type { ApiClient } from "@/lib/api";

const MIN_CHARS = 3;
/** The register refuses longer search text: past it the field is plain free text. */
const MAX_CHARS = 200;
const DEBOUNCE_MS = 250;

type Props = Omit<ComboFieldProps, "suggestions" | "onChoose" | "plain"> & {
  api: ApiClient;
  /** The merchant's `address_lookup`: off, the field is the plain text field it always was. */
  lookup: boolean;
};

/**
 * An address field that suggests Singapore addresses as someone types, when the server has address lookup on. What is
 * typed is always kept as typed; a suggestion fills the field only when chosen. A failed or slow lookup shows nothing.
 * Only text edited here is looked up, never the address the field opens with. One input throughout: lookup turning on
 * or off keeps the field and its focus.
 */
export function AddressField({ api, lookup, onChange, ...props }: Props) {
  const [edited, setEdited] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const suggestions = useAddressSuggestions(api, lookup && edited ? props.value : "", chosen);
  return (
    <ComboField
      {...props}
      plain={!lookup}
      onChange={(v) => {
        setEdited(true);
        onChange(v);
      }}
      suggestions={suggestions}
      onChoose={(s) => setChosen(s.label)}
    />
  );
}

/**
 * Suggestions for the first line of the text (a second line is a note for the rider), asked for 250 ms after the last
 * keystroke; an answer to older text is dropped, and the request for it cancelled. The last list stays until the next
 * answer arrives; it goes when the text falls under 3 characters or over 200, when a suggestion is chosen (its label
 * is not looked up again), and when the register answers anything but suggestions.
 */
export function useAddressSuggestions(api: ApiClient, text: string, chosen?: string | null): ComboSuggestion[] {
  const [found, setFound] = useState<ComboSuggestion[]>([]);
  const asked = useRef(0);
  const q = (text.trim().split(/[\r\n]/)[0] ?? "").trim();
  const quiet = q.length < MIN_CHARS || q.length > MAX_CHARS || q === chosen?.trim();
  // Set while rendering, so the last list never shows again for later text.
  if (quiet && found.length > 0) setFound([]);
  useEffect(() => {
    const seq = ++asked.current;
    if (quiet) return;
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await api.GET("/v1/addresses/search", { params: { query: { q } }, signal: ctl.signal });
        if (seq !== asked.current) return;
        setFound(res.data ? res.data.data.map((s) => ({ id: s.label, label: s.label })) : []);
      } catch {
        // No suggestions: the field stays a text field.
        if (seq === asked.current) setFound([]);
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [api, q, quiet]);
  // A chosen suggestion is its own text, so it does not suggest itself.
  return found.filter((s) => s.label !== q);
}
