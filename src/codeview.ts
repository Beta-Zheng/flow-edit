import type * as O from 'obsidian';
import * as ui from './ui';
import { errorMessage, windowFor } from './dom';

export type ObsidianApi = typeof O;

export type CodePreviewMode = 'modal' | 'sidebar' | 'off';

export const CODE_VIEW_TYPE = 'flow-edit-code-preview';

export interface LocalCodeTarget {
  filePath: string;
  fileName: string;
  startLine: number | null;
  endLine: number | null;
  rawHref: string;
}

const CODE_EXTENSIONS = new Set([
  '.go',
  '.py',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.sh',
  '.bash',
  '.ps1',
  '.yaml',
  '.yml',
  '.json',
  '.toml',
  '.sql',
  '.css',
  '.scss',
  '.html',
  '.md',
  '.txt',
  '.conf',
  '.ini',
  '.example',
  '.env',
]);

const CODE_BASENAMES = new Set(['makefile', 'dockerfile', 'go.mod', 'go.sum']);

function isCodeFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  const base = (normalized.split('/').pop() || '').toLowerCase();
  if (CODE_BASENAMES.has(base)) return true;
  const dot = base.lastIndexOf('.');
  if (dot < 0) return false;
  return CODE_EXTENSIONS.has(base.slice(dot));
}

function parseLineSpec(spec: string): { startLine: number | null; endLine: number | null } {
  const m = /^L?(\d+)(?:-L?(\d+))?$/i.exec(spec.trim());
  if (!m) return { startLine: null, endLine: null };
  const startLine = Number.parseInt(m[1], 10);
  const endLine = m[2] ? Number.parseInt(m[2], 10) : startLine;
  if (!Number.isFinite(startLine) || startLine < 1) return { startLine: null, endLine: null };
  return {
    startLine,
    endLine: Number.isFinite(endLine) && endLine >= startLine ? endLine : startLine,
  };
}

export function parseLocalCodeLink(rawHref: string, linkText = ''): LocalCodeTarget | null {
  const href = rawHref.trim();
  let pathPart = '';
  let lineSpec = '';

  if (/^file:\/\/\//i.test(href)) {
    const body = href.slice('file:///'.length);
    const hashIdx = body.indexOf('#');
    if (hashIdx >= 0) {
      pathPart = body.slice(0, hashIdx);
      lineSpec = body.slice(hashIdx + 1);
    } else {
      pathPart = body;
    }
  } else if (/^vscode:\/\/file\//i.test(href)) {
    const body = href.slice('vscode://file/'.length);
    const lineMatch = /^(.*):(\d+(?:-\d+)?)$/.exec(body);
    if (lineMatch) {
      pathPart = lineMatch[1];
      lineSpec = lineMatch[2];
    } else {
      pathPart = body;
    }
  } else {
    return null;
  }

  let decodedPath = pathPart;
  try {
    decodedPath = decodeURIComponent(pathPart);
  } catch {
    decodedPath = pathPart;
  }
  decodedPath = decodedPath.replace(/^\/([A-Za-z]:)/, '$1');
  if (!decodedPath || !isCodeFile(decodedPath)) return null;

  let { startLine, endLine } = lineSpec
    ? parseLineSpec(lineSpec)
    : { startLine: null, endLine: null };
  if (startLine === null && linkText) {
    const textMatch = /\((L\d+(?:-L?\d+)?)\)\s*$/.exec(linkText.trim());
    if (textMatch) {
      ({ startLine, endLine } = parseLineSpec(textMatch[1]));
    }
  }

  const normalized = decodedPath.replace(/\\/g, '/');
  const fileName = normalized.split('/').pop() || normalized;
  return {
    filePath: decodedPath,
    fileName,
    startLine,
    endLine,
    rawHref: href,
  };
}

