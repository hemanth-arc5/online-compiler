import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import JSZip from 'jszip';
import {
  Activity, ChevronDown, ChevronRight, CircleStop, Code2, Download,
  FileCode2, FilePlus2, FileText, Folder, FolderPlus, FolderUp, Globe2,
  HardDriveDownload, LoaderCircle, Package, Play, Plus, RefreshCw, RotateCcw,
  Save, SquareTerminal, Trash2, Upload, X, Pencil, PanelBottom,
  PanelRight, CircleHelp, CheckCircle2, AlertCircle, Wifi, WifiOff
} from 'lucide-react';

const LANGUAGES = [
  ['auto', 'Auto detect'], ['c', 'C'], ['cpp', 'C++'], ['python', 'Python'],
  ['java', 'Java'], ['javascript', 'JavaScript (Node.js)'], ['typescript', 'TypeScript'],
  ['go', 'Go'], ['rust', 'Rust'], ['php', 'PHP'], ['ruby', 'Ruby'],
  ['html', 'HTML Preview'], ['css', 'CSS Preview'], ['webjs', 'Browser JavaScript']
];

const EXTENSIONS = {
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', py: 'python',
  java: 'java', js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript',
  go: 'go', rs: 'rust', php: 'php', rb: 'ruby', html: 'html', htm: 'html', css: 'css'
};

const MONACO_LANGUAGES = {
  c: 'c', cpp: 'cpp', python: 'python', java: 'java', javascript: 'javascript',
  typescript: 'typescript', go: 'go', rust: 'rust', php: 'php', ruby: 'ruby',
  html: 'html', css: 'css', webjs: 'javascript'
};

const DEFAULT_FILES = [
  {
    path: 'main.py',
    content: 'name = input("Enter your name: ")\nprint(f"Hello, {name}! Welcome to Codie.")\n'
  }
];

const MAX_FILES = 20;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;

function safePath(path) {
  if (typeof path !== 'string' || !path || path.length > 240 || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false;
  return path.split('/').every(part => part && part !== '.' && part !== '..' && /^[\p{L}\p{N}._ -]+$/u.test(part));
}

function extensionOf(path) {
  return path.split('.').pop()?.toLowerCase() || '';
}

function hasHtmlProject(files) {
  return files.some(file => ['html', 'htm'].includes(extensionOf(file.path)));
}

function detectLanguage(path, files) {
  const ext = extensionOf(path);
  if (ext === 'js' && hasHtmlProject(files)) return 'webjs';
  return EXTENSIONS[ext] || 'python';
}

function parseArgs(input) {
  const args = [];
  let current = '';
  let quote = null;
  let escaping = false;
  for (const char of input) {
    if (escaping) {
      current += char;
      escaping = false;
    } else if (char === '\\') {
      escaping = true;
    } else if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (/\s/.test(char)) {
      if (current.length) {
        args.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }
  if (escaping) current += '\\';
  if (quote) throw new Error('Unclosed quote in command-line arguments.');
  if (current.length) args.push(current);
  return args;
}

function makeTree(files, directories) {
  const root = { name: '', path: '', type: 'folder', children: new Map() };
  const ensureFolder = (folderPath) => {
    if (!folderPath) return root;
    let current = root;
    let prefix = '';
    for (const part of folderPath.split('/')) {
      prefix = prefix ? `${prefix}/${part}` : part;
      if (!current.children.has(part)) {
        current.children.set(part, { name: part, path: prefix, type: 'folder', children: new Map() });
      }
      current = current.children.get(part);
    }
    return current;
  };
  for (const folder of directories) ensureFolder(folder);
  for (const file of files) {
    const pieces = file.path.split('/');
    const name = pieces.pop();
    const parent = ensureFolder(pieces.join('/'));
    parent.children.set(name, { name, path: file.path, type: 'file' });
  }
  const sort = node => {
    node.children = [...node.children.values()].sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const child of node.children) if (child.type === 'folder') sort(child);
  };
  sort(root);
  return root.children;
}

function resolveRelative(basePath, target) {
  if (!target || target.startsWith('http:') || target.startsWith('https:') || target.startsWith('data:') || target.startsWith('#')) return null;
  const stack = basePath.split('/').slice(0, -1);
  for (const part of target.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  const result = stack.join('/');
  return safePath(result) ? result : null;
}

function buildPreview(files, selectedPath) {
  const lookup = new Map(files.map(file => [file.path, file.content]));
  const htmlFiles = files.filter(file => ['html', 'htm'].includes(extensionOf(file.path)));
  const htmlFile = htmlFiles.find(file => file.path === selectedPath)
    || htmlFiles.find(file => file.path === 'index.html')
    || htmlFiles[0];
  if (!htmlFile) return '<!doctype html><html><body><h2>No HTML file found</h2></body></html>';

  let html = htmlFile.content;
  const usedCss = new Set();
  const usedJs = new Set();
  html = html.replace(/<link\b([^>]*?)href=["']([^"']+\.css(?:\?[^"']*)?)["']([^>]*)>/gi, (tag, before, href, after) => {
    const target = resolveRelative(htmlFile.path, href.split('?')[0]);
    if (!target || !lookup.has(target)) return '';
    usedCss.add(target);
    const css = lookup.get(target).replace(/<\/style/gi, '<\\/style');
    return `<style>\n/* ${target} */\n${css}\n</style>`;
  });
  html = html.replace(/<script\b([^>]*?)src=["']([^"']+\.js(?:\?[^"']*)?)["']([^>]*)>\s*<\/script>/gi, (tag, before, src, after) => {
    const target = resolveRelative(htmlFile.path, src.split('?')[0]);
    if (!target || !lookup.has(target)) return '';
    usedJs.add(target);
    const js = lookup.get(target).replace(/<\/script/gi, '<\\/script');
    return `<script>\n/* ${target} */\n${js}\n<\/script>`;
  });

  const extraCss = files.filter(file => extensionOf(file.path) === 'css' && !usedCss.has(file.path))
    .map(file => `<style>/* ${file.path} */\n${file.content.replace(/<\/style/gi, '<\\/style')}\n</style>`).join('\n');
  const hasScriptTag = /<script\b/i.test(html);
  const extraJs = !hasScriptTag
    ? files.filter(file => extensionOf(file.path) === 'js' && !usedJs.has(file.path))
      .map(file => `<script>/* ${file.path} */\n${file.content.replace(/<\/script/gi, '<\\/script')}\n<\/script>`).join('\n')
    : '';
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; media-src data: blob:;">`;
  if (/<head\b[^>]*>/i.test(html)) html = html.replace(/<head\b[^>]*>/i, match => `${match}${policy}${extraCss}`);
  else html = `${policy}${extraCss}${html}`;
  if (extraJs) {
    if (/<\/body>/i.test(html)) html = html.replace(/<\/body>/i, `${extraJs}</body>`);
    else html += extraJs;
  }
  return html;
}

