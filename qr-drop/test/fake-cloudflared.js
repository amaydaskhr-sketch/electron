#!/usr/bin/env node
// Test double: prints what the real cloudflared prints, then stays alive.
console.error('INF Requesting new quick Tunnel on https://api.trycloudflare.com...');
setTimeout(() => console.error('INF |  https://fake-quick-name-42.trycloudflare.com  |'), 150);
setInterval(() => {}, 1000);
