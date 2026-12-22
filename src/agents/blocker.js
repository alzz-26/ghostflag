import { STATUS } from '../state/store.js';

export const BLOCKED_LABEL = 'ghostflag-blocked';

/**
 * Gives up on a flag. The status is saved last: a crash before that repeats the label and the
 * lesson, which are harmless to repeat, instead of losing them.
 */
export function createBlocker({ store, github, lessons }) {
  return async function block(flagId, { code, details }) {
    const { prNumber } = store.getFlag(flagId);
    if (prNumber !== null) await github.addLabels(prNumber, [BLOCKED_LABEL]);
    await lessons.record({ flagId, code, details, files: store.getMetrics(flagId).files });
    const reason = `${code}: ${details.join('; ')}`;
    store.saveFlag(flagId, { status: STATUS.BLOCKED, reason });
    store.addEvent({ flagId, type: 'BLOCKED', message: reason });
  };
}
