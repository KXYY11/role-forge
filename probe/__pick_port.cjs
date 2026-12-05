// Pick the first free loopback port for 启动.cmd; no absolute paths or user data.
const net = require('node:net');
let port = 7810;
function pick() {
  if (port > 7830) process.exit(1);
  const server = net.createServer();
  server.once('error', () => { port += 1; pick(); });
  server.listen(port, '127.0.0.1', () => {
    server.close(() => process.stdout.write(String(port)));
  });
}
pick();
