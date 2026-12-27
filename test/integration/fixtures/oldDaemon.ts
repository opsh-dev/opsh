/**
 * A shared daemon that registers as an older opsh release with another
 * protocol, with a model whose task waits for an approval.
 */
import { startDaemon } from '../../../src/server/daemon.js';
import { writeRegistration } from '../../../src/protocol/registration.js';
import { MockLLMProvider, textResponse, toolResponse } from '../../support/mockProvider.js';

const daemon = await startDaemon({
  installSignalHandlers: true,
  settings: { idleTimeoutMinutes: 0 },
  providerFactory: () =>
    new MockLLMProvider((_request, index) =>
      index === 0
        ? toolResponse('write_file', { scope: 'local', path: 'out.txt', content: 'hello\n' }, 'call-1')
        : textResponse('done'),
    ),
});
await writeRegistration({ ...daemon.registration, protocol: 1, version: '0.0.1' });
process.stdout.write('ready\n');
await daemon.closed;
process.exit(0);
