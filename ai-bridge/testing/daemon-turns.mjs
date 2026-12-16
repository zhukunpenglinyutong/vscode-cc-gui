// Replace only the SDK / ACP transport. The daemon, NDJSON protocol, channel
// dispatch, cancellation, persistence and turn normalizers all run unchanged.
import { __testing as claude } from '../services/claude/persistent-query-service.js';
import { createScriptedQuery, RESULT_OK } from '../services/claude/testing/scripted-query.js';
import { __testing as grok } from '../services/grok/persistent-acp-service.js';
import { requestContext } from '../utils/request-context.js';

claude.setQueryFn((input) => {
  const query = createScriptedQuery(input, input.options.resume?.startsWith('held') ? [] : [[RESULT_OK]]);
  query.waitForInput().then(() => {
    // Simulate the structured, fire-and-forget output of the title service.
    setImmediate(() => console.log({
      type: 'daemon', event: 'title_generated', sessionId: input.options.resume, title: 'synthetic',
    }));
  });
  return query;
});

for (const [sessionId, runtimeSessionEpoch] of [['g', 'q'], ['g2', 'q2']]) {
  let interrupted;
  grok.createTestRuntime(grok.makeRuntimeKey({ sessionId, runtimeSessionEpoch }), {
    sessionId,
    client: {
      prompt() {
        // Notification listeners belong to the connection, not the later turn.
        requestContext.run({ id: 'preconnect' }, () => {
          this.onNotification('session/update', {
            update: { sessionUpdate: 'agent_message_chunk', content: 'synthetic' },
          });
        });
        return new Promise((_, reject) => { interrupted = reject; });
      },
      abortActiveRequests() { interrupted(new Error('cancelled')); },
      async close() {},
    },
  });
}

await import('../daemon.js');
