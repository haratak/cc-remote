const http = require('http');
const fs = require('fs');
const path_ = require('path');
const { execSync, execFileSync } = require('child_process');
const os = require('os');

const DIST_DIR = path_.join(__dirname, 'client', 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const PORT = 7888;
const CAPTURE_INTERVAL = 300;
let currentTarget = process.argv[2] || '0'; // session:window target
const MAX_BODY = 1024 * 1024;
const KNOWN_PROVIDERS = new Set(['claude', 'codex', 'gemini']);

const jsonHeaders = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-cache',
};

function getNetworkIPs() {
  const interfaces = os.networkInterfaces();
  const ips = { lan: null, vpn: null };
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      if (name.startsWith('docker') || name.startsWith('br-') || name.startsWith('veth')) continue;
      if (name.startsWith('tailscale') || name.startsWith('tun') || name.startsWith('wg')) {
        ips.vpn = ips.vpn || iface.address;
      } else {
        ips.lan = ips.lan || iface.address;
      }
    }
  }
  return ips;
}

// ANSI to HTML converter
const ANSI_COLORS = [
  '#000','#c23621','#25bc24','#adad27','#492ee1','#d338d3','#33bbc8','#cbcccd',
  '#818383','#fc391f','#31e722','#eaec23','#5833ff','#f935f8','#14f0f0','#e9ebeb',
];

function escapeHtml(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function stripAnsi(text) {
  return String(text || '').replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

function ansiToHtml(text) {
  let html = '';
  let fg = null, bg = null, bold = false, dim = false, italic = false, underline = false;
  let spanOpen = false;
  let currentSpanTag = '';
  let i = 0;

  function reopenCurrentSpan() {
    if (currentSpanTag) {
      html += currentSpanTag;
      spanOpen = true;
    }
  }

  while (i < text.length) {
    if (text[i] === '\x1B' && text[i+1] === '[') {
      // Parse CSI sequence
      let j = i + 2;
      while (j < text.length && text[j] !== 'm' && j - i < 20) j++;
      if (text[j] === 'm') {
        const params = text.slice(i+2, j).split(';').map(Number);
        let k = 0;
        while (k < params.length) {
          const p = params[k];
          if (p === 0) { fg = null; bg = null; bold = false; dim = false; italic = false; underline = false; }
          else if (p === 1) bold = true;
          else if (p === 2) dim = true;
          else if (p === 3) italic = true;
          else if (p === 4) underline = true;
          else if (p === 22) { bold = false; dim = false; }
          else if (p === 23) italic = false;
          else if (p === 24) underline = false;
          else if (p >= 30 && p <= 37) fg = ANSI_COLORS[p - 30 + (bold ? 8 : 0)];
          else if (p >= 40 && p <= 47) bg = ANSI_COLORS[p - 40];
          else if (p >= 90 && p <= 97) fg = ANSI_COLORS[p - 90 + 8];
          else if (p >= 100 && p <= 107) bg = ANSI_COLORS[p - 100 + 8];
          else if (p === 39) fg = null;
          else if (p === 49) bg = null;
          else if (p === 38 && params[k+1] === 5) { fg = ansi256(params[k+2]); k += 2; }
          else if (p === 48 && params[k+1] === 5) { bg = ansi256(params[k+2]); k += 2; }
          else if (p === 38 && params[k+1] === 2) { fg = `rgb(${params[k+2]},${params[k+3]},${params[k+4]})`; k += 4; }
          else if (p === 48 && params[k+1] === 2) { bg = `rgb(${params[k+2]},${params[k+3]},${params[k+4]})`; k += 4; }
          k++;
        }
        // Close previous span and open new one
        if (spanOpen) { html += '</span>'; spanOpen = false; }
        const styles = [];
        if (fg) styles.push(`color:${fg}`);
        if (bg) styles.push(`background:${bg}`);
        if (bold) styles.push('font-weight:bold');
        if (dim) styles.push('opacity:0.6');
        if (italic) styles.push('font-style:italic');
        if (underline) styles.push('text-decoration:underline');
        if (styles.length) {
          currentSpanTag = `<span style="${styles.join(';')}">`;
          reopenCurrentSpan();
        } else {
          currentSpanTag = '';
        }
        i = j + 1;
        continue;
      }
      // Unknown sequence, skip
      i = j + 1;
      continue;
    }
    if (text[i] === '\n') {
      if (spanOpen) {
        html += '</span>';
        spanOpen = false;
      }
      html += '\n';
      reopenCurrentSpan();
      i++;
      continue;
    }
    html += escapeHtml(text[i]);
    i++;
  }
  if (spanOpen) html += '</span>';
  return html;
}

function ansi256(n) {
  if (n < 16) return ANSI_COLORS[n];
  if (n >= 232) { const g = 8 + (n - 232) * 10; return `rgb(${g},${g},${g})`; }
  n -= 16;
  const r = Math.floor(n / 36) * 51;
  const g = Math.floor((n % 36) / 6) * 51;
  const b = (n % 6) * 51;
  return `rgb(${r},${g},${b})`;
}

function escapeShell(str) {
  return `'${str.replace(/'/g, "'\\''")}'`;
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function detectProviderFromCommand(command) {
  const normalized = String(command || '').trim().toLowerCase();
  if (KNOWN_PROVIDERS.has(normalized)) return normalized;
  if (normalized.includes('claude')) return 'claude';
  if (normalized.includes('codex')) return 'codex';
  if (normalized.includes('gemini')) return 'gemini';
  return 'unknown';
}

function detectProviderFromText(text) {
  const normalized = String(text || '');
  if (/OpenAI Codex|codex_apps|tab to queue message|Use \/fast|gpt-[\w.-]+\s+\w+\s+·\s+\d+% left/i.test(normalized)) {
    return 'codex';
  }
  if (/Claude Code|claude-sonnet|claude-opus|Press ctrl-c again to exit/i.test(normalized)) {
    return 'claude';
  }
  if (/Gemini CLI\s+v\d|\bSigned in with Google:\b|\bPlan:\s+Gemini Code Assist\b|Trusting a folder allows Gemini CLI|Do you trust the files in this folder\?/i.test(normalized)) {
    return 'gemini';
  }
  return 'unknown';
}

function getPaneCurrentCommand(target) {
  return execSync(
    `tmux display-message -t ${escapeShell(target)} -p '#{pane_current_command}'`,
    { encoding: 'utf-8', timeout: 2000 }
  ).trim();
}

function getResolvedPaneTarget(target) {
  try {
    return execSync(
      `tmux display-message -t ${escapeShell(target)} -p '#{session_name}:#{window_index}.#{pane_index}'`,
      { encoding: 'utf-8', timeout: 2000 }
    ).trim();
  } catch {
    return target;
  }
}

function getPaneText(target) {
  return execSync(
    `tmux capture-pane -t ${escapeShell(target)} -p -e -S -120`,
    { encoding: 'utf-8', timeout: 2000 }
  );
}

function getProviderForTarget(target, command) {
  try {
    const commandProvider = detectProviderFromCommand(command || getPaneCurrentCommand(target));
    if (commandProvider !== 'unknown') return commandProvider;

    return detectProviderFromText(getPaneText(target));
  } catch {
    return 'unknown';
  }
}

function getApprovalOptions(tail) {
  if (/(^|\n)\s*3\.\s*\S/.test(tail)) return 3;
  if (/(^|\n)\s*2\.\s*\S/.test(tail)) return 2;
  return 0;
}

function extractApprovalCommand(plain) {
  const lines = plain.split('\n');
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 20); i--) {
    const line = lines[i].trim();
    const toolMatch = line.match(/[●○]?\s*(Bash|Edit|Write|Read|Grep|Glob|Fetch|exec_command|apply_patch)\s*\((.+)\)\s*$/i);
    if (toolMatch) {
      return `${toolMatch[1]}(${toolMatch[2]})`;
    }

    const headerMatch = line.match(/^(Bash|Edit|Write|Read|Grep|Glob|Fetch)\s+(command|file)/i);
    if (headerMatch) {
      const cmdLines = [];
      for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
        const nextLine = lines[j].trim();
        if (!nextLine) {
          if (cmdLines.length > 0) break;
          continue;
        }
        if (/^\d+\.\s/.test(nextLine)) break;
        if (/(do you want|approve|approval|allow|deny|reject|cancel)/i.test(nextLine)) break;
        cmdLines.push(nextLine);
      }
      if (cmdLines.length > 0) {
        return `${headerMatch[1]}(${cmdLines.join(' ')})`;
      }
    }
  }
  return '';
}

