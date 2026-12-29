import { PromptForm } from "./components/PromptForm";
import { SongList } from "./components/SongList";
import { useSongs } from "./hooks/useSongs";
import { useStats } from "./hooks/useStats";
import { useVersion } from "./hooks/useVersion";

export function App() {
  const songs = useSongs();
  const version = useVersion();
  const stats = useStats();

  return (
    <main>
      <header className="page-header">
        <h1>Songly</h1>
        {version.data && (
          <p className="app-version">Version {version.data.version}</p>
        )}
        {stats.data && (
          <p className="library-stats">{formatLibraryStats(stats.data.song_count, stats.data.completed_count)}</p>
        )}
        <p className="tagline">AI music generator by Samar Elhissi</p>
        <p>Submit a prompt. Generation keeps running if you close this page.</p>
      </header>
      <PromptForm />
      {songs.isPending && <p className="empty">Loading songs…</p>}
      {songs.isError && (
        <div className="list-error">
          <p className="error" role="alert">
            {songs.error.message}
          </p>
          <button type="button" onClick={() => void songs.refetch()}>
            Retry
          </button>
        </div>
      )}
      {songs.data && <SongList songs={songs.data} />}
    </main>
  );
}

function formatLibraryStats(songCount: number, completedCount: number): string {
  const noun = songCount === 1 ? "song" : "songs";
  return `${songCount} ${noun} · ${completedCount} completed`;
}
