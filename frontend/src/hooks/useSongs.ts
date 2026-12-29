import { useQuery, type QueryClient } from "@tanstack/react-query";
import { listSongs } from "../api/client";
import type { Song } from "../api/types";
import { invalidateStats } from "./useStats";

export const SONGS_QUERY_KEY = ["songs"] as const;

export function useSongs() {
  return useQuery({
    queryKey: SONGS_QUERY_KEY,
    queryFn: listSongs,
  });
}

export async function syncSongsCache(
  queryClient: QueryClient,
  updater: (current: Song[] | undefined) => Song[],
): Promise<void> {
  // Cancel an in-flight list fetch so a stale GET cannot overwrite a create or delete.
  await queryClient.cancelQueries({ queryKey: SONGS_QUERY_KEY });
  queryClient.setQueryData<Song[]>(SONGS_QUERY_KEY, (current) => updater(current));
  await queryClient.invalidateQueries({ queryKey: SONGS_QUERY_KEY });
  await invalidateStats(queryClient);
}
