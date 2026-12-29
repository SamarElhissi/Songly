import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getSong } from "../api/client";
import { isFinished, type Song, type SongStatus } from "../api/types";
import { SONGS_QUERY_KEY } from "./useSongs";
import { invalidateStats } from "./useStats";

export function refetchIntervalMs(status: SongStatus | undefined): number | false {
  if (status === "completed" || status === "failed") {
    return false;
  }
  return 2000;
}

export function useSongPolling(songId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["song", songId],
    enabled,
    refetchIntervalInBackground: true,
    queryFn: async () => {
      const song = await getSong(songId);
      queryClient.setQueryData<Song[]>(SONGS_QUERY_KEY, (current) =>
        current?.map((item) => (item.id === song.id ? song : item)),
      );
      if (isFinished(song.status)) {
        await invalidateStats(queryClient);
      }
      return song;
    },
    refetchInterval: (query) => refetchIntervalMs(query.state.data?.status),
  });
}
