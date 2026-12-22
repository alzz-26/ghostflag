import {
  AgentWorkflowRunner,
  InMemoryTraceSink,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  toolStep,
  workflowEdge,
} from '@future-agi/omega-core';
import { tool } from '@future-agi/omega-sdk';
import { NEXT } from '../state/reconciler.js';

const START = 'start';
const FINISH = 'finish';
const AGENTS = Object.freeze({ RECONCILER: 'reconciler', SURGEON: 'surgeon', GATEKEEPER: 'gatekeeper' });

/** An edge taken when an agent answers with one of `answers`. */
function edgeWhen(source, target, answers) {
  const any = answers.map((equals) => ({ path: 'output.content.next', equals }));
  return workflowEdge(source, target, { condition: { any } });
}

function defineCrew(agents) {
  const steps = Object.entries(agents).map(([name, work]) => {
    const agent = tool({
      name,
      description: `The ${name} of the GhostFlag crew`,
      inputSchema: { flagId: 'string' },
      execute: ({ flagId }) => work(flagId),
    });
    return toolStep(name, agent, { arguments: { flagId: '{{input.flagId}}' } });
  });
  const { RECONCILER, SURGEON, GATEKEEPER } = AGENTS;
  return defineWorkflow({
    id: 'ghostflag-flag-cleanup',
    name: 'GhostFlag flag cleanup',
    steps: [inputStep(START), ...steps, outputStep(FINISH)],
    edges: [
      workflowEdge(START, RECONCILER),
      edgeWhen(RECONCILER, SURGEON, [NEXT.TIRION_SURGERY]),
      edgeWhen(RECONCILER, GATEKEEPER, [NEXT.SONAR_GATE]),
      edgeWhen(RECONCILER, FINISH, [NEXT.SKIP]),
      edgeWhen(SURGEON, GATEKEEPER, [NEXT.SONAR_GATE]),
      edgeWhen(SURGEON, FINISH, [NEXT.SKIP]),
      workflowEdge(GATEKEEPER, FINISH),
    ],
  });
}

function describeResume({ savedAt, checkpoint }) {
  const { completedNodeIds: completed, scheduledNodeIds: scheduled, nextNodeIds } = checkpoint;
  const skipped = completed.filter((id) => id !== START);
  // After a failed step there is no next one: the step that did not complete runs again.
  const next = nextNodeIds.length > 0 ? nextNodeIds : scheduled.filter((id) => !completed.includes(id));
  const steps = skipped.length > 0 ? skipped.join(', ') : 'none';
  return `from the Omega checkpoint of ${savedAt} at ${next.join(', ')}; completed steps skipped: ${steps}`;
}

/**
 * Runs the crew on one flag at a time as an Omega workflow, and saves every checkpoint in SQLite
 * before the next step starts.
 *
 * A checkpoint says how far the crew got, but not what an interrupted step had already done to Git
 * and GitHub. So the surgeon asks the reconciler first whenever a run resumes, and the gatekeeper
 * always does.
 */
export function createCrew({ store, reconcile, surgeon, gatekeeper }) {
  const event = (flagId, type, message) => store.addEvent({ flagId, type, message });

  function createAgents(onError) {
    let isReconciled = false;
    const reconcileNext = async (flagId) => {
      const { next } = await reconcile(flagId);
      isReconciled = true;
      return next;
    };
    const agents = {
      [AGENTS.RECONCILER]: reconcileNext,
      async [AGENTS.SURGEON](flagId) {
        const next = isReconciled ? NEXT.TIRION_SURGERY : await reconcileNext(flagId);
        if (next === NEXT.TIRION_SURGERY) return surgeon.operate(flagId);
        event(flagId, 'SURGERY_SKIPPED', 'Git already holds the finished commit, so Tirion was not run again');
        return next;
      },
      [AGENTS.GATEKEEPER]: (flagId) => gatekeeper.judge(flagId),
    };
    const logged = (name, work) => async (flagId) => {
      event(flagId, 'STEP_STARTED', name);
      try {
        const next = await work(flagId);
        event(flagId, 'STEP_FINISHED', `${name}, next ${next}`);
        return { next };
      } catch (error) {
        onError(error);
        throw error;
      }
    };
    return Object.fromEntries(Object.entries(agents).map(([name, work]) => [name, logged(name, work)]));
  }

  function loadCheckpoint(flagId) {
    const saved = store.getCheckpoint(flagId);
    return saved?.checkpoint.phase === 'finished' ? null : saved;
  }

  return {
    /** Cleans one flag, continuing from its last checkpoint if there is one. Throws if a step fails. */
    async clean(flagId) {
      let cause = null;
      const { workflow, tools } = defineCrew(
        createAgents((error) => {
          cause = error;
        }),
      );
      const registry = new ToolRegistry();
      for (const item of tools) registry.register(item);
      const runner = new AgentWorkflowRunner({
        runtime: new OmegaRuntime({ tools: registry, trace: new InMemoryTraceSink() }),
        // Steps check Git and GitHub before they act, so running one again is safe.
        journal: false,
        onCheckpoint: (checkpoint) => store.saveCheckpoint(flagId, checkpoint),
      });

      const input = { input: { flagId } };
      const saved = loadCheckpoint(flagId);
      if (saved) event(flagId, 'RESUMED', describeResume(saved));
      const { status } = saved
        ? await runner.resume(workflow, input, { checkpoint: saved.checkpoint })
        : await runner.run(workflow, input);
      if (status !== 'succeeded') throw cause ?? new Error(`the Omega workflow ended as ${status}`);
      store.clearCheckpoint(flagId);
    },
  };
}
