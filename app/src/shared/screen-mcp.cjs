'use strict';

// Stdio adapter for the portal. Discovery starts no app or input service.
// There is deliberately no RPC here that can grant a session permission.
const crypto = require('node:crypto');
const net = require('node:net');
const os = require('node:os');
const readline = require('node:readline');

const address = name => '\\\\.\\pipe\\harbor-screen-' +
  (name || crypto.createHash('sha256').update(os.userInfo().homedir.toLowerCase()).digest('hex').slice(0, 32));
const returnPath = id => '\\\\.\\pipe\\harbor-screen-client-' + id;
const failed = reason => ({ ok: false, reason });
const string = description => ({ type: 'string', description });
const number = { type: 'integer', minimum: 0 };
const job = string('One job id supplied in the current chat by Harbor.');
const spec = (name, description, properties, required) => ({
  name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required },
});
const tools = [
  spec('request', 'Ask for one task in a Windows app. This only displays a card in your Harbor chat. End your turn and wait for permission.', {
    task: string('The exact task to show on the card.'), app: string('The open program or window the person should choose.'),
    mode: { type: 'string', enum: ['background', 'watch'] },
  }, ['task', 'app', 'mode']),
  spec('observe', 'Inspect the one window the person chose. Returns controls for background work or a picture for watched work. Check before each action.', { job }, ['job']),
  spec('act', 'Take one local step on the last observation. Use both the control and row names for repeated labels. Stop before passwords, sending, buying, or deleting. Inspect again before the next action.', {
    job, frame: string('Id of the latest observation. It can be used once.'),
    action: { type: 'string', enum: ['click', 'double', 'right', 'scroll', 'drag', 'key', 'type', 'check', 'uncheck'] },
    target: string('Exact visible control name. Include the row label for repeated buttons. Use the actual focused field name for typing.'),
    ref: string('A reference from the latest background observation.'),
    x: number, y: number, toX: number, toY: number,
    delta: { type: 'integer', minimum: -10, maximum: 10, description: 'Wheel notches. Positive scrolls down.' },
    key: string('A navigation key or shortcut such as Ctrl+F.'),
    text: string('One line of non-sensitive text. Background typing only works in an empty field.'),
  }, ['job', 'frame', 'action', 'target']),
  spec('finish', 'End the job. Always call this when finished or unable to proceed, even if no action was taken.', { job }, ['job']),
];

function request(tool, args, name) {
  if (process.platform !== 'win32') return Promise.resolve(failed('Screen control needs Windows.'));
  return new Promise(resolve => {
    const id = crypto.randomBytes(20).toString('hex');
    let channel, done = false;
    const peers = new Set();
    const deadline = setTimeout(() => finish(failed('Harbor did not answer. Check the window before trying anything else.')), 45000);
    // A short reply on a private return pipe binds this connection to its
    // actual Windows process even in programs that discard environment ids.
    const reply = net.createServer(socket => {
      peers.add(socket);
      socket.once('close', () => peers.delete(socket));
      let data = '';
      socket.setEncoding('ascii');
      socket.on('error', () => socket.destroy());
      socket.on('data', chunk => {
        data += chunk;
        if (data.length > 48) return socket.destroy();
        if (/^[a-f0-9]{48}$/.test(data) && channel && !done) {
          channel.write(JSON.stringify({ proof: data, tool, args }) + '\n');
          socket.end();
        }
      });
    });
    function finish(value) {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      channel?.destroy();
      for (const peer of peers) peer.destroy();
      reply.close();
      resolve(value);
    }
    const unavailable = () => finish(failed('Open the Harbor desktop and connect screen control in the setup guide.'));
    reply.on('error', unavailable);
    reply.listen(returnPath(id), () => {
      channel = net.createConnection(address(name));
      channel.on('error', unavailable);
      channel.on('close', unavailable);
      channel.on('connect', () => channel.write(id + '\n'));
      readline.createInterface({ input: channel, crlfDelay: Infinity }).on('error', unavailable).once('line', data => {
        try { finish(JSON.parse(data)); } catch { unavailable(); }
      });
    });
  });
}

async function handle(msg, send = request) {
  if (msg?.id === undefined) return null;
  const response = { jsonrpc: '2.0', id: msg.id };
  if (msg.method === 'initialize') {
    response.result = { protocolVersion: msg.params?.protocolVersion || '2025-06-18',
      capabilities: { tools: {} }, serverInfo: { name: 'harbor-screen', version: '1.0.0' } };
  } else if (msg.method === 'ping') response.result = {};
  else if (msg.method === 'tools/list') response.result = { tools };
  else if (msg.method === 'tools/call') {
    const tool = msg.params?.name;
    let outcome;
    try {
      outcome = tools.some(t => t.name === tool)
        ? await send(tool, msg.params?.arguments || {}) : failed('Unknown screen operation.');
    } catch { outcome = failed('Screen control unavailable. Check Harbor.'); }
    const { image, ...info } = outcome;
    const content = [{ type: 'text', text: JSON.stringify(info) }];
    if (image && outcome.ok) content.push({ type: 'image', mimeType: image.mimeType, data: image.data });
    response.result = { content, ...(!outcome.ok && { isError: true }) };
  } else response.error = { code: -32601, message: 'Unknown method' };
  return response;
}

if (require.main === module) {
  // The portal can be closed before its last request gets a reply.
  const gone = () => process.exit(0);
  process.stdout.on('error', gone);
  readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('error', gone).on('line', async line => {
    try {
      const result = await handle(JSON.parse(line));
      if (result) process.stdout.write(JSON.stringify(result) + '\n');
    } catch { process.stdout.write('{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Invalid request"}}\n'); }
  });
}
module.exports = { address, returnPath, request, handle };