export function extractMarkdownLinkAt(
  text: string,
  offset: number,
): { label: string; href: string } | null {
  if (offset < 0 || offset > text.length) return null;
  const lineStart = text.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  const nextNl = text.indexOf('\n', offset);
  const lineEnd = nextNl < 0 ? text.length : nextNl;
  const line = text.slice(lineStart, lineEnd);
  const rel = offset - lineStart;
  const re = /\[([^\]]+)\]\(([^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    if (rel >= m.index && rel <= m.index + m[0].length) {
      return { label: m[1], href: m[2] };
    }
  }
  return null;
}

interface NodeFsLike {
  readFileSync(path: string, encoding: string): string;
}

interface GlobalProcessLike {
  mainModule?: { require?: (id: string) => unknown };
}

function getDesktopFs(): NodeFsLike | null {
  const win = activeWindow as unknown as {
    require?: (id: string) => unknown;
    process?: GlobalProcessLike;
  };
  const loader = typeof win.require === 'function' ? win.require : win.process?.mainModule?.require;
  if (typeof loader !== 'function') return null;
  const mod = loader('f' + 's') as Partial<NodeFsLike> | null;
  if (!mod || typeof mod.readFileSync !== 'function') return null;
  return mod as NodeFsLike;
}

export async function readLocalCodeFile(api: ObsidianApi, filePath: string): Promise<string> {
  if (!api.Platform?.isDesktopApp) {
    throw new Error('仅支持在 Obsidian 桌面端预览本机仓库代码');
  }
  const fsMod = getDesktopFs();
  if (fsMod) {
    return fsMod.readFileSync(filePath, 'utf8');
  }
  const url = 'file:///' + filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`读取文件失败 (${resp.status})`);
  return resp.text();
}

function lineRangeLabel(target: LocalCodeTarget): string {
  if (!target.startLine) return '全文';
  if (target.endLine && target.endLine > target.startLine) {
    return `L${target.startLine}-L${target.endLine}`;
  }
  return `L${target.startLine}`;
}

function selectedSnippet(content: string, target: LocalCodeTarget): string {
  if (!target.startLine) return content;
  const lines = content.split(/\r?\n/);
  const from = Math.max(0, target.startLine - 1);
  const to = Math.min(lines.length, target.endLine ?? target.startLine);
  return lines.slice(from, to).join('\n');
}

interface PrismTokenLike {
  type: string;
  content: PrismTokenStream;
  alias?: string | string[];
}

type PrismTokenStream = string | PrismTokenLike | Array<string | PrismTokenLike>;

export interface PrismLike {
  languages: Record<string, Record<string, unknown> | undefined>;
  tokenize(text: string, grammar: Record<string, unknown>): Array<string | PrismTokenLike>;
}

const EXTENSION_LANGUAGES: Record<string, string[]> = {
  '.go': ['go'],
  '.py': ['python'],
  '.ts': ['typescript', 'javascript'],
  '.tsx': ['tsx', 'typescript', 'javascript'],
  '.js': ['javascript'],
  '.jsx': ['jsx', 'javascript'],
  '.mjs': ['javascript'],
  '.cjs': ['javascript'],
  '.sh': ['bash'],
  '.bash': ['bash'],
  '.ps1': ['powershell'],
  '.yaml': ['yaml'],
  '.yml': ['yaml'],
  '.json': ['json', 'javascript'],
  '.toml': ['toml', 'ini'],
  '.sql': ['sql'],
  '.css': ['css'],
  '.scss': ['scss', 'css'],
  '.html': ['markup', 'html'],
  '.md': ['markdown'],
  '.conf': ['ini', 'nginx'],
  '.ini': ['ini'],
  '.env': ['bash', 'ini'],
  '.example': ['bash', 'ini'],
};

const BASENAME_LANGUAGES: Record<string, string[]> = {
  makefile: ['makefile'],
  dockerfile: ['docker', 'dockerfile'],
  'go.mod': ['go'],
  'go.sum': ['go'],
};

