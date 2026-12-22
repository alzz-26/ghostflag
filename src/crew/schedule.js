import {
  DurableRunController,
  DurableRunDueTaskScheduler,
  DurableRunWorker,
  InMemoryTraceSink,
  OmegaRuntime,
  ProviderRegistry,
  SqliteDurableRunStore,
  ToolRegistry,
  omegaDurableTaskScheduleDueState,
  runDueOmegaDurableTaskSchedules,
} from '@future-agi/omega-core';
import { tool } from '@future-agi/omega-sdk';

const TICK_TOOL = 'run_night_tick';
const DISPATCHER = 'ghostflag-dispatcher';

/** Omega's durable runs execute an agent. This one needs no judgement, so plain code answers for the model. */
const dispatcher = {
  id: DISPATCHER,
  supports: ['text'],
  billing: 'free',
  async generate({ messages }) {
    if (messages.at(-1).role === 'tool') return { content: 'The tick is over.' };
    return { content: '', toolCalls: [{ id: TICK_TOOL, name: TICK_TOOL, arguments: {} }] };
  },
};

const agent = {
  id: 'night-shift',
  name: 'Night shift',
  instructions: 'Run one tick of the night shift.',
  model: DISPATCHER,
  tools: [TICK_TOOL],
};

function createRuntime(tick) {
  const tools = new ToolRegistry();
  tools.register(
    tool({
      name: TICK_TOOL,
      description: 'Reconcile, scan and process the queue once',
      async execute() {
        await tick();
        return { done: true };
      },
    }),
  );
  const providers = new ProviderRegistry().register(dispatcher);
  return new OmegaRuntime({ tools, providers, trace: new InMemoryTraceSink() });
}

/** Runs `tick` on an interval as Omega durable runs, which are recorded in their own SQLite file. */
export async function openSchedule({ path, intervalMs, tick, now = () => new Date() }) {
  const store = await SqliteDurableRunStore.open(path);
  const controller = new DurableRunController({ runtime: createRuntime(tick), store, trace: new InMemoryTraceSink() });
  const queue = new DurableRunDueTaskScheduler({
    controller,
    // A tick that failed is not repeated: the next one picks up whatever it left.
    maxAttempts: 1,
    resolveRun: (plan) => ({ agent, input: { input: plan.nextEpochId } }),
  });
  let lastRunAt;
  const schedule = () => ({
    scheduleId: 'ghostflag-night-shift',
    taskId: 'tick',
    cadence: 'interval',
    intervalMs,
    lastRunAt,
  });

  // Only the holder of GhostFlag's lock gets here, so whoever started these runs is dead.
  for (const { id } of await store.list('running')) {
    await controller.fail(id, 'the process running this tick ended');
  }
  for (const { id } of await store.list('queued')) {
    await controller.cancel(id, 'left over from an earlier night');
  }

  return {
    /** Runs a tick if one is due. `force` runs one regardless, as on startup. */
    async drain({ force = false } = {}) {
      const { counts } = await runDueOmegaDurableTaskSchedules({
        schedules: [schedule()],
        queue,
        now: now().toISOString(),
        force,
      });
      if (counts.due === 0) return false;
      await new DurableRunWorker({ controller }).run();
      // Counting from the end keeps a pause between ticks when one takes longer than the interval.
      lastRunAt = now().toISOString();
      return true;
    },
    msUntilDue() {
      const current = now();
      const { due, nextRunAt } = omegaDurableTaskScheduleDueState(schedule(), current.toISOString());
      return due ? 0 : Date.parse(nextRunAt) - current.getTime();
    },
    close: () => store.close(),
  };
}
