'use strict';
/**
 * start.js — runs the game server + the Arona agent in one container
 * (Fly). Both share the machine's env (PORT, AI_TOKEN). If either
 * process exits, the other is killed and the container exits, so Fly
 * restarts a healthy pair.
 */
const { spawn } = require('child_process');

const children = [];

function run(name, args) {
  const child = spawn('node', args, { stdio: 'inherit' });
  children.push(child);
  child.on('exit', (code, signal) => {
    console.error(`[start] ${name} exited (${code ?? signal}) — shutting down`);
    for (const c of children) {
      if (c !== child && !c.killed) c.kill('SIGTERM');
    }
    process.exit(code ?? 1);
  });
  child.on('error', (e) => {
    console.error(`[start] ${name} failed to start:`, e.message);
    process.exit(1);
  });
}

run('server', ['server.js']);
run('agent', ['ai/agent.js']);

process.on('SIGTERM', () => {
  for (const c of children) c.kill('SIGTERM');
});
