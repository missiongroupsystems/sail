"use client";

import { useQuery } from "@tanstack/react-query";
import { req } from "@/lib/api";
import { api } from "@/lib/api.browser";
import { keys } from "@/lib/query";

/** The merchant's course names (the Merchant settings save refreshes them). Empty while courses are off or loading. */
export function useCourseNames(enabled = true): string[] {
  const merchant = useQuery({ queryKey: keys.merchant, queryFn: () => req(api.GET("/v1/merchant")).then((r) => r.data), enabled, staleTime: 60_000 });
  return merchant.data?.settings.course_names ?? [];
}
