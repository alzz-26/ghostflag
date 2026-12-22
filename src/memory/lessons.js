import { SqliteMemoryStore } from '@future-agi/omega-core';
import { ActionEpisodeLedger } from '@future-agi/omega-memory';

const RECALLED_LESSONS = 5;

const toLesson = ({ goal, resolution }) => `${goal}: ${resolution}`;

/**
 * Remembers why flags were blocked, across ticks and restarts, as Omega action episodes.
 *
 * The ledger writes to Omega's SQLite memory store. Omega's FileMemoryStore locks its file with a
 * symbolic link, which Windows refuses to ordinary accounts.
 */
export async function openLessons({ path, repository }) {
  const store = await SqliteMemoryStore.open(path);
  const ledger = new ActionEpisodeLedger(store, { workspaceId: repository, agentId: 'ghostflag' });
  return {
    /** Recording the same failure twice keeps one episode. */
    record({ flagId, code, details, files = [] }) {
      const summary = details.join('; ');
      return ledger.recordEpisode({
        goal: `Remove ${flagId}`,
        actions: [{ tool: 'tirion', status: 'error', touchedFiles: files, errorMessage: summary }],
        errors: [{ code, message: summary }],
        resolution: `blocked with ${code}: ${summary}`,
        outcome: 'failure',
      });
    },
    async recall() {
      const episodes = await ledger.listEpisodes({ outcome: 'failure', limit: RECALLED_LESSONS });
      return episodes.map(toLesson);
    },
    close: () => store.close(),
  };
}