function parseClaudeApproval(plain) {
  const tail = plain.split('\n').slice(-30).join('\n');
  const needsApproval =
    /Do you want to proceed/i.test(tail) ||
    (/\d+\.\s*Yes/.test(tail) && /\d+\.\s*No/.test(tail)) ||
    (/Esc to cancel/i.test(tail) && /\d+\.\s*Yes/.test(tail));

  return {
    needsApproval,
    approvalOptions: needsApproval ? (getApprovalOptions(tail) || 2) : 0,
    approvalCommand: needsApproval ? extractApprovalCommand(plain) : '',
  };
}

function parseCodexApproval(plain) {
  const tail = plain.split('\n').slice(-40).join('\n');
  const approvalOptions = getApprovalOptions(tail);
  const hasApprovalWords = /(approval|approve|allow|deny|reject|sandbox|command|file change|patch|tool call|exec_command|apply_patch)/i.test(tail);
  const hasPromptWords = /(continue|cancel|proceed|run this|apply this|allow this)/i.test(tail);
  const hasToolSignature = /(Bash|Edit|Write|Read|Grep|Glob|Fetch|exec_command|apply_patch)\s*\(/i.test(tail);
  const needsApproval = approvalOptions >= 2 && (hasApprovalWords || hasPromptWords || hasToolSignature);

  return {
    needsApproval,
    approvalOptions: needsApproval ? approvalOptions : 0,
    approvalCommand: needsApproval ? extractApprovalCommand(plain) : '',
  };
}

function parseGeminiApproval(plain) {
  const tail = plain.split('\n').slice(-50).join('\n');
  const approvalOptions = getApprovalOptions(tail);
  const hasTrustPrompt = /Do you trust the files in this folder|Trusting a folder allows Gemini CLI/i.test(tail);
  const hasApprovalWords = /(approve|approval|allow|deny|reject|trust|permission|confirm|activate|skill|shell command|execute code|run command|local configurations)/i.test(tail);
  const hasPromptWords = /(continue|cancel|proceed|trust folder|don't trust|yes|no)/i.test(tail);
  const needsApproval = approvalOptions >= 2 && (hasTrustPrompt || hasApprovalWords || hasPromptWords);

  return {
    needsApproval,
    approvalOptions: needsApproval ? approvalOptions : 0,
    approvalCommand: needsApproval ? extractApprovalCommand(plain) : '',
  };
}

function parseApprovalState(provider, plain) {
  if (provider === 'claude') return parseClaudeApproval(plain);
  if (provider === 'codex') return parseCodexApproval(plain);
  if (provider === 'gemini') return parseGeminiApproval(plain);

  const geminiLike = parseGeminiApproval(plain);
  if (geminiLike.needsApproval) return geminiLike;
  const codexLike = parseCodexApproval(plain);
  if (codexLike.needsApproval) return codexLike;
  return parseClaudeApproval(plain);
}

function createStreamPayload(rawContent, provider, options = {}) {
  const plain = stripAnsi(rawContent);
  const { needsApproval, approvalOptions, approvalCommand } = parseApprovalState(provider, plain);

  return {
    target: options.target || currentTarget,
    mode: options.mode || 'replace',
    ansi: rawContent,
    html: ansiToHtml(rawContent),
    plain,
    provider,
    needsApproval,
    approvalOptions,
    approvalCommand,
    timestamp: Date.now(),
  };
}

function getCodexSubmitDelayMs(text) {
  const normalized = String(text || '');
  // Codex sometimes needs extra time to ingest pasted text before Enter is honored.
  // Scale the wait with the prompt size, but keep it bounded so short prompts stay snappy.
  return Math.min(2500, Math.max(600, 400 + normalized.length * 8));
}

function pasteTextToPane(target, text, { bracketed = false } = {}) {
  const bufferName = 'cc-remote-send';
  execFileSync('tmux', ['set-buffer', '-b', bufferName, '--', String(text || '')], {
    timeout: 5000,
  });

  const args = ['paste-buffer', '-d', '-b', bufferName, '-t', target];
  if (bracketed) args.splice(1, 0, '-p');
  execFileSync('tmux', args, { timeout: 5000 });
}

function normalizePaneCapture(text) {
  return stripAnsi(String(text || '')).replace(/\r/g, '');
}

function getAppendedCaptureDelta(previousCapture, currentCapture) {
  const previous = normalizePaneCapture(previousCapture);
  const current = normalizePaneCapture(currentCapture);
  if (!previous) return current;
  if (current.startsWith(previous)) return current.slice(previous.length);
  const previousIndex = current.lastIndexOf(previous);
  if (previousIndex !== -1) return current.slice(previousIndex + previous.length);
  return current === previous ? '' : current;
}

function hasCodexSubmissionSignal(delta) {
  const normalized = normalizePaneCapture(delta);
  if (!normalized.trim()) return false;
  return /(• Working\b|esc to interrupt|^\s*•\s+\S)/im.test(normalized);
}

function waitForCodexSubmission(target, baselineCapture) {
  const pollDelays = [120, 180, 260, 400, 650, 900];
  for (const delay of pollDelays) {
    sleep(delay);
    const currentCapture = getPaneText(target);
    const delta = getAppendedCaptureDelta(baselineCapture, currentCapture);
    if (hasCodexSubmissionSignal(delta)) return true;
  }
  return false;
}

function sendMessage(target, text, provider) {
  const normalizedProvider = KNOWN_PROVIDERS.has(provider) ? provider : 'unknown';

  switch (normalizedProvider) {
    case 'claude':
    case 'gemini':
    case 'unknown':
    default:
      execSync(
        `tmux send-keys -t ${escapeShell(target)} -l ${escapeShell(text)}`,
        { timeout: 5000 }
      );
      execSync(
        `tmux send-keys -t ${escapeShell(target)} Enter`,
        { timeout: 5000 }
      );
      return;
    case 'codex':
      // Codex is more reliable when the prompt is delivered as a bracketed paste
      // rather than a stream of typed characters.
      pasteTextToPane(target, text, { bracketed: true });
      const pastedCapture = getPaneText(target);
      sleep(getCodexSubmitDelayMs(text));
      execSync(
        `tmux send-keys -t ${escapeShell(target)} Enter`,
        { timeout: 5000 }
      );
      if (!waitForCodexSubmission(target, pastedCapture)) {
        sleep(220);
        execSync(
          `tmux send-keys -t ${escapeShell(target)} Enter`,
          { timeout: 5000 }
        );
      }
      return;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      body += chunk;
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function handleStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });

  let lastContent = '';
  let lastTarget = getResolvedPaneTarget(currentTarget);
  let lastProvider = 'unknown';

  const interval = setInterval(() => {
    try {
      const resolvedTarget = getResolvedPaneTarget(currentTarget);
      const content = execSync(
        `tmux capture-pane -t ${escapeShell(currentTarget)} -p -e -S -200`,
        { encoding: 'utf-8', timeout: 2000 }
      );
      const targetChanged = resolvedTarget !== lastTarget;
      const provider = targetChanged || content !== lastContent
        ? (() => {
          const command = getPaneCurrentCommand(currentTarget);
          const commandProvider = detectProviderFromCommand(command);
            return commandProvider !== 'unknown'
              ? commandProvider
              : detectProviderFromText(content);
          })()
        : lastProvider;

      if (content !== lastContent || targetChanged || provider !== lastProvider) {
        let message = createStreamPayload(content, provider, { mode: 'replace', target: resolvedTarget });
        if (!targetChanged && provider === lastProvider && content.startsWith(lastContent)) {
          message = createStreamPayload(content.slice(lastContent.length), provider, { mode: 'append', target: resolvedTarget });
        }

        lastContent = content;
        lastTarget = resolvedTarget;
        lastProvider = provider;

        const payload = JSON.stringify(message);

        res.write(`data: ${payload}\n\n`);
      }
    } catch (e) {
      res.write(`data: ${JSON.stringify({ error: e.message })}\n\n`);
    }
  }, CAPTURE_INTERVAL);

  req.on('close', () => clearInterval(interval));
}

function handleSend(res, body) {
  try {
    const { text, target } = JSON.parse(body);
    const sendTarget = getResolvedPaneTarget(target || currentTarget);
    const provider = getProviderForTarget(sendTarget);
    sendMessage(sendTarget, text, provider);
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ ok: true, provider, target: sendTarget }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleKey(res, body) {
  try {
    const { key, target } = JSON.parse(body);
    const allowed = [
      'Enter', 'Tab', 'Escape', 'Up', 'Down', 'Left', 'Right',
      'C-c', 'C-d', 'C-z', 'C-l', 'C-a', 'C-e',
      'y', 'n', 'q', 'Space', 'BSpace',
      '1', '2', '3',
    ];
    if (!allowed.includes(key)) {
      res.writeHead(400, jsonHeaders);
      res.end(JSON.stringify({ error: 'Key not allowed' }));
      return;
    }
    const sendTarget = getResolvedPaneTarget(target || currentTarget);
    execSync(
      `tmux send-keys -t ${escapeShell(sendTarget)} ${key}`,
      { timeout: 5000 }
    );
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ ok: true, target: sendTarget }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleSessions(res) {
  try {
    const output = execSync(
      `tmux list-sessions -F '#{session_name}:#{session_windows}:#{session_attached}'`,
      { encoding: 'utf-8', timeout: 5000 }
    );
    const currentSession = currentTarget.split(':')[0];
    const sessions = output
      .trim()
      .split('\n')
      .map((line) => {
        const [name, windows, attached] = line.split(':');
        // Get aggregated activity for all panes in this session
        let sessionActivity = 'idle';
        try {
          const panesOutput = execSync(
            `tmux list-panes -s -t ${escapeShell(name)} -F '#{window_index}:#{pane_index}:#{pane_current_command}'`,
            { encoding: 'utf-8', timeout: 3000 }
          );
          const activities = panesOutput.trim().split('\n').map((paneLine) => {
            const [wIdx, pIdx, cmd] = paneLine.split(':');
            const pTarget = `${name}:${wIdx}.${pIdx}`;
            const pProvider = getProviderForTarget(pTarget, cmd);
            return detectPaneActivity(pTarget, cmd, pProvider);
          });
          // Priority: approval > active > waiting > idle
          if (activities.includes('approval')) sessionActivity = 'approval';
          else if (activities.includes('active')) sessionActivity = 'active';
          else if (activities.includes('waiting')) sessionActivity = 'waiting';
        } catch {}
        return { name, windows: Number(windows), attached: attached === '1', active: name === currentSession, activity: sessionActivity };
      });
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ sessions, currentTarget }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

// --- Pane activity tracking ---
// Stores { hash, timestamp } per pane target
const paneSnapshots = new Map();

function getSimpleHash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  }
  return h;
}

// Detect pane activity state:
// 'idle'     - shell prompt (bash/zsh/fish), no AI CLI running
// 'active'   - output is changing (AI is generating)
// 'approval' - approval prompt detected
// 'waiting'  - AI CLI is running but output is not changing (waiting for input)
function detectPaneActivity(target, command, provider) {
  const isShell = /^(bash|zsh|fish|sh)$/.test(command);
  if (isShell) return 'idle';

  try {
    const content = execSync(
      `tmux capture-pane -t ${escapeShell(target)} -p -S -20`,
      { encoding: 'utf-8', timeout: 1000 }
    );
    const hash = getSimpleHash(content);
    const now = Date.now();
    const prev = paneSnapshots.get(target);

    // Only update timestamp when hash actually changes
    const lastChangedAt = (prev && prev.hash === hash) ? prev.lastChangedAt : now;
    paneSnapshots.set(target, { hash, lastChangedAt });

    // Check approval
    const plain = stripAnsi(content);
    const approval = parseApprovalState(provider, plain);
    if (approval.needsApproval) return 'approval';

    // Output changed within last 8 seconds = actively generating
    if ((now - lastChangedAt) < 8000) return 'active';

    // AI CLI running but output stable = waiting for input
    return 'waiting';
  } catch {
    return 'waiting';
  }
}

function handleWindows(res) {
  try {
    const sessionName = currentTarget.split(':')[0];
    // List all panes across all windows in this session
    const output = execSync(
      `tmux list-panes -s -t ${escapeShell(sessionName)} -F '#{window_index}:#{window_name}:#{pane_index}:#{pane_current_command}:#{pane_active}:#{window_active}'`,
      { encoding: 'utf-8', timeout: 5000 }
    );
    const panes = output.trim().split('\n').map((line) => {
      const [winIndex, winName, paneIndex, command, paneActive, winActive] = line.split(':');
      const target = `${sessionName}:${winIndex}.${paneIndex}`;
      const provider = getProviderForTarget(target, command);
      return {
        windowIndex: Number(winIndex),
        windowName: winName,
        paneIndex: Number(paneIndex),
        command,
        provider,
        active: paneActive === '1' && winActive === '1',
        target,
        activity: detectPaneActivity(target, command, provider),
      };
    });
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ panes, currentTarget }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleSessionCreate(res, body) {
  try {
    const { name, dir } = JSON.parse(body);
    if (!name || !/^[a-zA-Z0-9_-]+$/.test(name)) {
      res.writeHead(400, jsonHeaders);
      res.end(JSON.stringify({ error: 'Invalid session name (alphanumeric, -, _ only)' }));
      return;
    }
    const startDir = dir || os.homedir();
    execSync(
      `tmux new-session -d -s ${escapeShell(name)} -c ${escapeShell(startDir)}`,
      { timeout: 5000 }
    );
    currentTarget = name;
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ ok: true, currentTarget }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleDirs(res, query) {
  try {
    const base = query.get('dir') || os.homedir();
    const entries = fs.readdirSync(base, { withFileTypes: true });
    const dirs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => ({
        name: e.name,
        path: path_.join(base, e.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ current: base, dirs }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleSessionSwitch(res, body) {
  try {
    const { session } = JSON.parse(body);
    currentTarget = session;
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ ok: true, currentTarget }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleWindowSwitch(res, body) {
  try {
    const { target } = JSON.parse(body);
    if (target) {
      currentTarget = target;
    } else {
      // Backward compat: { index } switches window
      const { index } = JSON.parse(body);
      const sessionName = currentTarget.split(':')[0];
      currentTarget = `${sessionName}:${Number(index)}`;
    }
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ ok: true, currentTarget }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function getPaneCwd() {
  return execSync(
    `tmux display-message -t ${escapeShell(currentTarget)} -p '#{pane_current_path}'`,
    { encoding: 'utf-8', timeout: 2000 }
  ).trim();
}

function handleFiles(res, query) {
  try {
    const cwd = getPaneCwd();
    const dir = query.get('dir') || '';
    const includeHidden = query.get('hidden') === '1';
    const includeMeta = query.get('meta') === '1';
    const targetDir = dir ? path_.resolve(cwd, dir) : cwd;

    const entries = fs.readdirSync(targetDir, { withFileTypes: true });
    const files = entries
      .filter((e) => includeHidden || !e.name.startsWith('.'))
      .map((e) => {
        const rel = dir ? dir + '/' + e.name : e.name;
        const base = { name: e.name, isDir: e.isDirectory(), path: rel };
        if (includeMeta) {
          try {
            const st = fs.statSync(path_.join(targetDir, e.name));
            return { ...base, size: e.isDirectory() ? 0 : st.size, mtime: st.mtimeMs };
          } catch { return base; }
        }
        return base;
      })
      .sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ cwd, dir: dir || '.', files }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleFileSearch(res, query) {
  try {
    const cwd = execSync(
      `tmux display-message -t ${escapeShell(currentTarget)} -p '#{pane_current_path}'`,
      { encoding: 'utf-8', timeout: 2000 }
    ).trim();

    const q = query.get('q') || '';
    if (!q) { res.writeHead(200, jsonHeaders); res.end(JSON.stringify({ files: [] })); return; }

    // Use find to search files, limit to 50 results, ignore hidden dirs
    const output = execSync(
      `find ${escapeShell(cwd)} -not -path '*/.*' -iname ${escapeShell('*' + q + '*')} -type f 2>/dev/null | head -50`,
      { encoding: 'utf-8', timeout: 5000 }
    );

    const files = output.trim().split('\n').filter(Boolean).map((abs) => {
      const rel = path_.relative(cwd, abs);
      return { name: path_.basename(rel), path: rel, isDir: false };
    });

    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ cwd, files }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

const CLAUDE_BUILTIN_COMMANDS = [
  { name: '/help', description: 'ヘルプを表示' },
  { name: '/clear', description: '会話をクリア' },
  { name: '/compact', description: '会話を要約して圧縮' },
  { name: '/cost', description: '利用コストを表示' },
  { name: '/status', description: 'アカウント状態を表示' },
  { name: '/init', description: 'CLAUDE.mdを初期化' },
  { name: '/memory', description: 'メモリを編集' },
  { name: '/review', description: 'コードレビュー' },
  { name: '/doctor', description: '設定を診断' },
  { name: '/login', description: 'ログイン' },
  { name: '/logout', description: 'ログアウト' },
  { name: '/bug', description: 'バグレポートを作成' },
  { name: '/config', description: '設定を表示・変更' },
];

const GEMINI_BUILTIN_COMMANDS = [
  { name: '/help', description: 'コマンド一覧とヘルプを表示' },
  { name: '/quit', description: '対話セッションを終了' },
  { name: '/memory show', description: '現在読み込まれているメモリを表示' },
  { name: '/memory reload', description: 'GEMINI.md などのコンテキストを再読み込み' },
  { name: '/commands reload', description: 'custom slash commands を再読み込み' },
  { name: '/skills list', description: '利用可能な skills を表示' },
  { name: '/skills reload', description: 'skills を再読み込み' },
  { name: '/mcp reload', description: 'MCP servers を再読み込み' },
  { name: '/extensions reload', description: 'extensions を再読み込み' },
  { name: '/agents reload', description: 'agent registry を再読み込み' },
  { name: '/tools', description: '利用可能な tools を表示' },
  { name: '/theme', description: 'テーマを変更' },
];

function parseSkillFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  const meta = { name: '', description: '' };
  if (!match) return meta;

  const lines = match[1].split('\n');
  for (const line of lines) {
    const nameMatch = line.match(/^name:\s*(.+)\s*$/);
    if (nameMatch) meta.name = nameMatch[1].trim().replace(/^['"]|['"]$/g, '');

    const descriptionMatch = line.match(/^description:\s*(.+)\s*$/);
    if (descriptionMatch) meta.description = descriptionMatch[1].trim().replace(/^['"]|['"]$/g, '');
  }

  return meta;
}

function readSkillCommand(filePath, { prefix, fallbackName }) {
  let name = fallbackName;
  let description = '';

  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const meta = parseSkillFrontmatter(content);
    if (meta.name) name = meta.name;
    if (meta.description) {
      description = meta.description;
    } else {
      const lines = content
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('---') && !line.startsWith('#'));
      if (lines.length > 0) description = lines[0].slice(0, 140);
    }
  } catch {}

  return {
    name: `${prefix}${name}`,
    insertText: `${prefix}${name}`,
    description,
    type: 'skill',
  };
}

function getAncestorDirs(startDir) {
  const dirs = [];
  let current = path_.resolve(startDir);
  while (true) {
    dirs.push(current);
    const parent = path_.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function getAncestorSkillRoots(relativeDir) {
  const roots = [];
  const seen = new Set();
  for (const dir of getAncestorDirs(process.cwd())) {
    const candidate = path_.join(dir, relativeDir);
    try {
      if (!fs.statSync(candidate).isDirectory()) continue;
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      roots.push(candidate);
    } catch {}
  }
  return roots;
}

function collectSkillDefinitionFiles(baseDir, { includeHidden = false, maxDepth = 3, fileNames = ['SKILL.md'] } = {}) {
  const skillFiles = [];
  const fileNameSet = new Set(fileNames);

  function walk(dir, depth) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!includeHidden && entry.name.startsWith('.')) continue;
      const fullPath = path_.join(dir, entry.name);
      if (entry.isFile() && fileNameSet.has(entry.name)) {
        skillFiles.push(fullPath);
        continue;
      }
      if (entry.isDirectory() && depth < maxDepth) {
        walk(fullPath, depth + 1);
      }
    }
  }

  walk(baseDir, 0);
  return skillFiles;
}

function collectFilesByExtension(baseDir, extension, { includeHidden = false, maxDepth = 3 } = {}) {
  const files = [];

  function walk(dir, depth) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!includeHidden && entry.name.startsWith('.')) continue;
      const fullPath = path_.join(dir, entry.name);
      if (entry.isFile() && entry.name.endsWith(extension)) {
        files.push(fullPath);
        continue;
      }
      if (entry.isDirectory() && depth < maxDepth) {
        walk(fullPath, depth + 1);
      }
    }
  }

  walk(baseDir, 0);
  return files;
}

function dedupeAndSortCommands(commands) {
  const deduped = new Map();
  for (const command of commands) {
    if (!command || deduped.has(command.name)) continue;
    deduped.set(command.name, command);
  }
  return [...deduped.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function collectClaudeSkillCommands() {
  const skillFiles = getAncestorSkillRoots(path_.join('.claude', 'skills'))
    .flatMap((skillsDir) => collectSkillDefinitionFiles(skillsDir, {
      includeHidden: true,
      maxDepth: 4,
      fileNames: ['SKILL.md', 'instructions.md'],
    }));

  return dedupeAndSortCommands(
    skillFiles.map((skillFile) => {
      const skillDir = path_.basename(path_.dirname(skillFile));
      return readSkillCommand(skillFile, { prefix: '/', fallbackName: skillDir });
    })
  );
}

function getCodexSkillCommandName(skillFile, rawSkillName) {
  const parts = skillFile.split(path_.sep).filter(Boolean);
  const skillsIndex = parts.lastIndexOf('skills');
  if (skillsIndex >= 3) {
    const pluginHash = parts[skillsIndex - 1];
    const pluginName = parts[skillsIndex - 2];
    if (pluginHash && /^[a-f0-9]{20,}$/i.test(pluginHash) && pluginName) {
      return `${pluginName}:${rawSkillName}`;
    }
  }
  return rawSkillName;
}

function collectCodexSkillCommands() {
  const projectAndUserSkillFiles = [
    ...getAncestorSkillRoots(path_.join('.claude', 'skills')).flatMap((skillsDir) => collectSkillDefinitionFiles(skillsDir, {
      includeHidden: true,
      maxDepth: 4,
      fileNames: ['SKILL.md', 'instructions.md'],
    })),
    ...getAncestorSkillRoots(path_.join('.codex', 'skills')).flatMap((skillsDir) => collectSkillDefinitionFiles(skillsDir, {
      includeHidden: true,
      maxDepth: 4,
      fileNames: ['SKILL.md'],
    })),
  ];
  const pluginSkillFiles = collectSkillDefinitionFiles(path_.join(os.homedir(), '.codex', 'plugins', 'cache'), {
    includeHidden: true,
    maxDepth: 8,
    fileNames: ['SKILL.md'],
  });

  const skillFiles = [...projectAndUserSkillFiles, ...pluginSkillFiles];

  return dedupeAndSortCommands(
    skillFiles.map((skillFile) => {
    const skillDir = path_.basename(path_.dirname(skillFile));
      const command = readSkillCommand(skillFile, { prefix: '$', fallbackName: skillDir });
      const rawSkillName = command.name.replace(/^\$/, '');
      const resolvedName = getCodexSkillCommandName(skillFile, rawSkillName);
      return {
        ...command,
        name: `$${resolvedName}`,
        insertText: `$${resolvedName}`,
      };
    })
  );
}

function getAncestorRoots(relativeDir) {
  const roots = [];
  const seen = new Set();
  for (const dir of getAncestorDirs(process.cwd())) {
    const candidate = path_.join(dir, relativeDir);
    try {
      if (!fs.statSync(candidate).isDirectory()) continue;
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      roots.push(candidate);
    } catch {}
  }
  return roots;
}

function unquoteTomlString(value) {
  if (!value) return '';
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'");
  }
  return trimmed;
}

function readGeminiCommand(filePath, baseDir) {
  const relativePath = path_.relative(baseDir, filePath);
  const commandName = relativePath
    .replace(/\.toml$/i, '')
    .split(path_.sep)
    .join(':');
  let description = '';

  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const descriptionMatch = content.match(/^description\s*=\s*(.+)\s*$/m);
    if (descriptionMatch) description = unquoteTomlString(descriptionMatch[1]);
  } catch {}

  return {
    name: `/${commandName}`,
    insertText: `/${commandName}`,
    description,
    type: 'command',
  };
}

function readGeminiSkillCommand(filePath, { baseInsertText = '' } = {}) {
  const skillDir = path_.basename(path_.dirname(filePath));
  const skill = readSkillCommand(filePath, { prefix: '', fallbackName: skillDir });
  const prompt = baseInsertText || `Use the "${skill.name}" skill for this task.\n`;
  return {
    ...skill,
    insertText: prompt,
  };
}

function collectGeminiCustomCommands() {
  const commandRoots = [
    ...getAncestorRoots(path_.join('.agents', 'commands')),
    ...getAncestorRoots(path_.join('.gemini', 'commands')),
    path_.join(os.homedir(), '.agents', 'commands'),
    path_.join(os.homedir(), '.gemini', 'commands'),
  ];

  const commandFiles = commandRoots.flatMap((commandsDir) => collectFilesByExtension(commandsDir, '.toml', {
    includeHidden: true,
    maxDepth: 6,
  }));

  return dedupeAndSortCommands(
    commandFiles.map((commandFile) => {
      const matchingRoot = commandRoots.find((root) => commandFile.startsWith(root + path_.sep) || commandFile === root);
      return readGeminiCommand(commandFile, matchingRoot || path_.dirname(commandFile));
    })
  );
}

function collectGeminiSkillCommands() {
  const skillRoots = [
    ...getAncestorRoots(path_.join('.agents', 'skills')),
    ...getAncestorRoots(path_.join('.gemini', 'skills')),
    path_.join(os.homedir(), '.agents', 'skills'),
    path_.join(os.homedir(), '.gemini', 'skills'),
  ];

  const skillFiles = skillRoots.flatMap((skillsDir) => collectSkillDefinitionFiles(skillsDir, {
    includeHidden: true,
    maxDepth: 4,
    fileNames: ['SKILL.md'],
  }));

  return dedupeAndSortCommands(
    skillFiles.map((skillFile) => readGeminiSkillCommand(skillFile))
  );
}

function resolveCommandProvider(queryProvider) {
  if (KNOWN_PROVIDERS.has(queryProvider)) return queryProvider;
  return getProviderForTarget(currentTarget);
}

function handleCommands(res, query) {
  try {
    const provider = resolveCommandProvider(query.get('provider'));
    const builtins = provider === 'claude'
      ? CLAUDE_BUILTIN_COMMANDS.map((command) => ({ ...command, insertText: command.name, type: 'builtin' }))
      : provider === 'gemini'
        ? GEMINI_BUILTIN_COMMANDS.map((command) => ({ ...command, insertText: command.name, type: 'builtin' }))
        : [];
    const commands = provider === 'gemini' ? collectGeminiCustomCommands() : [];
    const skills = provider === 'codex'
      ? collectCodexSkillCommands()
      : provider === 'gemini'
        ? collectGeminiSkillCommands()
        : collectClaudeSkillCommands();

    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ provider, commands: [...builtins, ...commands, ...skills] }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleStatus(res) {
  try {
    const resolvedTarget = getResolvedPaneTarget(currentTarget);
    const output = execSync(
      `tmux display-message -t ${escapeShell(resolvedTarget)} -p '#{session_name}:#{window_index}:#{window_name}:#{pane_current_command}'`,
      { encoding: 'utf-8', timeout: 5000 }
    );
    const capture = getPaneText(resolvedTarget);
    const plain = stripAnsi(capture);
    const [session, windowIndex, windowName, command] = output.trim().split(':');
    const provider = getProviderForTarget(resolvedTarget, command);
    const approvalState = parseApprovalState(provider, plain);
    const currentFrame = createStreamPayload(capture, provider, { mode: 'replace', target: resolvedTarget });
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({
      session,
      windowIndex,
      windowName,
      command,
      provider,
      currentTarget,
      resolvedTarget,
      needsApproval: approvalState.needsApproval,
      approvalOptions: approvalState.approvalOptions,
      approvalCommand: approvalState.approvalCommand,
      terminalFrame: currentFrame,
    }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

// --- System stats ---

let prevCpuIdle = 0;
let prevCpuTotal = 0;
let cpuUsagePercent = 0;

function updateCpuUsage() {
  try {
    const stat = fs.readFileSync('/proc/stat', 'utf-8');
    const line = stat.split('\n')[0]; // "cpu  user nice system idle ..."
    const parts = line.trim().split(/\s+/).slice(1).map(Number);
    const idle = parts[3] + (parts[4] || 0); // idle + iowait
    const total = parts.reduce((a, b) => a + b, 0);
    if (prevCpuTotal > 0) {
      const dTotal = total - prevCpuTotal;
      const dIdle = idle - prevCpuIdle;
      cpuUsagePercent = dTotal > 0 ? Math.round((1 - dIdle / dTotal) * 100) : 0;
    }
    prevCpuIdle = idle;
    prevCpuTotal = total;
  } catch {}
}

// Sample CPU every 2 seconds
setInterval(updateCpuUsage, 2000);
updateCpuUsage();

function readCpuTemp() {
  // Walk /sys/class/hwmon/* and pick the CPU die temperature sensor.
  // Priority: coretemp (Intel: "Package id 0" / "Core 0") > k10temp (AMD: "Tctl") > zenpower
  // Falls back to acpitz (often a fixed dummy value of 20°C) only if nothing else found.
  const CPU_DRIVERS = ['coretemp', 'k10temp', 'zenpower', 'cpu_thermal'];
  const PREFERRED_LABELS = ['Package id 0', 'Tctl', 'Tdie', 'Core 0'];
  try {
    const entries = fs.readdirSync('/sys/class/hwmon');
    for (const driver of CPU_DRIVERS) {
      for (const entry of entries) {
        const base = `/sys/class/hwmon/${entry}`;
        let name;
        try { name = fs.readFileSync(`${base}/name`, 'utf-8').trim(); } catch { continue; }
        if (name !== driver) continue;
        // Pick a temperature input — prefer labelled ones
        let chosen = null;
        for (let i = 1; i <= 16; i++) {
          const inputPath = `${base}/temp${i}_input`;
          if (!fs.existsSync(inputPath)) continue;
          let label = '';
          try { label = fs.readFileSync(`${base}/temp${i}_label`, 'utf-8').trim(); } catch {}
          if (PREFERRED_LABELS.includes(label)) { chosen = inputPath; break; }
          if (!chosen) chosen = inputPath;
        }
        if (chosen) {
          const milli = Number(fs.readFileSync(chosen, 'utf-8').trim());
          if (Number.isFinite(milli) && milli > 0) return Math.round(milli / 1000);
        }
      }
    }
    // Last resort: acpitz (usually unreliable but better than nothing)
    try {
      const v = Number(fs.readFileSync('/sys/class/thermal/thermal_zone0/temp', 'utf-8').trim());
      if (Number.isFinite(v) && v > 0) return Math.round(v / 1000);
    } catch {}
  } catch {}
  return null;
}

function handleSystemStats(res) {
  try {
    // CPU temperature
    const cpuTemp = readCpuTemp();

    // Memory
    const meminfo = fs.readFileSync('/proc/meminfo', 'utf-8');
    const memParse = (key) => {
      const m = meminfo.match(new RegExp(`${key}:\\s+(\\d+)`));
      return m ? Number(m[1]) : 0;
    };
    const memTotalKB = memParse('MemTotal');
    const memAvailKB = memParse('MemAvailable');
    const swapTotalKB = memParse('SwapTotal');
    const swapFreeKB = memParse('SwapFree');

    // Load average
    const loadavg = fs.readFileSync('/proc/loadavg', 'utf-8').trim().split(/\s+/);

    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({
      cpu: {
        temp: cpuTemp,
        usage: cpuUsagePercent,
      },
      mem: {
        totalMB: Math.round(memTotalKB / 1024),
        usedMB: Math.round((memTotalKB - memAvailKB) / 1024),
        usagePercent: Math.round((1 - memAvailKB / memTotalKB) * 100),
      },
      swap: {
        totalMB: Math.round(swapTotalKB / 1024),
        usedMB: Math.round((swapTotalKB - swapFreeKB) / 1024),
      },
      load: {
        avg1: parseFloat(loadavg[0]),
        avg5: parseFloat(loadavg[1]),
        avg15: parseFloat(loadavg[2]),
      },
    }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

// --- File read/write ---

function handleFileRead(res, query) {
  try {
    const filePath = query.get('path');
    if (!filePath) {
      res.writeHead(400, jsonHeaders);
      res.end(JSON.stringify({ error: 'path required' }));
      return;
    }
    const resolved = path_.resolve(filePath);
    const stat = fs.statSync(resolved);
    if (stat.size > 1024 * 1024) {
      res.writeHead(400, jsonHeaders);
      res.end(JSON.stringify({ error: 'File too large (>1MB)' }));
      return;
    }
    const content = fs.readFileSync(resolved, 'utf-8');
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ path: resolved, content, size: stat.size }));
  } catch (e) {
    res.writeHead(e.code === 'ENOENT' ? 404 : 500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleFileWrite(res, body) {
  try {
    const { path: filePath, content } = JSON.parse(body);
    if (!filePath || typeof content !== 'string') {
      res.writeHead(400, jsonHeaders);
      res.end(JSON.stringify({ error: 'path and content required' }));
      return;
    }
    const resolved = path_.resolve(filePath);
    fs.writeFileSync(resolved, content, 'utf-8');
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ ok: true, path: resolved }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleFileMkdir(res, body) {
  try {
    const { path: p } = JSON.parse(body);
    if (!p) { res.writeHead(400, jsonHeaders); res.end(JSON.stringify({ error: 'path required' })); return; }
    const resolved = path_.resolve(p);
    fs.mkdirSync(resolved, { recursive: true });
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ ok: true, path: resolved }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleFileDelete(res, body) {
  try {
    const { path: p, recursive } = JSON.parse(body);
    if (!p) { res.writeHead(400, jsonHeaders); res.end(JSON.stringify({ error: 'path required' })); return; }
    const resolved = path_.resolve(p);
    // Safety: refuse to delete root-ish paths
    if (resolved === '/' || resolved === '' || resolved.length < 4) {
      res.writeHead(400, jsonHeaders);
      res.end(JSON.stringify({ error: 'refusing to delete root' }));
      return;
    }
    const st = fs.statSync(resolved);
    if (st.isDirectory()) {
      if (recursive) {
        fs.rmSync(resolved, { recursive: true, force: true });
      } else {
        fs.rmdirSync(resolved);
      }
    } else {
      fs.unlinkSync(resolved);
    }
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ ok: true }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

function handleFileRename(res, body) {
  try {
    const { from, to } = JSON.parse(body);
    if (!from || !to) { res.writeHead(400, jsonHeaders); res.end(JSON.stringify({ error: 'from and to required' })); return; }
    const fromResolved = path_.resolve(from);
    const toResolved = path_.resolve(to);
    fs.renameSync(fromResolved, toResolved);
    res.writeHead(200, jsonHeaders);
    res.end(JSON.stringify({ ok: true, path: toResolved }));
  } catch (e) {
    res.writeHead(500, jsonHeaders);
    res.end(JSON.stringify({ error: e.message }));
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const path = url.pathname;

  // API GET endpoints (before static files)
  if (req.method === 'GET') {
    if (path === '/stream') { handleStream(req, res); return; }
    if (path === '/sessions') { handleSessions(res); return; }
    if (path === '/windows') { handleWindows(res); return; }
    if (path === '/status') { handleStatus(res); return; }
    if (path === '/files') { handleFiles(res, url.searchParams); return; }
    if (path === '/files/search') { handleFileSearch(res, url.searchParams); return; }
    if (path === '/commands') { handleCommands(res, url.searchParams); return; }
    if (path === '/dirs') { handleDirs(res, url.searchParams); return; }
    if (path === '/system-stats') { handleSystemStats(res); return; }
    if (path === '/files/read') { handleFileRead(res, url.searchParams); return; }
    if (path === '/manifest.json') {
      const manifest = {
        name: 'CC Remote', short_name: 'CCRemote', description: 'Remote control for Claude Code via tmux',
        start_url: '/', display: 'standalone', background_color: '#0d1117', theme_color: '#0d1117',
        icons: [
          { src: '/icon.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'any' },
          { src: '/icon.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      };
      res.writeHead(200, { 'Content-Type': 'application/manifest+json' });
      res.end(JSON.stringify(manifest));
      return;
    }
    if (path === '/icon.svg') {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#0d1117"/><text x="256" y="300" text-anchor="middle" font-family="monospace" font-size="200" font-weight="bold" fill="#58a6ff">CC</text><circle cx="400" cy="120" r="40" fill="#3fb950"/></svg>`;
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end(svg);
      return;
    }
    if (path === '/sw.js') {
      // Derive cache version from the hashed asset filenames in dist/
      let cacheVersion = 'v1';
      try {
        const assets = fs.readdirSync(path_.join(DIST_DIR, 'assets'));
        const jsFile = assets.find(f => f.endsWith('.js'));
        if (jsFile) cacheVersion = jsFile.replace(/\.[^.]+$/, '');
      } catch {}
      const sw = `const CACHE_NAME='cc-remote-${cacheVersion}';`
        + `const API_PATHS=['/stream','/send','/key','/session','/window','/status','/sessions','/files','/commands','/system-stats','/dirs'];`
        + `self.addEventListener('install',()=>{self.skipWaiting()});`
        + `self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE_NAME).map(k=>caches.delete(k)))));self.clients.claim()});`
        + `self.addEventListener('fetch',e=>{const u=e.request.url;if(API_PATHS.some(p=>u.includes(p)))return;`
        + `e.respondWith(fetch(e.request).then(r=>{if(r.ok){const c=r.clone();caches.open(CACHE_NAME).then(cache=>cache.put(e.request,c))}return r}).catch(()=>caches.match(e.request)))});`;
      res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache' });
      res.end(sw);
      return;
    }
  }

  // Static files from client/dist
  if (req.method === 'GET') {
    const filePath = path_.join(DIST_DIR, path === '/' ? 'index.html' : path);
    if (!filePath.startsWith(DIST_DIR)) { res.writeHead(403); res.end(); return; }
    try {
      const data = fs.readFileSync(filePath);
      const ext = path_.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(data);
      return;
    } catch {
      // SPA fallback
      try {
        const html = fs.readFileSync(path_.join(DIST_DIR, 'index.html'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      } catch {
        res.writeHead(404); res.end('Not found'); return;
      }
    }
  }

  // POST endpoints
  if (req.method === 'POST') {
    let body;
    try {
      body = await readBody(req);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }

    if (path === '/send') return handleSend(res, body);
    if (path === '/key') return handleKey(res, body);
    if (path === '/window') return handleWindowSwitch(res, body);
    if (path === '/session') return handleSessionSwitch(res, body);
    if (path === '/session/create') return handleSessionCreate(res, body);
    if (path === '/files/write') return handleFileWrite(res, body);
    if (path === '/files/mkdir') return handleFileMkdir(res, body);
    if (path === '/files/delete') return handleFileDelete(res, body);
    if (path === '/files/rename') return handleFileRename(res, body);

    res.writeHead(404);
    res.end();
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = getNetworkIPs();
  console.log('');
  console.log('  CC Remote is running');
  console.log(`  Local:   http://localhost:${PORT}`);
  if (ips.lan) console.log(`  LAN:     http://${ips.lan}:${PORT}`);
  if (ips.vpn) console.log(`  VPN:     http://${ips.vpn}:${PORT}`);
  console.log(`  Session: ${currentTarget}`);
  console.log('');
});
