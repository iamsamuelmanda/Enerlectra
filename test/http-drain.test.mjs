import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { drainHttpServer } from '../server/src/services/drainHttpServer.ts';

test('shutdown stops accepting new work but finishes a delayed response', {timeout:10000}, async () => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const request = once(server, 'request');
    const reply = fetch('http://127.0.0.1:'+server.address().port, {headers:{Connection:'close'}});
    const [, response] = await request;
    let ended = false;
    const drained = drainHttpServer(server).then(()=>{ended = true;});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(server.listening,false);
    assert.equal(ended,false);
    response.end('answer');
    assert.equal(await (await reply).text(),'answer');
    await drained;
    assert.equal(ended,true);
  } finally { server.closeAllConnections(); server.close(); }
});
