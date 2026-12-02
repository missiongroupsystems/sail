"use client";

import { useEffect } from "react";

type UrlValues = Record<string, string | null | undefined>;

/** The address with `values` in its query: a value sets its name, an empty one (null, undefined or "") removes it. */
export function withUrlState(href: string, values: UrlValues): string {
  const url = new URL(href);
  for (const [name, value] of Object.entries(values)) {
    if (value) url.searchParams.set(name, value);
    else url.searchParams.delete(name);
  }
  return url.href;
}

/**
 * What the address follows: every name, with an empty value as null. JSON leaves out an undefined value, and a value
 * cleared to undefined must still leave the address, not drop out of what is compared.
 */
export function urlStateKey(values: UrlValues): string {
  return JSON.stringify(Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value || null])));
}

/**
 * Keeps a page's own state in its address (`?from=…&to=…`, `?order=…`) without a navigation, so a refresh keeps it
 * and the address can be shared. Empty values leave the query; other query values are kept.
 */
export function useUrlState(values: UrlValues) {
  const key = urlStateKey(values);
  useEffect(() => {
    const href = withUrlState(window.location.href, JSON.parse(key) as UrlValues);
    if (href !== window.location.href) window.history.replaceState(window.history.state, "", href);
  }, [key]);
}