function readSavedFiles() {
  try {
    const value = JSON.parse(localStorage.getItem('codedock-files') || 'null');
    if (Array.isArray(value) && value.length && value.every(file => safePath(file.path) && typeof file.content === 'string')) return value;
  } catch { /* use defaults */ }
  return DEFAULT_FILES;
}

function TreeRows({ nodes, depth = 0, expanded, selectedNode, activePath, onFolder, onFile, onSelect }) {
  return nodes.map(node => {
    const selected = selectedNode?.path === node.path && selectedNode?.type === node.type;
    if (node.type === 'folder') {
      const open = expanded.has(node.path);
      return (
        <div key={`folder:${node.path}`}>
          <button className={`tree-row ${selected ? 'selected' : ''}`} style={{ paddingLeft: 10 + depth * 14 }} onClick={() => { onSelect({ path: node.path, type: 'folder' }); onFolder(node.path); }}>
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <Folder size={15} className="folder-icon" />
            <span>{node.name}</span>
          </button>
          {open && node.children.length > 0 && <TreeRows nodes={node.children} depth={depth + 1} expanded={expanded} selectedNode={selectedNode} activePath={activePath} onFolder={onFolder} onFile={onFile} onSelect={onSelect} />}
        </div>
      );
    }
    return (
      <button key={`file:${node.path}`} className={`tree-row file-row ${activePath === node.path ? 'active' : ''} ${selected ? 'selected' : ''}`} style={{ paddingLeft: 32 + depth * 14 }} onClick={() => { onSelect({ path: node.path, type: 'file' }); onFile(node.path); }}>
        <FileCode2 size={14} className="file-icon" />
        <span>{node.name}</span>
      </button>
    );
  });
}


const THEME_OPTIONS = [
  ['clean-light', 'Clean Light'],
  ['dark', 'Dark'],
  ['neon-noir', 'Neon Noir'],
  ['alien-green', 'Alien Green']
];

const MONACO_THEME_NAMES = {
  'clean-light': 'codedock-clean-light',
  dark: 'codedock-dark',
  'neon-noir': 'codedock-neon-noir',
  'alien-green': 'codedock-alien-green'
};

const TERMINAL_THEMES = {
  'clean-light': {
    background: '#FFFFFF', foreground: '#1F2933', cursor: '#2563EB', selectionBackground: '#DBEAFE',
    black: '#1F2933', red: '#B91C1C', green: '#15803D', yellow: '#A16207', blue: '#1D4ED8',
    magenta: '#7E22CE', cyan: '#0F766E', white: '#F4F5F7', brightBlack: '#64748B',
    brightRed: '#991B1B', brightGreen: '#166534', brightYellow: '#854D0E', brightBlue: '#1E40AF',
    brightMagenta: '#6B21A8', brightCyan: '#115E59', brightWhite: '#111827'
  },
  dark: {
    background: '#0d1119', foreground: '#d8deea', cursor: '#8ab4ff', selectionBackground: '#33496a',
    black: '#111722', red: '#ff647c', green: '#83d99b', yellow: '#f3ca72', blue: '#83b7ff',
    magenta: '#c5a4ff', cyan: '#7bded7', white: '#d8deea', brightBlack: '#768196', brightRed: '#ff8497',
    brightGreen: '#9ce9ad', brightYellow: '#f8d990', brightBlue: '#a6cbff', brightMagenta: '#d6bcff',
    brightCyan: '#a1ece6', brightWhite: '#ffffff'
  },
  'neon-noir': {
    background: '#000000', foreground: '#F8FAFF', cursor: '#39FF14', selectionBackground: '#173018',
    black: '#000000', red: '#FF1744', green: '#39FF14', yellow: '#F8FAFF', blue: '#F8FAFF',
    magenta: '#F8FAFF', cyan: '#39FF14', white: '#F8FAFF', brightBlack: '#9CA3AF',
    brightRed: '#FF1744', brightGreen: '#39FF14', brightYellow: '#FFFFFF', brightBlue: '#FFFFFF',
    brightMagenta: '#FFFFFF', brightCyan: '#39FF14', brightWhite: '#FFFFFF'
  },
  'alien-green': {
    background: '#000000', foreground: '#00FF41', cursor: '#39FF14', selectionBackground: '#063A14',
    black: '#000000', red: '#00FF41', green: '#00FF41', yellow: '#39FF14', blue: '#00FF41',
    magenta: '#39FF14', cyan: '#00FF41', white: '#00FF41', brightBlack: '#0B8F2A',
    brightRed: '#00FF41', brightGreen: '#39FF14', brightYellow: '#39FF14', brightBlue: '#00FF41',
    brightMagenta: '#39FF14', brightCyan: '#00FF41', brightWhite: '#FFFFFF'
  }
};