function resolvePrismLanguage(
  filePath: string,
  prism: PrismLike | null,
): { lang: string; grammar: Record<string, unknown> } | null {
  if (!prism || !prism.languages) return null;
  const normalized = filePath.replace(/\\/g, '/');
  const base = (normalized.split('/').pop() || '').toLowerCase();
  const dot = base.lastIndexOf('.');
  const candidates =
    BASENAME_LANGUAGES[base] ?? (dot >= 0 ? EXTENSION_LANGUAGES[base.slice(dot)] : undefined);
  if (!candidates) return null;
  for (const lang of candidates) {
    const grammar = prism.languages[lang];
    if (grammar && typeof grammar === 'object') {
      return { lang, grammar };
    }
  }
  return null;
}

function isPrismLike(value: unknown): value is PrismLike {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<PrismLike>;
  return (
    typeof candidate.tokenize === 'function' &&
    typeof candidate.languages === 'object' &&
    candidate.languages !== null
  );
}

async function loadPrismSafe(api: ObsidianApi): Promise<PrismLike | null> {
  const loader = (api as unknown as { loadPrism?: () => Promise<unknown> }).loadPrism;
  if (typeof loader !== 'function') return null;
  try {
    const prism = await loader();
    return isPrismLike(prism) ? prism : null;
  } catch {
    return null;
  }
}

function isPrismToken(node: string | PrismTokenLike): node is PrismTokenLike {
  return typeof node !== 'string' && typeof node === 'object' && node !== null;
}

function tokenClassName(token: PrismTokenLike): string {
  const classes = ['token', token.type];
  if (Array.isArray(token.alias)) {
    for (const alias of token.alias) {
      if (alias) classes.push(alias);
    }
  } else if (token.alias) {
    classes.push(token.alias);
  }
  return classes.join(' ');
}

function populateHighlightedLines(
  doc: Document,
  lineSrcs: HTMLElement[],
  tokens: Array<string | PrismTokenLike>,
): void {
  let lineIdx = 0;
  const activeClasses: string[] = [];
  let chain: HTMLElement[] = lineSrcs.length > 0 ? [lineSrcs[0]] : [];

  const advanceLine = () => {
    lineIdx++;
    if (lineIdx >= lineSrcs.length) return;
    chain = [lineSrcs[lineIdx]];
    for (const cls of activeClasses) {
      const span = ui.el(doc, 'span', cls);
      chain[chain.length - 1].appendChild(span);
      chain.push(span);
    }
  };

  const appendText = (text: string) => {
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) advanceLine();
      if (parts[i] && lineIdx < lineSrcs.length) {
        chain[chain.length - 1].appendChild(doc.createTextNode(parts[i]));
      }
    }
  };

  const walk = (stream: PrismTokenStream) => {
    if (typeof stream === 'string') {
      appendText(stream);
      return;
    }
    if (Array.isArray(stream)) {
      for (const item of stream) {
        walk(item);
      }
      return;
    }
    if (isPrismToken(stream)) {
      const cls = tokenClassName(stream);
      activeClasses.push(cls);
      if (lineIdx < lineSrcs.length) {
        const span = ui.el(doc, 'span', cls);
        chain[chain.length - 1].appendChild(span);
        chain.push(span);
      }
      walk(stream.content);
      activeClasses.pop();
      if (chain.length > 1) chain.pop();
    }
  };

  walk(tokens);
}

export function renderCodeBody(
  doc: Document,
  bodyEl: HTMLElement,
  content: string,
  target: LocalCodeTarget,
  prism: PrismLike | null = null,
): void {
  bodyEl.replaceChildren();
  const normalized = content.replace(/\r\n?/g, '\n');
  const resolved = resolvePrismLanguage(target.filePath, prism);
  const pre = ui.el(
    doc,
    'div',
    resolved ? `flow-codeview-lines language-${resolved.lang}` : 'flow-codeview-lines',
  );
  const lines = normalized.split('\n');
  const lineSrcs: HTMLElement[] = [];
  let firstHighlight: HTMLElement | null = null;
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const highlighted =
      target.startLine !== null &&
      lineNo >= target.startLine &&
      lineNo <= (target.endLine ?? target.startLine);
    const row = ui.el(doc, 'div', 'flow-codeview-line' + (highlighted ? ' is-highlighted' : ''));
    const gutter = ui.el(doc, 'span', 'flow-codeview-ln', String(lineNo));
    const code = ui.el(doc, 'span', 'flow-codeview-src');
    if (!resolved) {
      code.textContent = lines[i] || ' ';
    }
    row.append(gutter, code);
    pre.append(row);
    lineSrcs.push(code);
    if (highlighted && !firstHighlight) firstHighlight = row;
  }
  if (resolved && prism) {
    const tokens = prism.tokenize(normalized, resolved.grammar);
    populateHighlightedLines(doc, lineSrcs, tokens);
    for (const src of lineSrcs) {
      if (!src.hasChildNodes()) {
        src.textContent = ' ';
      }
    }
  }
  bodyEl.append(pre);
  if (firstHighlight) {
    const scrollTarget = firstHighlight;
    windowFor(doc).requestAnimationFrame(() => {
      scrollTarget.scrollIntoView({ block: 'center' });
    });
  }
}

