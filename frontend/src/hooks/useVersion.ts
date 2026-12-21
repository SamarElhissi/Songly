import { useQuery } from "@tanstack/react-query";
import { getVersion } from "../api/client";

export const VERSION_QUERY_KEY = ["version"] as const;

export function useVersion() {
  return useQuery({
    queryKey: VERSION_QUERY_KEY,
    queryFn: getVersion,
  });
}