function defineCodieMonacoThemes(monaco) {
  monaco.editor.defineTheme('codedock-clean-light', {
    base: 'vs', inherit: false,
    rules: [
      { token: '', foreground: '1F2933' },
      { token: 'comment', foreground: '64748B', fontStyle: 'italic' },
      { token: 'keyword', foreground: '1D4ED8', fontStyle: 'bold' },
      { token: 'string', foreground: '047857' },
      { token: 'number', foreground: 'B45309' },
      { token: 'type', foreground: '6D28D9' },
      { token: 'function', foreground: '1E40AF' },
      { token: 'variable', foreground: '1F2933' }
    ],
    colors: {
      'editor.background': '#FFFFFF', 'editor.foreground': '#1F2933',
      'editorLineNumber.foreground': '#94A3B8', 'editorLineNumber.activeForeground': '#1F2933',
      'editorCursor.foreground': '#2563EB', 'editor.selectionBackground': '#DBEAFE',
      'editor.inactiveSelectionBackground': '#E8EEF8', 'editor.lineHighlightBackground': '#F4F7FB',
      'editorIndentGuide.background1': '#E2E8F0', 'editorIndentGuide.activeBackground1': '#94A3B8',
      'editorBracketHighlight.foreground1': '#2563EB', 'editorBracketHighlight.foreground2': '#7C3AED',
      'editorBracketHighlight.foreground3': '#0F766E', 'editorOverviewRuler.border': '#E5E7EB'
    }
  });

  monaco.editor.defineTheme('codedock-dark', {
    base: 'vs-dark', inherit: true,
    rules: [
      { token: 'comment', foreground: '75829a', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'c792ea' },
      { token: 'string', foreground: 'c3e88d' },
      { token: 'number', foreground: 'f78c6c' }
    ],
    colors: {
      'editor.background': '#0d1119', 'editor.foreground': '#d8deea',
      'editorLineNumber.foreground': '#465166', 'editorLineNumber.activeForeground': '#b7c3d8',
      'editorCursor.foreground': '#8ab4ff', 'editor.selectionBackground': '#28456b',
      'editor.inactiveSelectionBackground': '#1c2d45', 'editorIndentGuide.background1': '#202a3a',
      'editorIndentGuide.activeBackground1': '#3c5274', 'editorOverviewRuler.border': '#273244'
    }
  });

  monaco.editor.defineTheme('codedock-neon-noir', {
    base: 'vs-dark', inherit: false,
    rules: [
      { token: '', foreground: 'F8FAFF' },
      { token: 'comment', foreground: '9CA3AF', fontStyle: 'italic' },
      { token: 'keyword', foreground: '39FF14', fontStyle: 'bold' },
      { token: 'string', foreground: 'F8FAFF' },
      { token: 'number', foreground: '39FF14' },
      { token: 'type', foreground: '39FF14' },
      { token: 'function', foreground: 'F8FAFF' },
      { token: 'variable', foreground: 'F8FAFF' },
      { token: 'operator', foreground: '39FF14' }
    ],
    colors: {
      'editor.background': '#000000', 'editor.foreground': '#F8FAFF',
      'editorLineNumber.foreground': '#9CA3AF', 'editorLineNumber.activeForeground': '#39FF14',
      'editorCursor.foreground': '#39FF14', 'editor.selectionBackground': '#173018',
      'editor.inactiveSelectionBackground': '#101810', 'editor.lineHighlightBackground': '#070A07',
      'editorIndentGuide.background1': '#202820', 'editorIndentGuide.activeBackground1': '#39FF14',
      'editorBracketHighlight.foreground1': '#39FF14', 'editorBracketHighlight.foreground2': '#F8FAFF',
      'editorBracketHighlight.foreground3': '#39FF14', 'editorOverviewRuler.border': '#39FF14'
    }
  });

  monaco.editor.defineTheme('codedock-alien-green', {
    base: 'vs-dark', inherit: false,
    rules: [
      { token: '', foreground: '00FF41' },
      { token: 'comment', foreground: '0B8F2A', fontStyle: 'italic' },
      { token: 'keyword', foreground: '39FF14', fontStyle: 'bold' },
      { token: 'string', foreground: '00FF41' },
      { token: 'number', foreground: '39FF14' },
      { token: 'type', foreground: '00FF41' },
      { token: 'function', foreground: '39FF14' },
      { token: 'variable', foreground: '00FF41' },
      { token: 'operator', foreground: '39FF14' }
    ],
    colors: {
      'editor.background': '#000000', 'editor.foreground': '#00FF41',
      'editorLineNumber.foreground': '#0B8F2A', 'editorLineNumber.activeForeground': '#00FF41',
      'editorCursor.foreground': '#39FF14', 'editor.selectionBackground': '#063A14',
      'editor.inactiveSelectionBackground': '#03220B', 'editor.lineHighlightBackground': '#001407',
      'editorIndentGuide.background1': '#063A14', 'editorIndentGuide.activeBackground1': '#39FF14',
      'editorBracketHighlight.foreground1': '#39FF14', 'editorBracketHighlight.foreground2': '#00FF41',
      'editorBracketHighlight.foreground3': '#39FF14', 'editorOverviewRuler.border': '#0B8F2A'
    }
  });
}

