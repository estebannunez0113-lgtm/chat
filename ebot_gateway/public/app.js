const messagesEl = document.getElementById('messages');
const form = document.getElementById('form');
const promptEl = document.getElementById('prompt');
const modelEl = document.getElementById('model');
const statusEl = document.getElementById('status');
const sendEl = document.getElementById('send');
const newEl = document.getElementById('new');
const memoryEl = document.getElementById('memory');
const fileEl = document.getElementById('file');
const attachmentEl = document.getElementById('attachment');
const approvalEl = document.getElementById('approval');
const actionEl = document.getElementById('action');
const toolsEl = document.getElementById('tools');
let messages = [];
let accessKey = sessionStorage.getItem('ebot-access-key') || '';
const keyForm = document.getElementById('key-form');
const keyInput = document.getElementById('key-input');
let keyResolver = null;
keyForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!keyResolver || !keyInput.value.trim()) return;
  const resolve = keyResolver; keyResolver = null;
  keyForm.hidden = true;
  resolve(keyInput.value.trim());
  keyInput.value = '';
});
function askAccessKey() {
  keyForm.hidden = false;
  keyInput.focus();
  return new Promise(resolve => { keyResolver = resolve; });
}
async function apiFetch(url, options = {}) {
  async function send() {
    return fetch(url, { ...options, headers: { ...(options.headers || {}), ...(accessKey ? { 'X-Access-Key': accessKey } : {}) } });
  }
  let response = await send();
  if (response.status === 401) {
    sessionStorage.removeItem('ebot-access-key');
    const entered = await askAccessKey();
    accessKey = entered.trim();
    sessionStorage.setItem('ebot-access-key', accessKey);
    response = await send();
    if (response.status === 401) {
      sessionStorage.removeItem('ebot-access-key');
      accessKey = '';
      throw new Error('Incorrect access key. Refresh to try again.');
    }
  }
  return response;
}
try { messages = JSON.parse(localStorage.getItem('local-chat-messages') || '[]'); if (!Array.isArray(messages)) messages = []; } catch { messages = []; }
memoryEl.value = localStorage.getItem('local-chat-memory') || '';
memoryEl.addEventListener('input', () => localStorage.setItem('local-chat-memory', memoryEl.value));
fileEl.addEventListener('change', () => { attachmentEl.textContent = fileEl.files[0] ? `Attached: ${fileEl.files[0].name}` : ''; });
function save() { try { localStorage.setItem('local-chat-messages', JSON.stringify(messages)); } catch { statusEl.textContent = 'Browser storage is full. Start a new chat to save again.'; } }

function requestApproval(pending) {
  actionEl.textContent = `${pending.name}\n${JSON.stringify(pending.arguments, null, 2)}`;
  approvalEl.hidden = false;
  statusEl.textContent = 'Waiting for your permission.';
  return new Promise(resolve => {
    const finish = approved => { approvalEl.hidden = true; resolve(approved); };
    document.getElementById('allow').onclick = () => finish(true);
    document.getElementById('deny').onclick = () => finish(false);
  });
}

async function finishResponse(data) {
  for (let step = 0; data.pending && step < 10; step++) {
    const approve = await requestApproval(data.pending);
    statusEl.textContent = approve ? 'Running approved action…' : 'Continuing without action…';
    const response = await apiFetch('/api/tool', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: data.pending.token, approve }) });
    data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Tool error');
  }
  if (data.pending) throw new Error('Too many tool requests. Please send a new message.');
  return data.message?.content || '(empty response)';
}

async function streamResponse(chatMessages) {
  const response = await apiFetch('/api/stream', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: modelEl.value, messages: chatMessages }) });
  if (!response.ok) {
    const data = await response.json();
    throw new Error(data.error || 'Model error');
  }
  messages.push({ role: 'assistant', content: '' }); render();
  const bubble = messagesEl.lastElementChild;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', done = false;
  function takeLine(line) {
    if (!line.trim()) return;
    const data = JSON.parse(line);
    if (data.error) throw new Error(data.error);
    if (data.message?.content) {
      messages[messages.length - 1].content += data.message.content;
      bubble.textContent = messages[messages.length - 1].content;
      messagesEl.scrollTop = messagesEl.scrollHeight;
      statusEl.textContent = '';
    }
    if (data.done) done = true;
  }
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      takeLine(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1);
    }
  }
  if (buffer.trim()) takeLine(buffer);
  if (!done) throw new Error('Connection ended before the reply finished.');
  if (!messages[messages.length - 1].content) messages[messages.length - 1].content = '(empty response)';
  save(); render();
}

function render() {
  messagesEl.replaceChildren();
  if (!messages.length) {
    const welcome = document.createElement('div'); welcome.className = 'welcome'; welcome.textContent = 'Ask me anything.'; messagesEl.append(welcome);
  }
  for (const message of messages) {
    const bubble = document.createElement('div'); bubble.className = `message ${message.role}`; bubble.textContent = message.display || message.content; messagesEl.append(bubble);
  }
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

async function loadModels() {
  try {
    const response = await apiFetch('/api/models');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    modelEl.replaceChildren();
    for (const model of data.models || []) {
      const option = document.createElement('option'); option.value = model.name; option.textContent = model.name; modelEl.append(option);
    }
    statusEl.textContent = modelEl.options.length ? '' : 'No models installed. Run: ollama pull gemma3:1b';
  } catch (error) { statusEl.textContent = `Cannot reach the AI on this PC. Start ebot and Ollama, then refresh. ${error.message || ''}`; }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const prompt = promptEl.value.trim();
  const file = fileEl.files[0];
  if ((!prompt && !file) || !modelEl.value) return;
  if (file && file.size > 100_000) { statusEl.textContent = 'Choose a text file under 100 KB.'; return; }
  let content = prompt;
  if (file) {
    const fileText = await file.text();
    content += `\n\nFile: ${file.name}\n---\n${fileText}\n---`;
  }
  messages.push({ role: 'user', content, display: prompt + (file ? `\n📎 ${file.name}` : '') });
  promptEl.value = ''; fileEl.value = ''; attachmentEl.textContent = ''; save(); render();
  sendEl.disabled = true; newEl.disabled = true; statusEl.textContent = 'Thinking…';
  try {
    const memory = memoryEl.value.trim();
    const recent = messages.slice(-10).map(({role,content}) => ({role,content}));
    const chatMessages = memory ? [{ role: 'system', content: `Remember these user preferences and facts: ${memory}` }, ...recent] : recent;
    if (toolsEl.checked) {
      const response = await apiFetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: modelEl.value, messages: chatMessages }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Model error');
      messages.push({ role: 'assistant', content: await finishResponse(data) }); save(); render(); statusEl.textContent = '';
    } else {
      await streamResponse(chatMessages);
    }
  } catch (error) { statusEl.textContent = error.message; }
  finally { sendEl.disabled = false; newEl.disabled = false; promptEl.focus(); }
});
promptEl.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); form.requestSubmit(); } });
newEl.addEventListener('click', () => { messages = []; save(); statusEl.textContent = ''; render(); promptEl.focus(); });
render();
loadModels();