function buildCodeHeader(
  api: ObsidianApi,
  doc: Document,
  target: LocalCodeTarget,
  content: string | null,
  options: {
    showPinSidebar?: boolean;
    onPinSidebar?: () => void;
    onOpenExternal: () => void;
    onClose?: () => void;
  },
): HTMLElement {
  const bar = ui.el(doc, 'div', 'flow-codeview-bar');
  const meta = ui.el(doc, 'div', 'flow-codeview-meta');
  meta.append(
    ui.el(doc, 'span', 'flow-codeview-name', target.fileName),
    ui.el(doc, 'span', 'flow-codeview-badge', lineRangeLabel(target)),
    ui.el(doc, 'span', 'flow-codeview-path', target.filePath),
  );
  const actions = ui.el(doc, 'div', 'flow-codeview-actions');
  if (content !== null) {
    const copyBtn = ui.el(
      doc,
      'button',
      'flow-codeview-btn',
      target.startLine ? '复制高亮片段' : '复制全文',
    );
    copyBtn.type = 'button';
    copyBtn.onclick = () => {
      void windowFor(doc)
        .navigator.clipboard.writeText(selectedSnippet(content, target))
        .then(() => new api.Notice('已复制代码到剪贴板'));
    };
    actions.append(copyBtn);
  }
  if (options.showPinSidebar && options.onPinSidebar) {
    const pinBtn = ui.el(doc, 'button', 'flow-codeview-btn mod-cta', '固定到右侧栏');
    pinBtn.type = 'button';
    pinBtn.onclick = options.onPinSidebar;
    actions.append(pinBtn);
  }
  const extBtn = ui.el(doc, 'button', 'flow-codeview-btn', '外部打开');
  extBtn.type = 'button';
  extBtn.onclick = options.onOpenExternal;
  actions.append(extBtn);
  if (options.onClose) {
    const closeBtn = ui.el(doc, 'button', 'flow-codeview-btn', '关闭');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭代码预览');
    closeBtn.onclick = options.onClose;
    actions.append(closeBtn);
  }
  bar.append(meta, actions);
  return bar;
}

export function openCodePreviewModal(
  api: ObsidianApi,
  app: O.App,
  modals: Set<O.Modal>,
  target: LocalCodeTarget,
  onPinSidebar: (target: LocalCodeTarget) => void,
  onOpenExternal: (target: LocalCodeTarget) => void,
): void {
  class CodePreviewModal extends api.Modal {
    onOpen() {
      const doc = this.contentEl.ownerDocument;
      this.modalEl.addClass('flow-codeview-modal');
      this.titleEl.textContent = `${target.fileName} (${lineRangeLabel(target)})`;
      const body = ui.el(doc, 'div', 'flow-codeview-scroll');
      body.textContent = '正在读取本地代码…';
      const headerHost = ui.el(doc, 'div');
      headerHost.append(
        buildCodeHeader(api, doc, target, null, {
          showPinSidebar: true,
          onPinSidebar: () => {
            this.close();
            onPinSidebar(target);
          },
          onOpenExternal: () => onOpenExternal(target),
        }),
      );
      this.contentEl.append(headerHost, body);
      void Promise.all([readLocalCodeFile(api, target.filePath), loadPrismSafe(api)]).then(
        ([content, prism]) => {
          if (!this.contentEl.isConnected) return;
          headerHost.replaceChildren(
            buildCodeHeader(api, doc, target, content, {
              showPinSidebar: true,
              onPinSidebar: () => {
                this.close();
                onPinSidebar(target);
              },
              onOpenExternal: () => onOpenExternal(target),
            }),
          );
          renderCodeBody(doc, body, content, target, prism);
        },
        (err) => {
          body.textContent = `无法读取文件：${errorMessage(err)}`;
        },
      );
    }

    onClose() {
      modals.delete(this);
      this.contentEl.replaceChildren();
    }
  }
  const modal = new CodePreviewModal(app);
  modals.add(modal);
  modal.open();
}