export default function App() {
  const [files, setFiles] = useState(readSavedFiles);
  const [directories, setDirectories] = useState([]);
  const [activePath, setActivePath] = useState(() => readSavedFiles()[0]?.path || 'main.py');
  const [tabs, setTabs] = useState(() => [readSavedFiles()[0]?.path || 'main.py']);
  const [expanded, setExpanded] = useState(new Set(['src', 'samples']));
  const [selectedNode, setSelectedNode] = useState({ path: '', type: 'folder' });
  const [languageOverride, setLanguageOverride] = useState('auto');
  const [args, setArgs] = useState('');
  const [socketStatus, setSocketStatus] = useState('connecting');
  const [runState, setRunState] = useState('idle');
  const [terminalDock, setTerminalDock] = useState('bottom');
  const [terminalSize, setTerminalSize] = useState(() => Number(localStorage.getItem('codedock-terminal-height')) || 255);
  const [terminalWidth, setTerminalWidth] = useState(() => Number(localStorage.getItem('codedock-terminal-width')) || 430);
  const [outputTab, setOutputTab] = useState('terminal');
  const [packageManager, setPackageManager] = useState('pip');
  const [packages, setPackages] = useState('');
  const [previewTick, setPreviewTick] = useState(0);
  const [toast, setToast] = useState('');
  const [showHelp, setShowHelp] = useState(false);
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem('codedock-theme');
      return THEME_OPTIONS.some(([id]) => id === saved) ? saved : 'dark';
    } catch { return 'dark'; }
  });
  const [scanlinesEnabled, setScanlinesEnabled] = useState(() => {
    try { return localStorage.getItem('codedock-scanlines') === 'true'; }
    catch { return false; }
  });

  const socketRef = useRef(null);
  const pendingMessages = useRef([]);
  const terminalHostRef = useRef(null);
  const terminalInstance = useRef(null);
  const fitAddonRef = useRef(null);
  const fileUploadRef = useRef(null);
  const folderUploadRef = useRef(null);
  const dragRef = useRef(null);
  const downloadActiveFileRef = useRef(null);
  const terminalInputLineRef = useRef('');
  const monacoRef = useRef(null);

  useEffect(() => {
    try { localStorage.setItem('codedock-theme', theme); } catch { /* storage may be unavailable */ }
  }, [theme]);

  useEffect(() => {
    try { localStorage.setItem('codedock-scanlines', String(scanlinesEnabled)); } catch { /* storage may be unavailable */ }
  }, [scanlinesEnabled]);

  useEffect(() => {
    if (terminalInstance.current) {
      terminalInstance.current.options.theme = TERMINAL_THEMES[theme];
    }
    if (monacoRef.current) {
      monacoRef.current.editor.setTheme(MONACO_THEME_NAMES[theme]);
    }
  }, [theme]);

  const activeFile = files.find(file => file.path === activePath) || files[0];
  const detectedLanguage = activeFile ? detectLanguage(activeFile.path, files) : 'python';
  const effectiveLanguage = languageOverride === 'auto' ? detectedLanguage : languageOverride;
  const isPreviewMode = ['html', 'css', 'webjs'].includes(effectiveLanguage);
  const tree = useMemo(() => makeTree(files, directories), [files, directories]);
  const previewHtml = useMemo(() => buildPreview(files, activePath), [files, activePath, previewTick]);

  const notify = useCallback((message) => {
    setToast(message);
    window.clearTimeout(notify.timer);
    notify.timer = window.setTimeout(() => setToast(''), 3000);
  }, []);

  const writeTerminal = useCallback((text) => {
    terminalInstance.current?.write(text);
  }, []);

  const sendMessage = useCallback((message) => {
    const socket = socketRef.current;
    const serialized = JSON.stringify(message);
    if (socket?.readyState === WebSocket.OPEN) socket.send(serialized);
    else if (!socket || socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
      pendingMessages.current.push(serialized);
      if (pendingMessages.current.length > 100) pendingMessages.current.shift();
      notify('Connection is reconnecting; your action has been queued.');
    }
  }, [notify]);

  useEffect(() => {
    let stopped = false;
    let retryTimer;
    const connect = () => {
      if (stopped) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
      socketRef.current = socket;
      setSocketStatus('connecting');
      socket.onopen = () => {
        setSocketStatus('connected');
        const queued = pendingMessages.current.splice(0);
        queued.forEach(message => socket.send(message));
      };
      socket.onmessage = event => {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.type === 'out') {
          const data = String(message.data ?? '');
          if (message.stream === 'err') writeTerminal(`\x1b[31m${data}\x1b[0m`);
          else writeTerminal(data);
        } else if (message.type === 'exit') {
          setRunState('idle');
          writeTerminal(`\r\n\x1b[90mProcess exited with code ${message.exitCode} · ${message.timeMs ?? 0} ms\x1b[0m\r\n`);
        } else if (message.type === 'error') {
          setRunState('idle');
          writeTerminal(`\r\n\x1b[31m${message.message || 'Execution error'}\x1b[0m\r\n`);
        }
      };
      socket.onclose = () => {
        setSocketStatus('offline');
        if (!stopped) retryTimer = window.setTimeout(connect, 1800);
      };
      socket.onerror = () => setSocketStatus('offline');
    };
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(retryTimer);
      if (socketRef.current) socketRef.current.close();
    };
  }, [writeTerminal]);

  useEffect(() => {
    if (!terminalHostRef.current || terminalInstance.current) return;
    const terminal = new Terminal({
      cursorBlink: true,
      convertEol: true,
      scrollback: 5000,
      fontFamily: '"Cascadia Code", "Fira Code", Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.35,
      theme: TERMINAL_THEMES[theme]
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(terminalHostRef.current);
    terminalInstance.current = terminal;
    fitAddonRef.current = fit;
    terminal.writeln('\x1b[1;34mCodie terminal\x1b[0m');
    terminal.writeln('\x1b[90mRun a program to see its output. Input is sent to the running process.\x1b[0m\r\n');
    // Use a small line discipline because the Docker exec stream is non-TTY.
    // xterm's Enter key is CR; normalize it to LF for Python input(), scanf(), etc.
    // Echo locally and buffer the line so Backspace works despite TTY being disabled.
    terminal.onData(data => {
      const normalized = data.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      for (const character of normalized) {
        if (character === '\n') {
          terminal.write('\r\n');
          sendMessage({ type: 'stdin', data: `${terminalInputLineRef.current}\n` });
          terminalInputLineRef.current = '';
        } else if (character === '\x7f' || character === '\b') {
          const current = [...terminalInputLineRef.current];
          if (current.length) {
            current.pop();
            terminalInputLineRef.current = current.join('');
            terminal.write('\b \b');
          }
        } else if (character === '\x03') {
          terminalInputLineRef.current = '';
          terminal.write('^C\r\n');
          sendMessage({ type: 'kill' });
        } else if (character >= ' ') {
          terminalInputLineRef.current += character;
          terminal.write(character);
        }
      }
    });
    const observer = new ResizeObserver(() => {
      try { fit.fit(); } catch { /* terminal may be temporarily hidden */ }
    });
    observer.observe(terminalHostRef.current);
    requestAnimationFrame(() => { try { fit.fit(); } catch {} });
    return () => {
      observer.disconnect();
      terminal.dispose();
      terminalInstance.current = null;
      fitAddonRef.current = null;
    };
  }, [sendMessage]);

  useEffect(() => {
    try { localStorage.setItem('codedock-files', JSON.stringify(files)); }
    catch { notify('Browser storage is full; export your project to keep a backup.'); }
  }, [files, notify]);

  useEffect(() => {
    requestAnimationFrame(() => {
      try { fitAddonRef.current?.fit(); } catch { /* no-op */ }
    });
  }, [terminalDock, terminalSize, terminalWidth, outputTab]);

  useEffect(() => {
    const onKeyDown = event => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        document.getElementById('run-button')?.click();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        downloadActiveFileRef.current?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // The shortcut intentionally uses current state through the button click.
  }, []);

  const updateActiveContent = value => {
    const targetPath = activeFile?.path || activePath;
    setFiles(previous => previous.map(file => file.path === targetPath ? { ...file, content: value ?? '' } : file));
    setPreviewTick(value => value + 1);
  };

  const openFile = path => {
    setActivePath(path);
    setTabs(previous => previous.includes(path) ? previous : [...previous, path]);
  };

  const closeTab = (path, event) => {
    event?.stopPropagation();
    const next = tabs.filter(tab => tab !== path);
    setTabs(next);
    if (activePath === path) {
      const candidate = next[next.length - 1] || files.find(file => file.path !== path)?.path || '';
      setActivePath(candidate);
    }
  };

  const createFile = () => {
    const name = window.prompt('New file name (example: src/main.py)');
    if (!name) return;
    const parent = selectedNode?.type === 'folder' ? selectedNode.path : selectedNode?.path.split('/').slice(0, -1).join('/');
    const path = name.includes('/') || !parent ? name : `${parent}/${name}`;
    if (!safePath(path)) return notify('That file path is not allowed.');
    if (files.some(file => file.path === path)) return notify('A file with that name already exists.');
    setFiles(previous => [...previous, { path, content: '' }]);
    setSelectedNode({ path, type: 'file' });
    openFile(path);
  };

  const createFolder = () => {
    const name = window.prompt('New folder name');
    if (!name) return;
    const parent = selectedNode?.type === 'folder' ? selectedNode.path : selectedNode?.path.split('/').slice(0, -1).join('/');
    const path = name.includes('/') || !parent ? name : `${parent}/${name}`;
    if (!safePath(path)) return notify('That folder path is not allowed.');
    if (directories.includes(path) || files.some(file => file.path.startsWith(`${path}/`))) return notify('That folder already exists.');
    setDirectories(previous => [...previous, path]);
    setExpanded(previous => new Set([...previous, path]));
    setSelectedNode({ path, type: 'folder' });
  };

  const renameSelected = () => {
    if (!selectedNode) return notify('Select a file or folder first.');
    const newName = window.prompt('Enter the new name', selectedNode.path.split('/').pop());
    if (!newName || newName.includes('/') || newName.includes('\\')) return;
    const parent = selectedNode.path.split('/').slice(0, -1).join('/');
    const nextPath = parent ? `${parent}/${newName}` : newName;
    if (!safePath(nextPath)) return notify('That name is not allowed.');
    if (selectedNode.type === 'file') {
      if (files.some(file => file.path === nextPath)) return notify('That file already exists.');
      setFiles(previous => previous.map(file => file.path === selectedNode.path ? { ...file, path: nextPath } : file));
      setTabs(previous => previous.map(tab => tab === selectedNode.path ? nextPath : tab));
      if (activePath === selectedNode.path) setActivePath(nextPath);
    } else {
      const oldPrefix = `${selectedNode.path}/`;
      if (files.some(file => file.path === nextPath || file.path.startsWith(`${nextPath}/`))) return notify('That folder already exists.');
      setFiles(previous => previous.map(file => file.path.startsWith(oldPrefix) ? { ...file, path: `${nextPath}/${file.path.slice(oldPrefix.length)}` } : file));
      setDirectories(previous => previous.map(folder => folder === selectedNode.path || folder.startsWith(oldPrefix) ? `${nextPath}${folder.slice(selectedNode.path.length)}` : folder));
      setTabs(previous => previous.map(tab => tab.startsWith(oldPrefix) ? `${nextPath}/${tab.slice(oldPrefix.length)}` : tab));
      if (activePath.startsWith(oldPrefix)) setActivePath(`${nextPath}/${activePath.slice(oldPrefix.length)}`);
    }
    setSelectedNode({ path: nextPath, type: selectedNode.type });
  };

  const deleteSelected = () => {
    if (!selectedNode) return notify('Select a file or folder first.');
    const target = selectedNode.path;
    const isFolder = selectedNode.type === 'folder';
    if (!window.confirm(`Delete ${isFolder ? 'folder' : 'file'} "${target || 'project root'}"?`)) return;
    const matches = path => isFolder ? path === target || path.startsWith(`${target}/`) : path === target;
    setFiles(previous => previous.filter(file => !matches(file.path)));
    setDirectories(previous => previous.filter(folder => !matches(folder)));
    const deletedTabs = tabs.filter(tab => !matches(tab));
    setTabs(deletedTabs);
    if (matches(activePath)) setActivePath(deletedTabs[deletedTabs.length - 1] || '');
    setSelectedNode({ path: '', type: 'folder' });
  };

  const importFiles = async fileList => {
    const incoming = [];
    for (const file of [...fileList]) {
      if (file.name.toLowerCase().endsWith('.zip')) {
        if (file.size > MAX_TOTAL_BYTES) throw new Error('ZIP upload exceeds the 10 MB compressed upload limit.');
        const zip = await JSZip.loadAsync(file, { checkCRC32: true });
        const entries = Object.values(zip.files).filter(entry => !entry.dir);
        if (entries.length > MAX_FILES) throw new Error(`ZIP projects are limited to ${MAX_FILES} files.`);
        let declaredTotal = 0;
        for (const entry of entries) {
          if (!safePath(entry.name)) throw new Error(`Unsafe ZIP entry: ${entry.name}`);
          const declaredSize = Number(entry._data?.uncompressedSize || 0);
          if (declaredSize > MAX_FILE_BYTES) throw new Error(`${entry.name} exceeds the per-file size limit.`);
          declaredTotal += declaredSize;
          if (declaredTotal > MAX_TOTAL_BYTES) throw new Error('ZIP project exceeds the 10 MB uncompressed size limit.');
        }
        for (const entry of entries) {
          const blob = await entry.async('uint8array');
          if (blob.byteLength > MAX_FILE_BYTES) throw new Error(`${entry.name} exceeds the per-file size limit.`);
          incoming.push({ path: entry.name, content: new TextDecoder().decode(blob) });
        }
      } else {
        const path = file.webkitRelativePath || file.name;
        if (!safePath(path)) throw new Error(`Unsafe file path: ${path}`);
        if (file.size > MAX_FILE_BYTES) throw new Error(`${path} exceeds the per-file size limit.`);
        incoming.push({ path, content: await file.text() });
      }
    }
    if (!incoming.length) return;
    const combined = new Map(files.map(file => [file.path, file.content]));
    incoming.forEach(file => combined.set(file.path, file.content));
    const next = [...combined].map(([path, content]) => ({ path, content }));
    const total = next.reduce((sum, file) => sum + new Blob([file.content]).size, 0);
    if (next.length > MAX_FILES) throw new Error(`Projects are limited to ${MAX_FILES} files.`);
    if (total > MAX_TOTAL_BYTES) throw new Error('Project exceeds the 10 MB total size limit.');
    setFiles(next);
    const first = incoming[0].path;
    openFile(first);
    const folders = incoming.flatMap(file => {
      const parts = file.path.split('/');
      return parts.slice(0, -1).map((_part, index) => parts.slice(0, index + 1).join('/'));
    });
    setDirectories(previous => [...new Set([...previous, ...folders])]);
    setExpanded(previous => new Set([...previous, ...folders]));
    notify(`Imported ${incoming.length} file(s).`);
  };

  const downloadBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const downloadActiveFile = () => {
    if (!activeFile) return notify('There is no active file to download.');
    downloadBlob(new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' }), activeFile.path.split('/').pop());
  };
  downloadActiveFileRef.current = downloadActiveFile;

  const exportProject = async () => {
    const zip = new JSZip();
    files.forEach(file => zip.file(file.path, file.content));
    directories.forEach(folder => zip.folder(folder));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    downloadBlob(blob, 'codie-project.zip');
  };

  const handleRun = () => {
    if (isPreviewMode) {
      setOutputTab('preview');
      setPreviewTick(value => value + 1);
      notify('Preview refreshed in the sandboxed frame.');
      return;
    }
    if (!files.length) return notify('Create or import a source file first.');
    let parsedArgs;
    try { parsedArgs = parseArgs(args); }
    catch (error) { return notify(error.message); }
    const entryFile = files.some(file => file.path === activePath) ? activePath : files[0].path;
    setOutputTab('terminal');
    setRunState('running');
    terminalInputLineRef.current = '';
    terminalInstance.current?.clear();
    writeTerminal(`\x1b[1;36m$ Running ${LANGUAGES.find(item => item[0] === effectiveLanguage)?.[1] || effectiveLanguage} · ${entryFile}\x1b[0m\r\n`);
    sendMessage({
      type: 'run', language: effectiveLanguage, files,
      entryFile, args: parsedArgs
    });
  };

  const handleStop = () => {
    if (runState !== 'running') return;
    terminalInputLineRef.current = '';
    sendMessage({ type: 'kill' });
    setRunState('stopping');
    writeTerminal('\r\n\x1b[33mStopping process…\x1b[0m\r\n');
  };

  const installPackages = () => {
    const list = packages.split(/[\s,]+/).map(item => item.trim()).filter(Boolean);
    if (!list.length) return notify('Enter one or more package names.');
    if (list.length > 20) return notify('Install up to 20 packages at a time.');
    setOutputTab('terminal');
    setRunState('installing');
    writeTerminal(`\r\n\x1b[1;36m$ ${packageManager} install ${list.join(' ')}\x1b[0m\r\n`);
    sendMessage({ type: 'install', manager: packageManager, packages: list });
    setPackages('');
  };

  const startResize = event => {
    event.preventDefault();
    dragRef.current = { x: event.clientX, y: event.clientY, size: terminalDock === 'bottom' ? terminalSize : terminalWidth };
    const onMove = moveEvent => {
      if (!dragRef.current) return;
      if (terminalDock === 'bottom') {
        const next = Math.max(150, Math.min(650, dragRef.current.size + dragRef.current.y - moveEvent.clientY));
        setTerminalSize(next);
        localStorage.setItem('codedock-terminal-height', String(next));
      } else {
        const next = Math.max(280, Math.min(760, dragRef.current.size + dragRef.current.x - moveEvent.clientX));
        setTerminalWidth(next);
        localStorage.setItem('codedock-terminal-width', String(next));
      }
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const toggleFolder = path => {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const onEditorMount = (editor, monaco) => {
    monacoRef.current = monaco;
    defineCodieMonacoThemes(monaco);
    monaco.editor.setTheme(MONACO_THEME_NAMES[theme] || MONACO_THEME_NAMES.dark);
    editor.addAction({
      id: 'codie-run', label: 'Run Code', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
      run: () => document.getElementById('run-button')?.click()
    });
  };

  const statusText = socketStatus === 'connected' ? 'Connected' : socketStatus === 'connecting' ? 'Connecting' : 'Reconnecting';

  return (
    <div className="ide-shell" data-theme={theme} data-scanlines={scanlinesEnabled ? 'on' : 'off'}>
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark"><Code2 size={19} /></div>
          <div><div className="brand-name">Codie</div><div className="brand-caption">ONLINE IDE</div></div>
        </div>
        <div className="topbar-center"><span className="workspace-pill"><Activity size={13} /> Untitled workspace</span><span className="autosave"><CheckCircle2 size={13} /> Local autosave</span></div>
        <div className="topbar-actions">
          <label className="theme-picker" title="Choose the Codie appearance">
            <span className="theme-picker-label">Theme</span>
            <select aria-label="IDE theme" value={theme} onChange={event => setTheme(event.target.value)}>
              {THEME_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          {theme === 'alien-green' && <button
            className={`scanline-toggle ${scanlinesEnabled ? 'active' : ''}`}
            title="Toggle optional scanline effect"
            aria-pressed={scanlinesEnabled}
            onClick={() => setScanlinesEnabled(value => !value)}
          >Scanlines</button>}
          <button className="icon-button" title="Help" onClick={() => setShowHelp(true)}><CircleHelp size={17} /></button>
          <button className="icon-button" title="Export project ZIP" onClick={exportProject}><HardDriveDownload size={17} /></button>
          <button className="user-avatar" title="Local workspace">H</button>
        </div>
      </header>

      <div className="commandbar">
        <div className="command-left">
          <label className="language-select-wrap" title="Choose language or use extension detection">
            <Code2 size={15} />
            <select value={languageOverride} onChange={event => setLanguageOverride(event.target.value)}>
              {LANGUAGES.map(([value, label]) => <option key={value} value={value}>{value === 'auto' ? `${label} (${LANGUAGES.find(item => item[0] === detectedLanguage)?.[1] || detectedLanguage})` : label}</option>)}
            </select>
            <ChevronDown size={13} />
          </label>
          <span className="command-divider" />
          <input className="args-input" value={args} onChange={event => setArgs(event.target.value)} placeholder="Program arguments…" aria-label="Command-line arguments" />
        </div>
        <div className="command-right">
          <button id="run-button" className={`run-button ${isPreviewMode ? 'preview-run' : ''}`} onClick={handleRun} disabled={runState === 'running' || runState === 'installing'}>
            {runState === 'running' || runState === 'installing' ? <LoaderCircle size={15} className="spin" /> : isPreviewMode ? <Globe2 size={15} /> : <Play size={15} fill="currentColor" />}
            {isPreviewMode ? 'Preview' : 'Run'} <span className="shortcut">Ctrl ↵</span>
          </button>
          <button className="stop-button" onClick={handleStop} disabled={runState !== 'running'}><CircleStop size={15} /> Stop</button>
          <span className={`connection-indicator ${socketStatus}`} title={statusText}>{socketStatus === 'connected' ? <Wifi size={15} /> : <WifiOff size={15} />}</span>
        </div>
      </div>

      <div className="app-body">
        <aside className="explorer-sidebar">
          <div className="sidebar-title"><span>EXPLORER</span><div className="sidebar-tools">
            <button title="New file" onClick={createFile}><FilePlus2 size={16} /></button>
            <button title="New folder" onClick={createFolder}><FolderPlus size={16} /></button>
            <button title="Upload files or ZIP" onClick={() => fileUploadRef.current?.click()}><Upload size={16} /></button>
            <button title="Upload folder" onClick={() => folderUploadRef.current?.click()}><FolderUp size={16} /></button>
          </div></div>
          <div className="project-name-row"><ChevronDown size={14} /><span>PROJECT FILES</span><span className="file-count">{files.length}</span></div>
          <div className="tree-container">
            {tree.length ? <TreeRows nodes={tree} expanded={expanded} selectedNode={selectedNode} activePath={activePath} onFolder={toggleFolder} onFile={openFile} onSelect={setSelectedNode} /> : <div className="empty-tree">No files yet. Create or upload a file.</div>}
          </div>
          <div className="explorer-bottom-tools">
            <button onClick={renameSelected} disabled={!selectedNode?.path}><Pencil size={14} /> Rename</button>
            <button onClick={deleteSelected} disabled={!selectedNode?.path}><Trash2 size={14} /> Delete</button>
          </div>
          <div className="sidebar-footer"><span className="green-dot" /> Local project <span>·</span> {files.length} files</div>
        </aside>

        <main className={`work-area ${terminalDock === 'right' ? 'dock-right' : 'dock-bottom'}`}>
          <section className="editor-section">
            <div className="tabbar">
              <div className="file-tabs">
                {tabs.map(path => {
                  const file = files.find(item => item.path === path);
                  if (!file) return null;
                  return <button key={path} className={`file-tab ${path === activePath ? 'active' : ''}`} onClick={() => setActivePath(path)}>
                    <FileCode2 size={14} /><span>{path.split('/').pop()}</span><small>{path.includes('/') ? path.split('/').slice(0, -1).join('/') : ''}</small>
                    <span className="tab-close" onClick={event => closeTab(path, event)}><X size={12} /></span>
                  </button>;
                })}
              </div>
              <div className="editor-tools">
                <button title="Download active file" onClick={downloadActiveFile}><Download size={15} /></button>
                <button title="Export entire project" onClick={exportProject}><Save size={15} /></button>
              </div>
            </div>
            {activeFile ? <div className="editor-frame">
              <div className="breadcrumb"><span>workspace</span><ChevronRight size={12} /><span>{activeFile.path.split('/').slice(0, -1).join('/') || 'root'}</span><ChevronRight size={12} /><strong>{activeFile.path.split('/').pop()}</strong></div>
              <Editor
                height="100%"
                path={activeFile.path}
                language={MONACO_LANGUAGES[effectiveLanguage] || 'plaintext'}
                theme={MONACO_THEME_NAMES[theme]}
                value={activeFile.content}
                onChange={updateActiveContent}
                onMount={onEditorMount}
                options={{
                  automaticLayout: true, fontSize: 14, fontFamily: '"Fira Code", "Cascadia Code", Consolas, monospace',
                  fontLigatures: true, minimap: { enabled: false }, scrollBeyondLastLine: false,
                  smoothScrolling: true, cursorBlinking: 'smooth', bracketPairColorization: { enabled: true },
                  autoClosingBrackets: 'always', autoClosingQuotes: 'always', matchBrackets: 'always',
                  tabSize: 4, wordWrap: 'off', padding: { top: 14, bottom: 16 },
                  suggestOnTriggerCharacters: true, quickSuggestions: true, glyphMargin: false,
                  lineNumbersMinChars: 3, renderLineHighlight: 'all', stickyScroll: { enabled: true }
                }}
              />
            </div> : <div className="no-file"><FileText size={30} /><h3>No file open</h3><p>Create a file or import an existing project to start coding.</p><button className="secondary-button" onClick={createFile}><Plus size={15} /> Create file</button></div>}
            <div className="editor-status"><span>{activeFile?.path || 'No file'}</span><span>{MONACO_LANGUAGES[effectiveLanguage] || 'text'}</span><span>UTF-8</span><span>Spaces: 4</span><span className="status-spacer" /><span>Ln 1, Col 1</span></div>
          </section>

          <div className={`resize-handle ${terminalDock}`} onPointerDown={startResize} title="Drag to resize terminal"><span /></div>

          <section className="output-section" style={terminalDock === 'bottom' ? { height: terminalSize } : { width: terminalWidth }}>
            <div className="output-header">
              <div className="output-tabs">
                <button className={outputTab === 'terminal' ? 'active' : ''} onClick={() => setOutputTab('terminal')}><SquareTerminal size={15} /> Terminal</button>
                <button className={outputTab === 'preview' ? 'active' : ''} onClick={() => setOutputTab('preview')}><Globe2 size={15} /> Preview</button>
              </div>
              <div className="output-actions">
                <label className="install-manager"><Package size={14} /><select value={packageManager} onChange={event => setPackageManager(event.target.value)}><option value="pip">pip</option><option value="npm">npm</option></select></label>
                <input className="package-input" value={packages} onChange={event => setPackages(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') installPackages(); }} placeholder="Install package(s)…" aria-label="Package names" />
                <button className="install-button" onClick={installPackages} disabled={runState === 'running' || runState === 'installing'}>Install</button>
                <span className="output-separator" />
                <button title="Dock terminal at bottom" className={terminalDock === 'bottom' ? 'dock-active' : ''} onClick={() => setTerminalDock('bottom')}><PanelBottom size={15} /></button>
                <button title="Dock terminal at right" className={terminalDock === 'right' ? 'dock-active' : ''} onClick={() => setTerminalDock('right')}><PanelRight size={15} /></button>
                <button title="Clear terminal" onClick={() => terminalInstance.current?.clear()}><RotateCcw size={14} /></button>
              </div>
            </div>
            <div className={`output-content ${outputTab === 'preview' ? 'show-preview' : ''}`}>
              <div className="terminal-host" ref={terminalHostRef} style={{ display: outputTab === 'terminal' ? 'block' : 'none' }} />
              {outputTab === 'preview' && <div className="preview-container"><div className="preview-toolbar"><span><span className="preview-dot" /> Sandboxed browser preview</span><button onClick={() => setPreviewTick(value => value + 1)}><RefreshCw size={13} /> Refresh</button></div><iframe title="HTML preview" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={previewHtml} /></div>}
            </div>
          </section>
        </main>
      </div>

      <footer className="statusbar">
        <div className="status-left"><span className="status-branch"><Activity size={12} /> main</span><span>{socketStatus === 'connected' ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}{statusText}</span></div>
        <div className="status-right"><span>{effectiveLanguage.toUpperCase()}</span><span>UTF-8</span><span>LF</span><span>{files.length} files</span></div>
      </footer>

      <input ref={fileUploadRef} type="file" multiple accept=".zip,.c,.h,.cpp,.cc,.cxx,.hpp,.py,.java,.js,.mjs,.ts,.go,.rs,.php,.rb,.html,.htm,.css,.json,.txt,.md,.yaml,.yml,.toml,.xml" hidden onChange={async event => { try { await importFiles(event.target.files); } catch (error) { notify(error.message); } finally { event.target.value = ''; } }} />
      <input ref={folderUploadRef} type="file" multiple webkitdirectory="" directory="" hidden onChange={async event => { try { await importFiles(event.target.files); } catch (error) { notify(error.message); } finally { event.target.value = ''; } }} />

      {toast && <div className="toast-message"><CheckCircle2 size={15} />{toast}</div>}
      {showHelp && <div className="modal-backdrop" onClick={() => setShowHelp(false)}><div className="help-modal" onClick={event => event.stopPropagation()}><div className="modal-heading"><div><h2>Codie quick guide</h2><p>Keyboard shortcuts and workspace basics</p></div><button className="icon-button" onClick={() => setShowHelp(false)}><X size={18} /></button></div><div className="help-row"><span>Run / Preview</span><kbd>Ctrl</kbd> + <kbd>Enter</kbd></div><div className="help-row"><span>Download current file</span><kbd>Ctrl</kbd> + <kbd>S</kbd></div><div className="help-row"><span>Terminal input</span><span>Type directly in the terminal while a process is running.</span></div><div className="help-note">Files are autosaved in this browser. Use Export ZIP to keep a portable project backup. Execution runs in isolated Docker containers.</div><button className="primary-wide" onClick={() => setShowHelp(false)}>Got it</button></div></div>}
    </div>
  );
}
