#!/usr/bin/env node
// Substituto do `claude` só para testes: lê o pedido da entrada padrão e emite eventos no mesmo formato do stream-json real.
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync('/tmp/fake-claude-args.log', `${JSON.stringify(args)}\n`);
const prompt = fs.readFileSync(0, 'utf8');
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null;
const sid = resume || 'sess-0000-fake';
out({ type: 'system', subtype: 'init', session_id: sid, cwd: process.cwd(), tools: [] });
if (/erro/i.test(prompt)) { out({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login', session_id: sid, num_turns: 1, permission_denials: [] }); process.exit(1); }
if (/demora/i.test(prompt)) { await sleep(60_000); }
const reply = `Recebi: "${prompt.trim().slice(0, 60)}" ${resume ? '(continuando a conversa)' : '(conversa nova)'}. Vou olhar um arquivo.`;
for (const w of reply.split(' ')) { out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `${w} ` } }, session_id: sid, parent_tool_use_id: null }); await sleep(40); }
out({ type: 'assistant', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: reply }] }, session_id: sid, parent_tool_use_id: null });
out({ type: 'assistant', message: { id: 'msg_2', role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'Edit', input: { file_path: `${process.cwd()}/frontend/src/App.jsx` } }] }, session_id: sid, parent_tool_use_id: null });
out({ type: 'assistant', message: { id: 'msg_3', role: 'assistant', content: [{ type: 'tool_use', id: 'tu_2', name: 'Bash', input: { command: 'git commit -m "teste"' } }] }, session_id: sid, parent_tool_use_id: null });
await sleep(150);
const denied = /negar/i.test(prompt) ? [{ tool_name: 'Bash', tool_input: { command: 'npm install foo' } }] : [];
out({ type: 'assistant', message: { id: 'msg_4', role: 'assistant', content: [{ type: 'text', text: 'Pronto, **feito**.' }] }, session_id: sid, parent_tool_use_id: null });
out({ type: 'result', subtype: 'success', is_error: false, result: 'Pronto, **feito**.', session_id: sid, num_turns: 3, permission_denials: denied });