export interface SidebarCodeHost {
  showTarget(target: LocalCodeTarget): Promise<void>;
}

export function registerCodePreviewView(
  plugin: O.Plugin,
  api: ObsidianApi,
  onOpenExternal: (target: LocalCodeTarget) => void,
): void {
  if (!api.ItemView) return;
  class CodePreviewView extends api.ItemView implements SidebarCodeHost {
    private target: LocalCodeTarget | null = null;

    getViewType(): string {
      return CODE_VIEW_TYPE;
    }

    getDisplayText(): string {
      return this.target ? `${this.target.fileName}` : '代码预览';
    }

    getIcon(): string {
      return 'code-2';
    }

    private closePreview(): void {
      this.target = null;
      this.contentEl.replaceChildren();
      this.leaf.detach();
    }

    async showTarget(target: LocalCodeTarget): Promise<void> {
      this.target = target;
      const doc = this.contentEl.ownerDocument;
      this.contentEl.replaceChildren();
      const root = ui.el(doc, 'div', 'flow-codeview-sidebar');
      const headerHost = ui.el(doc, 'div');
      const body = ui.el(doc, 'div', 'flow-codeview-scroll');
      body.textContent = '正在读取本地代码…';
      headerHost.append(
        buildCodeHeader(api, doc, target, null, {
          onOpenExternal: () => onOpenExternal(target),
          onClose: () => this.closePreview(),
        }),
      );
      root.append(headerHost, body);
      this.contentEl.append(root);
      try {
        const [content, prism] = await Promise.all([
          readLocalCodeFile(api, target.filePath),
          loadPrismSafe(api),
        ]);
        if (!this.contentEl.isConnected) return;
        headerHost.replaceChildren(
          buildCodeHeader(api, doc, target, content, {
            onOpenExternal: () => onOpenExternal(target),
            onClose: () => this.closePreview(),
          }),
        );
        renderCodeBody(doc, body, content, target, prism);
      } catch (err) {
        body.textContent = `无法读取文件：${errorMessage(err)}`;
      }
    }

    async onOpen(): Promise<void> {
      if (typeof this.addAction === 'function') {
        this.addAction('x', '关闭代码预览', () => this.closePreview());
      }
      if (this.target) {
        await this.showTarget(this.target);
      } else {
        this.contentEl.setText('点击文档中的本地代码链接即可在此侧栏预览。');
      }
    }

    async onClose(): Promise<void> {
      this.target = null;
      this.contentEl.replaceChildren();
    }
  }
  plugin.registerView(CODE_VIEW_TYPE, (leaf) => new CodePreviewView(leaf));
}

function inlineComputedSvgStyles(origRoot: Element, cloneRoot: Element): void {
  const win = windowFor(origRoot.ownerDocument);
  const origNodes = origRoot.querySelectorAll('*');
  const cloneNodes = cloneRoot.querySelectorAll('*');
  const props = [
    'fill',
    'fill-opacity',
    'stroke',
    'stroke-width',
    'stroke-dasharray',
    'stroke-opacity',
    'opacity',
    'color',
    'background-color',
    'font-family',
    'font-size',
    'font-weight',
    'line-height',
    'text-align',
    'white-space',
  ];
  const len = Math.min(origNodes.length, cloneNodes.length);
  for (let i = 0; i < len; i++) {
    const cs = win.getComputedStyle(origNodes[i]);
    const rules: string[] = [];
    for (const prop of props) {
      const val = cs.getPropertyValue(prop);
      if (val) rules.push(`${prop}:${val}`);
    }
    if (rules.length > 0) {
      cloneNodes[i].setAttribute('style', rules.join(';'));
    }
  }
}

