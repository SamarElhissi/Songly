import { useQuery, type QueryClient } from "@tanstack/react-query";
import { getStats } from "../api/client";

export const STATS_QUERY_KEY = ["stats"] as const;

export function useStats() {
  return useQuery({
    queryKey: STATS_QUERY_KEY,
    queryFn: getStats,
  });
}

export async function invalidateStats(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: STATS_QUERY_KEY });
}