export function openMermaidFullscreenModal(
  api: ObsidianApi,
  app: O.App,
  modals: Set<O.Modal>,
  svgEl: SVGElement,
  title = '流程图全屏预览',
): void {
  class MermaidFullscreenModal extends api.Modal {
    private onWinMove: ((evt: PointerEvent) => void) | null = null;
    private onWinUp: (() => void) | null = null;

    onOpen() {
      const doc = this.contentEl.ownerDocument;
      this.modalEl.addClass('flow-mermaid-modal');
      this.modalEl.setAttribute('aria-label', title);

      const stage = ui.el(doc, 'div', 'flow-mermaid-stage');
      const canvas = ui.el(doc, 'div', 'mermaid flow-mermaid-canvas');
      const clone = svgEl.cloneNode(true) as SVGElement;
      inlineComputedSvgStyles(svgEl, clone);
      const oldId = clone.getAttribute('id');
      if (oldId) {
        const newId = 'flow-fs-' + oldId;
        clone.setAttribute('id', newId);
        for (const styleEl of Array.from(clone.querySelectorAll('style'))) {
          if (styleEl.textContent) {
            styleEl.textContent = styleEl.textContent.split('#' + oldId).join('#' + newId);
          }
        }
      }
      clone.removeAttribute('style');
      const vb = clone.instanceOf(SVGSVGElement) ? clone.viewBox?.baseVal : null;
      const natW = vb && vb.width > 0 ? vb.width : svgEl.getBoundingClientRect().width || 900;
      const natH = vb && vb.height > 0 ? vb.height : svgEl.getBoundingClientRect().height || 600;
      clone.setAttribute('width', String(Math.round(natW)));
      clone.setAttribute('height', String(Math.round(natH)));
      canvas.append(clone);

      const hud = ui.el(doc, 'div', 'flow-mermaid-hud');
      const info = ui.el(doc, 'span', 'flow-mermaid-pct', '100%');
      const mkBtn = (icon: string, tip: string, text = '') => {
        const b = ui.el(doc, 'button', 'flow-mermaid-hud-btn', text);
        b.type = 'button';
        b.title = tip;
        b.setAttribute('aria-label', tip);
        if (icon && typeof api.setIcon === 'function') api.setIcon(b, icon);
        return b;
      };
      const zoomOut = mkBtn('zoom-out', '缩小');
      const fitBtn = mkBtn('scan', '适应窗口');
      const oneToOneBtn = mkBtn('', '1:1 原始大小', '1:1');
      const zoomIn = mkBtn('zoom-in', '放大');
      const toggleFs = mkBtn('maximize-2', '切换全屏');
      hud.append(info, zoomOut, fitBtn, oneToOneBtn, zoomIn, toggleFs);
      stage.append(canvas, hud);

      let scale = 1;
      let tx = 0;
      let ty = 0;
      let dragging = false;
      let startX = 0;
      let startY = 0;

      const applyTransform = () => {
        canvas.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
        info.textContent = `${Math.round(scale * 100)}%`;
      };

      const fitToStage = () => {
        const sw = stage.clientWidth || windowFor(doc).innerWidth * 0.9;
        const sh = stage.clientHeight || windowFor(doc).innerHeight * 0.8;
        scale = Math.min(2, Math.max(0.15, Math.min((sw - 48) / natW, (sh - 48) / natH)));
        tx = (sw - natW * scale) / 2;
        ty = (sh - natH * scale) / 2;
        applyTransform();
      };

      const zoomAround = (newScale: number, cx: number, cy: number) => {
        const clamped = Math.min(6, Math.max(0.15, newScale));
        const ratio = clamped / scale;
        tx = cx - (cx - tx) * ratio;
        ty = cy - (cy - ty) * ratio;
        scale = clamped;
        applyTransform();
      };

      zoomIn.onclick = () =>
        zoomAround(scale * 1.25, stage.clientWidth / 2, stage.clientHeight / 2);
      zoomOut.onclick = () =>
        zoomAround(scale / 1.25, stage.clientWidth / 2, stage.clientHeight / 2);
      fitBtn.onclick = fitToStage;
      oneToOneBtn.onclick = () => {
        const sw = stage.clientWidth || 900;
        const sh = stage.clientHeight || 600;
        scale = 1;
        tx = (sw - natW) / 2;
        ty = (sh - natH) / 2;
        applyTransform();
      };
      toggleFs.onclick = () => {
        const active = this.modalEl.hasClass('is-true-fullscreen');
        this.modalEl.toggleClass('is-true-fullscreen', !active);
        if (typeof api.setIcon === 'function') {
          toggleFs.replaceChildren();
          api.setIcon(toggleFs, active ? 'maximize-2' : 'minimize-2');
        }
        windowFor(doc).requestAnimationFrame(fitToStage);
      };

      stage.addEventListener(
        'wheel',
        (evt) => {
          evt.preventDefault();
          const rect = stage.getBoundingClientRect();
          const mx = evt.clientX - rect.left;
          const my = evt.clientY - rect.top;
          const factor = evt.deltaY < 0 ? 1.12 : 1 / 1.12;
          zoomAround(scale * factor, mx, my);
        },
        { passive: false },
      );

      stage.addEventListener('dblclick', (evt) => {
        if ((evt.target as Element)?.closest('.flow-mermaid-hud')) return;
        fitToStage();
      });

      stage.addEventListener('pointerdown', (evt) => {
        if (evt.button !== 0 || (evt.target as Element)?.closest('.flow-mermaid-hud')) return;
        dragging = true;
        startX = evt.clientX - tx;
        startY = evt.clientY - ty;
        stage.classList.add('is-dragging');
      });
      this.onWinMove = (evt: PointerEvent) => {
        if (!dragging) return;
        tx = evt.clientX - startX;
        ty = evt.clientY - startY;
        applyTransform();
      };
      this.onWinUp = () => {
        dragging = false;
        stage.classList.remove('is-dragging');
      };
      const win = windowFor(doc);
      win.addEventListener('pointermove', this.onWinMove);
      win.addEventListener('pointerup', this.onWinUp);

      this.contentEl.append(stage);
      win.requestAnimationFrame(fitToStage);
    }

    onClose() {
      const win = windowFor(this.contentEl.ownerDocument);
      if (this.onWinMove) win.removeEventListener('pointermove', this.onWinMove);
      if (this.onWinUp) win.removeEventListener('pointerup', this.onWinUp);
      modals.delete(this);
      this.contentEl.replaceChildren();
    }
  }
  const modal = new MermaidFullscreenModal(app);
  modals.add(modal);
  modal.open();
}

export function attachMermaidFullscreenButton(
  api: ObsidianApi,
  mermaidEl: Element,
  onOpen: (svg: SVGElement) => void,
): void {
  if (mermaidEl.querySelector(':scope > .flow-mermaid-fs-btn')) return;
  const svg = mermaidEl.querySelector('svg');
  if (!svg) return;
  mermaidEl.classList.add('flow-mermaid-host');
  const doc = mermaidEl.ownerDocument;
  const btn = ui.el(doc, 'button', 'flow-mermaid-fs-btn');
  btn.type = 'button';
  btn.setAttribute('aria-label', '全屏查看流程图');
  btn.title = '全屏查看流程图';
  if (typeof api.setIcon === 'function') {
    api.setIcon(btn, 'maximize-2');
  }
  btn.addEventListener(
    'click',
    (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      evt.stopImmediatePropagation();
      const liveSvg = mermaidEl.querySelector('svg');
      if (liveSvg) onOpen(liveSvg);
    },
    true,
  );
  mermaidEl.append(btn);
}
