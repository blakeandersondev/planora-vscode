import * as vscode from 'vscode';
import mysql from 'mysql2/promise'

const {
    analyzeMysqlExplainJson,
    buildJoinSignalMap,
    renderJoinTreeText
} = require('../vendor/planora-engine/index.js');

export function activate(context: vscode.ExtensionContext) {
    console.log('Planora activated');

    const openPanel = vscode.commands.registerCommand('planora.openPanel', () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
            vscode.window.showErrorMessage('No active editor found.');
            return;
        }

        const selectedText = editor.document.getText(editor.selection).trim();
        const sql = extractActiveSqlStatement(selectedText);

        if (!sql) {
            vscode.window.showErrorMessage('Please select a SQL query first.');
            return;
        }

        if (sql !== selectedText.trim()) {
            vscode.window.showInformationMessage(
                'Planora analyzed the first SQL statement in the selection.'
            );
        }

        const panel = vscode.window.createWebviewPanel(
            'planoraPanel',
            'Planora',
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                // 开启 webview状态保留
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(context.extensionUri, 'media')
                ]
            }
        );

        const cfg = vscode.workspace.getConfiguration('planora');
        const theme = cfg.get<string>('theme') ?? 'auto';
        const logoUri = panel.webview.asWebviewUri(
            vscode.Uri.joinPath(context.extensionUri, 'media', 'logo.png')
        );
        panel.webview.html = renderHtml(sql, theme, logoUri.toString());

        panel.webview.onDidReceiveMessage(async (msg) => {
            if (msg?.type === 'RUN_EXPLAIN') {
                try {
                    const result = await runMysqlExplainJson(sql);
                    panel.webview.postMessage({type: 'EXPLAIN_RESULT', payload: result});
                } catch (e: any) {
                    const err = e?.message ? e.message : String(e);
                    panel.webview.postMessage({type: 'EXPLAIN_ERROR', payload: err});
                }
            }
        });
    });

    context.subscriptions.push(openPanel);
}

function extractActiveSqlStatement(selectText: string): string | null {
    const text = selectText.trim();
    if (!text)
        return null;

    // Find the starting position of the first SQL.
    const start = findFirstSqlKeyword(text);
    if (start < 0)
        return null;

    const sql = text.slice(start);
    let depth = 0;
    let inSingleQuote = false;
    let inDoubleQuote = false;
    let inBacktick = false;
    let inLineComment = false;
    let inBlockComment = false;

    for (let i = 0; i < sql.length; i++) {
        const ch = sql[i];
        const next = i + 1 < sql.length ? sql[i + 1] : '';

        // 处理行注释 --
        if (!inSingleQuote && !inDoubleQuote && !inBacktick && !inBlockComment) {
            if (!inLineComment && ch === '-' && next === '-') {
                inLineComment = true;
                i++;
                continue;
            }
        }

        // 处理块注释 /* */
        if (!inSingleQuote && !inDoubleQuote && !inBacktick && !inLineComment) {
            if (!inBlockComment && ch === '/' && next === '*') {
                inBlockComment = true;
                i++;
                continue;
            }
            if (inBlockComment && ch === '*' && next === '/') {
                inBlockComment = false;
                i++;
                continue;
            }
        }

        if (inLineComment) {
            if (ch === '\n') {
                inLineComment = false;
            }
            continue;
        }

        if (inBlockComment) {
            continue;
        }

        // 处理字符串 / 标识符引用
        if (!inDoubleQuote && !inBacktick && ch === '\'' && sql[i - 1] !== '\\') {
            inSingleQuote = !inSingleQuote;
            continue;
        }
        if (!inSingleQuote && !inBacktick && ch === '"' && sql[i - 1] !== '\\') {
            inDoubleQuote = !inDoubleQuote;
            continue;
        }
        if (!inSingleQuote && !inDoubleQuote && ch === '`') {
            inBacktick = !inBacktick;
            continue;
        }

        if (inSingleQuote || inDoubleQuote || inBacktick) {
            continue;
        }

        // 处理括号层级
        if (ch === '(') {
            depth++;
            continue;
        }
        if (ch === ')') {
            depth = Math.max(0, depth - 1);
            continue;
        }

        // 规则 1：顶层分号，视为 statement 结束
        if (ch === ';' && depth === 0) {
            return sql.slice(0, i).trim();
        }

        // 规则 2：顶层遇到下一条 SQL 起始关键词，视为当前 statement 结束
        // 例如：
        // SELECT * FROM a
        // SELECT * FROM b
        if (depth === 0 && isSqlKeywordStart(sql, i) && i > 0) {
            const prevChunk = sql.slice(0, i).trim();
            if (prevChunk.length > 0) {
                return prevChunk;
            }
        }
    }
    return sql.trim();
}

function findFirstSqlKeyword(text: string): number {
    const regex = /\b(select|with|insert|update|delete)\b/i;
    const match = regex.exec(text);
    return match ? match.index : -1;
}

function isSqlKeywordStart(text: string, index: number): boolean {
    //Only consider it the start of the next SQL when it is near the beginning of a line or when the line starts with a blank.
    const before = text.slice(Math.max(0, index - 20), index);
    const current = text.slice(index);

    const keywordRegex = /^(select|with|insert|update|delete)\b/i;
    if (!keywordRegex.test(current)) return false;

    // A newline or a large amount of whitespace must precede it to simulate "the start of a new sentence"
    return /(^|\n)\s*$/.test(before);
}

async function runMysqlExplainJson(sql: string): Promise<any> {
    const cfg = vscode.workspace.getConfiguration('planora');

    const host = cfg.get<string>('mysql.host') ?? '127.0.0.1';
    const port = cfg.get<number>('mysql.port') ?? 3306;
    const user = cfg.get<string>('mysql.user') ?? 'root';
    const password = cfg.get<string>('mysql.password') ?? '';
    const database = cfg.get<string>('mysql.database') ?? 'test';

    const conn = await mysql.createConnection({host, port, user, password, database});

    try {
        const explainSql = `EXPLAIN FORMAT=JSON ${sql}`;
        const [rows] = await conn.query<any[]>(explainSql);

        // mysql returns one row with column 'EXPLAIN'
        const firstRow = rows?.[0];
        const jsonStr = firstRow?.EXPLAIN ?? firstRow?.explain ?? firstRow?.['EXPLAIN'];
        if (!jsonStr) {
            return `Could not read EXPLAIN JSON. Raw rows: ${JSON.stringify(rows).slice(0, 2000)}...`;
        }

        const explainObj = JSON.parse(jsonStr);

        const result = analyzeMysqlExplainJson(explainObj, {sqlText: sql});

        const signalMap = buildJoinSignalMap(result.joinTree, result.diagnostics ?? []);
        const joinTreeText = renderJoinTreeText(result.joinTree, signalMap, {
            showOn: false,
            showFilter: false,
        });

        const prettyJoinTreeText = (joinTreeText ?? '')
            .replace(/\]\[/g, '] · [')      // 先把相邻标签分隔一下
            .replace(/\[([A-Z0-9_]+)\]/g, '$1') // 去掉方括号，只保留关键字
            .replace(/ · /g, '  ·  ');      // 稍微拉开间距

        return {
            ...result,
            joinTreeText: prettyJoinTreeText,
            sqlText: sql,
            explainJson: explainObj
        };
    } finally {
        await conn.end();
    }
}

type Diag = {
    id?: string;
    severity?: string;
    title?: string;
    detail?: string;
    suggestion?: string;
};

function sevRank(sev?: string): number {
    const s = String(sev ?? '').toLowerCase();
    if (s === 'error') return 0;
    if (s === 'warn' || s === 'warning') return 1;
    if (s === 'info') return 2;
    return 3;
}

function groupOf(d: Diag): string {
    const id = String(d.id ?? '');
    const title = String(d.title ?? '');

    // JOIN 相关
    if (
        id.includes('JOIN') ||
        id.includes('NESTED_LOOP') ||
        id.includes('USING_JOIN_BUFFER') ||
        title.toLowerCase().includes('join')
    ) return 'Join';

    // 排序/分组
    if (
        id.includes('FILESORT') ||
        id.includes('TEMP') ||
        title.toLowerCase().includes('filesort') ||
        title.toLowerCase().includes('temporary')
    ) return 'Sort & Group';

    // 扫描/索引
    if (
        id.includes('FULL_TABLE_SCAN') ||
        id.includes('LARGE_SCAN') ||
        id.includes('INDEX_SUGGESTION') ||
        id.includes('POSSIBLE_KEYS') ||
        title.toLowerCase().includes('scan') ||
        title.toLowerCase().includes('index suggestion') ||
        title.toLowerCase().includes('index')
    ) return 'Scan & Index';

    return 'Other';
}

function indentLines(text: string, indent = '  '): string {
    // 把多行统一缩进
    return text
        .split('\n')
        .map((l) => (l.trim().length ? indent + l : indent))
        .join('\n');
}

function formatOneDiag(d: Diag): string {
    const sev = String(d.severity ?? 'info').toUpperCase();
    const title = String(d.title ?? '');

    let out = `- [${sev}] ${title}\n`;

    if (d.detail) {
        out += indentLines(String(d.detail), '  ') + '\n';
    }

    if (d.suggestion) {
        out += `  Suggestion:\n${indentLines(String(d.suggestion), '    ')}\n`;
    }

    return out.trimEnd();
}

function renderHtml(sql: string, theme: string, logoUri: string): string {

    return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Planora</title>
  <style>
    :root{
      --bg:#0b1020;
      --card:#121a2f;
      --border:rgba(255,255,255,.08);
      --text:#e5e7eb;
      --muted:rgba(229,231,235,.65);
      --good:#22c55e;
      --warn:#f59e0b;
      --bad:#ef4444;
      --info:#60a5fa;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
      --sans: -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif;
    }
    body[data-theme="dark"]{
      --bg:#0b1020;
      --card:#121a2f;
      --border:rgba(255,255,255,.08);
      --text:#e5e7eb;
      --muted:rgba(229,231,235,.65);
    }
    
    body[data-theme="light"]{
      --bg:#f5f7fb;
      --card:#ffffff;
      --border:rgba(17,24,39,.10);
      --text:#111827;
      --muted:rgba(17,24,39,.60);
    }
    body[data-theme="light"]{
      background: var(--bg);
    }
    
    body[data-theme="light"] .topbar{
      background: #ffffff;
      border-bottom: 1px solid var(--border);
      backdrop-filter: none;
    }
    
   
    body[data-theme="light"] .card{
      background: var(--card);
      box-shadow: 0 8px 20px rgba(17,24,39,.06);
    }
    
    body[data-theme="light"] .fixitem{
      background: #f9fafb;
      border: 1px solid rgba(17,24,39,.08);
    }
    
   
    body[data-theme="light"] .diagItem{
      background: #f9fafb;
      border: 1px solid rgba(17,24,39,.08);
    }
    
    body[data-theme="light"] .mini{
      background: #f9fafb;
      border: 1px solid rgba(17,24,39,.08);
    }
    body[data-theme="light"] .chip{
      background: #f3f4f6;
    }
    
    body[data-theme="light"] .breakItem{
      background: #f9fafb;
      border: 1px solid rgba(17,24,39,.08);
    }
    body[data-theme="light"] .subtle{
      color: rgba(17,24,39,.55);
    }
    body[data-theme="light"] .pill{
      background: #f3f4f6;
    }
    body{
      margin:0;
      background:
        radial-gradient(1200px 800px at 20% 0%, rgba(99,102,241,.18), transparent 60%),
        radial-gradient(900px 700px at 90% 20%, rgba(14,165,233,.16), transparent 60%),
        var(--bg);
      color:var(--text);
      font-family:var(--sans);
    }
    .topbar{
      display:flex; align-items:center; justify-content:space-between;
      padding:14px 18px;
      border-bottom:1px solid var(--border);
      position:sticky; top:0;
      background:rgba(11,16,32,.85);
      backdrop-filter: blur(10px);
      z-index:10;
    }
    .brand{ display:flex; gap:10px; align-items:center; font-weight:700; }
    .brand .logo{ font-size:18px }
    .logoImg{
      width: 26px;
      height: 26px;
      border-radius: 0;
      object-fit: contain;
      display:block;
    }
    /* 不要外圈/壳感 */
    .brand .logoImg{
      box-shadow: none;
      background: transparent;
    }
    .actions{ display:flex; gap:10px; align-items:center;}
    .btn{
      background:linear-gradient(180deg, rgba(255,255,255,.08), rgba(255,255,255,.03));
      border:1px solid var(--border);
      color:var(--text);
      border-radius:10px;
      padding:8px 12px;
      cursor:pointer;
      font-size:13px;
      user-select:none;
    }
    .btn:hover{ border-color: rgba(255,255,255,.16); }
    .layout{
      display:grid;
      grid-template-columns: minmax(0,1.2fr) minmax(0,.8fr);
      gap:16px;
      padding:16px;
      max-width: 1400px;
      margin: 0 auto;
    }
    .section{ display:flex; flex-direction:column; gap:14px; }
    .card{
      background:linear-gradient(180deg, rgba(255,255,255,.06), rgba(255,255,255,.02));
      border:1px solid var(--border);
      border-radius:16px;
      padding:14px;
      box-shadow: 0 12px 30px rgba(0,0,0,.25);
    }
    .card h3{
      margin:0 0 10px 0;
      font-size:14px;
      letter-spacing:.2px;
      display:flex; align-items:center; gap:8px;
      color:rgba(229,231,235,.92);
    }
    .row{ display:flex; align-items:center; justify-content:space-between; gap:12px; }
    .subtle{ color:var(--muted); font-size:12px; }
    .mono{ font-family:var(--mono); font-size:12.5px; }
    .chip{
      display:inline-flex; align-items:center; gap:6px;
      padding:6px 10px; border-radius:999px;
      border:1px solid var(--border);
      background: rgba(0,0,0,.15);
      font-size:12px;
    }
    .level{ font-weight:700; }
    .level.low{ color:var(--good); }
    .level.medium{ color:var(--warn); }
    .level.high{ color:var(--bad); }
    .level.critical{ color:var(--bad); }
    .bar{
      height:10px; border-radius:999px;
      background: rgba(255,255,255,.08);
      border:1px solid var(--border);
      overflow:hidden;
      width:190px;
    }
    .bar > div{
      height:100%;
      background: linear-gradient(90deg, rgba(34,197,94,.85), rgba(245,158,11,.9), rgba(239,68,68,.9));
      width:0%;
    }
    .kpi{ display:flex; gap:10px; align-items:center; }
    .kpi b{ font-size:18px; }

    .path{
      padding:10px 12px; border-radius:14px;
      border:1px dashed rgba(255,255,255,.10);
      background: rgba(0,0,0,.12);
      font-family:var(--mono);
      line-height:1.6;
      white-space:pre-wrap;
    }
    body[data-theme="light"] .path{
      background:#f8fafc;
      border:1px dashed rgba(17,24,39,.16);
      color:#0f172a;
    }
    .tree{
      font-family: var(--mono);
      background: rgba(0,0,0,.12);              /* dark 默认 */
      border:1px solid rgba(255,255,255,.10);
      border-radius:14px;
      padding:14px;
      white-space:pre;
      overflow:auto;
      line-height:1.8;
      font-size:13px;
      color: var(--text);                        /* dark 默认 */
    }
    body[data-theme="light"] .tree{
      background:#f8fafc;
      border:1px solid rgba(17,24,39,.08);
      color:#0f172a;
    }
    .pill{
      padding:3px 8px; border-radius:999px; font-size:11px;
      background: rgba(0,0,0,.2);
      border:1px solid var(--border);
    }
    .pill.warn{ color: var(--warn); }
    .pill.bad{ color: var(--bad); }
    .pill.info{ color: var(--info); }

    .fixitem{
      display:flex; gap:10px; align-items:flex-start;
      padding:10px 10px; border-radius:14px;
      border:1px solid rgba(255,255,255,.08);
      background: rgba(0,0,0,.10);
    }
    .fixidx{
      width:22px; height:22px; border-radius:999px;
      display:flex; align-items:center; justify-content:center;
      border:1px solid var(--border);
      background: rgba(0,0,0,.2);
      font-size:12px;
      color:rgba(229,231,235,.75);
      flex:none;
    }
    .fixmain{ flex:1; min-width:0; }
    .fixmain b{
      display:block;
      font-size: 13.5px;
      font-weight:600;
      margin-bottom:4px;
    }
    .fixmain .sub{ color:var(--muted); font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

    .copybtn{
      background: rgba(96,165,250,.18);
      border:1px solid rgba(96,165,250,.35);
      color:#cfe6ff;
      border-radius:10px;
      padding:6px 10px;
      cursor:pointer;
      font-size:12px;
      flex:none;
    }
    .copybtn:hover{ background: rgba(96,165,250,.24); }

    .codeblock{
      background: rgba(0,0,0,.12);              /* dark 默认 */
      border: 1px solid rgba(255,255,255,.10);
      border-radius: 12px;
      padding: 12px 14px;
      font-family: var(--mono);
      font-size: 12.5px;
      white-space: pre-wrap;
      word-break: break-word;
      color: var(--text);
    }
    
    body[data-theme="light"] .codeblock{
      background: #f8fafc;
      border: 1px solid rgba(17,24,39,.08);
      color: #0f172a;
    }
    
    .codeblock .mono{
      flex:1;
    }

    .breakItem{
      display:flex;
      justify-content:space-between;
      gap:10px;
      padding:8px 10px;
      border-radius:12px;
      border:1px solid rgba(255,255,255,.08);
      background: rgba(0,0,0,.10);
      margin-bottom:8px;
    }
    .breakPts{
      font-family: var(--mono);
      color: rgba(229,231,235,.85);
      min-width:56px;
    }
    .breakMsg{
      color: var(--muted);
      font-size: 12px;
      line-height: 1.4;
    }

    details summary{
      cursor:pointer;
      color:rgba(229,231,235,.9);
      list-style:none;
      display:inline-flex;
      align-items:center;
      gap:8px;
    }
    details summary::-webkit-details-marker{ display:none; }

    .smallcards{
      display:grid; grid-template-columns: repeat(2, 1fr); gap:10px;
      margin-top:10px;
    }
    .mini{
      padding:10px;
      border-radius:14px;
      border:1px solid rgba(255,255,255,.08);
      background: rgba(0,0,0,.10);
    }
    .mini .t{ display:flex; justify-content:space-between; align-items:center; }
    .mini b{ font-size:13px; }
    .mini .n{ font-size:12px; color:rgba(229,231,235,.85); }

    /* New Diagnostics list style */
    .diagList{ display:flex; flex-direction:column; gap:10px; margin-top:10px; }
    .diagItem{
      padding:10px 10px;
      border-radius:14px;
      border:1px solid rgba(255,255,255,.08);
      background: rgba(0,0,0,.10);
    }
    .diagItem .hdr{
      display:flex; gap:8px; align-items:center; flex-wrap:wrap;
      font-size:13px; font-weight:600;
    }
    .tag{
      font-size: 11px;
      padding: 4px 10px;
      border-radius: 10px;
      border: 1px solid rgba(255,255,255,.10);
      background: rgba(255,255,255,.06);
      color: rgba(229,231,235,.92);
      display: inline-flex;
      align-items: center;
      gap: 6px;
      user-select: none;
      letter-spacing: .2px;
    }
    
    /* category tags: neutral, not severity */
    .tag-join,
    .tag-sort,
    .tag-scan,
    .tag-other{
      background: rgba(148,163,184,.10);
      border-color: rgba(148,163,184,.22);
      color: rgba(229,231,235,.88);
    }
    .sev{ font-size:11px; padding:3px 7px; border-radius:999px; border:1px solid var(--border); background:rgba(0,0,0,.2); }
    .sev.WARN{ color: var(--warn); }
    .sev.ERROR{ color: var(--bad); }
    .sev.INFO{ color: var(--info); }
    .diagItem .d{ color:var(--muted); font-size:12px; margin-top:6px; white-space:pre-wrap; }
    .diagItem .s{ color:#cfe6ff; font-size:12px; margin-top:8px; white-space:pre-wrap; }
    .diagItem{ cursor: pointer; }
    .diagItem .preview{
      color: rgba(229,231,235,.55);
      font-size: 12px;
      margin-top: 6px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .diagItem .d,
    .diagItem .s{
      display: none; /* 默认收起 */
    }
    .diagItem.open .d,
    .diagItem.open .s{
      display: block; /* 展开后显示 */
    }
    .diagItem.open .preview{
      display: none; /* 展开时隐藏摘要 */
    }
    .diagItem{
      position: relative;
      cursor: pointer;
    }
    
    .diagItem::after{
      content: "›";
      position: absolute;
      right: 12px;
      top: 12px;
      color: rgba(229,231,235,.35);
      font-size: 18px;
      transition: transform .15s ease, color .15s ease;
    }
    .diagItem:hover{
      background: rgba(255,255,255,.04);        /* dark */
      border-color: rgba(59,130,246,.25);
    }
    body[data-theme="light"] .diagItem:hover{
      background: #f3f6fb;                      /* light */
    }
    .diagItem:hover::after{
      color: rgba(229,231,235,.60);
      transform: translateX(2px);
    }
    
    /* expanded */
    .diagItem.open::after{
      content: "⌄";
      transform: translateY(1px);
      color: rgba(229,231,235,.55);
    }
    
    /* small inline hint under preview */
    .diagHint{
      margin-top: 6px;
      font-size: 11px;
      color: rgba(229,231,235,.45);
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .diagHint .dot{
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: rgba(96,165,250,.45);
      box-shadow: 0 0 0 3px rgba(96,165,250,.10);
    }
    body[data-theme="light"]{
      /* 全局文字对比度 */
      color: #111827;
    }
    
    /* 标题 */
    body[data-theme="light"] .card h3{
      color: #0f172a;
    }
    
    /* 次要文字（别再用太浅的 rgba） */
    body[data-theme="light"] .subtle{
      color: rgba(15, 23, 42, .62); /* slate-900 62% */
    }
    
    /* 普通正文（避免被继承成淡色） */
    body[data-theme="light"] .card,
    body[data-theme="light"] .mini,
    body[data-theme="light"] .diagItem,
    body[data-theme="light"] .fixitem,
    body[data-theme="light"] .path,
    body[data-theme="light"] .tree,
    body[data-theme="light"] .codeblock{
      color: #111827;
    }
    
    /* 顶部栏：品牌字更清晰 */
    body[data-theme="light"] .topbar{
      color: #0f172a;
    }
    body[data-theme="light"] .brand{
      color: #0f172a;
    }
    
    /* 按钮：边框和文字加深 */
    body[data-theme="light"] .btn{
      background: #ffffff;
      border: 1px solid rgba(15, 23, 42, .18);
      color: #0f172a;
      box-shadow: 0 1px 0 rgba(15,23,42,.04);
    }
    body[data-theme="light"] .btn:hover{
      border-color: rgba(15, 23, 42, .28);
      background: #f8fafc;
    }
    
    /* Copy 按钮：蓝色更明显 */
    body[data-theme="light"] .copybtn{
      background: rgba(59, 130, 246, .10);
      border: 1px solid rgba(59, 130, 246, .30);
      color: #1d4ed8;
    }
    body[data-theme="light"] .copybtn:hover{
      background: rgba(59, 130, 246, .14);
    }
    
    /* chip：更清晰 */
    body[data-theme="light"] .chip{
      background: #f1f5f9;
      border: 1px solid rgba(15, 23, 42, .12);
      color: #0f172a;
    }
    
    /* 进度条背景更清晰 */
    body[data-theme="light"] .bar{
      background: #eef2f7;
      border: 1px solid rgba(15, 23, 42, .10);
    }
    
    /* Fix Priority 的小圆编号、边框加深 */
    body[data-theme="light"] .fixidx{
      background: #f1f5f9;
      border: 1px solid rgba(15, 23, 42, .12);
      color: rgba(15, 23, 42, .75);
    }
    
    /* Fix Priority 的 WARN pill 在浅色下太淡：加深 */
    body[data-theme="light"] .pill{
      background: #f1f5f9;
      border: 1px solid rgba(15, 23, 42, .12);
      color: rgba(15, 23, 42, .75);
    }
    body[data-theme="light"] .pill.warn{
      background: rgba(245, 158, 11, .14);
      border-color: rgba(245, 158, 11, .35);
      color: #92400e;
    }
    body[data-theme="light"] .pill.bad{
      background: rgba(239, 68, 68, .12);
      border-color: rgba(239, 68, 68, .30);
      color: #991b1b;
    }
    body[data-theme="light"] .pill.info{
      background: rgba(59, 130, 246, .10);
      border-color: rgba(59, 130, 246, .26);
      color: #1d4ed8;
    }
    
    /* Diagnostics tag：颜色加深（你现在 tag 还是偏淡） */
    body[data-theme="light"] .tag{
      border: 1px solid rgba(15, 23, 42, .12);
      background: #f1f5f9;
      color: #0f172a;
    }
    body[data-theme="light"] .tag-join,
    body[data-theme="light"] .tag-sort,
    body[data-theme="light"] .tag-scan,
    body[data-theme="light"] .tag-other{
      background: #f3f4f6;
      border: 1px solid rgba(15, 23, 42, .12);
      color: #475569;
    }
    
    /* severity badge：别用深色模式的 rgba */
    body[data-theme="light"] .sev{
      background: #f1f5f9;
      border: 1px solid rgba(15, 23, 42, .12);
      color: rgba(15, 23, 42, .75);
    }
    body[data-theme="light"] .sev.WARN{ color:#92400e; }
    body[data-theme="light"] .sev.ERROR{ color:#991b1b; }
    body[data-theme="light"] .sev.INFO{ color:#1d4ed8; }
    
    /* Diagnostics preview/detail 对比度 */
    body[data-theme="light"] .diagItem .preview{
      color: rgba(15, 23, 42, .70);
    }
    body[data-theme="light"] .diagItem .d{
      color: rgba(15, 23, 42, .65);
    }
    body[data-theme="light"] .diagItem .s{
      color: #1d4ed8;
    }
    
    /* 右侧的小箭头提示：浅色下更明显 */
    body[data-theme="light"] .diagItem::after{
      color: rgba(15, 23, 42, .35);
    }
    body[data-theme="light"] .diagItem:hover::after{
      color: rgba(15, 23, 42, .55);
    }
    body[data-theme="light"] .diagItem.open::after{
      color: rgba(15, 23, 42, .55);
    }
    
    /* hint 文案 + dot：浅色更清晰 */
    body[data-theme="light"] .diagHint{
      color: rgba(15, 23, 42, .55);
    }
    body[data-theme="light"] .diagHint .dot{
      background: rgba(59, 130, 246, .60);
      box-shadow: 0 0 0 3px rgba(59, 130, 246, .14);
    }
    body[data-theme="light"] details summary{
      color: #0f172a;
    }
    body[data-theme="light"] details summary.btn{
      color: #0f172a;
    }
    body[data-theme="light"] details summary.btn{
      border-color: rgba(15, 23, 42, .22);
    }
    .joinPathCard .row{
      margin-bottom: 10px;
      align-items: center;
    }
    
    body[data-theme="light"] .breakItem{
      background: #f3f6fb;  /* 比 f9fafb 再深一点 */
      border: 1px solid rgba(15, 23, 42, .12);
    }
    
    body[data-theme="light"] .breakPts{
      color: #0f172a;       /* 直接用深色 */
      font-weight: 600;
    }
    
    body[data-theme="light"] .breakMsg{
      color: rgba(15, 23, 42, .80);  /* 不再 0.55 那么浅 */
    }
    
    .toast{
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 9999;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px solid var(--border);
      background: rgba(0,0,0,.55);
      color: var(--text);
      font-size: 12px;
      backdrop-filter: blur(10px);
      transform: translateY(6px);
      opacity: 0;
      pointer-events: none;
      transition: opacity .18s ease, transform .18s ease;
    }
    .toast.show{
      opacity: 1;
      transform: translateY(0);
    }
    
    .copybtn{
      transition: transform .12s ease, filter .12s ease;
    }
    .copybtn:active{
      transform: scale(.96);
      filter: brightness(1.05);
    }
    
    /* light mode toast */
    body[data-theme="light"] .toast{
      background: rgba(255,255,255,.90);
      border: 1px solid rgba(15,23,42,.14);
      color: #0f172a;
    }
    /* SQL Suggestions list */
    #ddlList{
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    
    /* 仅用于 DDL 的 codeblock 外观（不会影响其它 codeblock） */
    .ddlBlock{
      padding: 14px 16px;     /* 比普通 codeblock 稍微舒服一点 */
    }
    
    .ddlRow{
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      width: 100%;            /* ✅ 关键：撑满，这样按钮才能贴右 */
    }
    
    .ddlSql{
      flex: 1;
      min-width: 0;
      white-space: normal;
      word-break: break-word;
      line-height: 1.55;
    }
    
    .ddlBtn{
      flex: none;
      white-space: nowrap;
      height: 34px;           /* ✅ 让按钮高度稳定，视觉更顺 */
      padding: 0 14px;
      border-radius: 999px;
    }
  </style>
</head>

<body data-theme="${theme}">
  <div class="topbar">
    <div class="brand">
    <img src="${logoUri}" class="logoImg" />
     Planora — Query Analysis
    </div>
    <div class="actions">
      <button class="btn" id="runAgain">⟳ Run Again</button>
    </div>
  </div>

  <div class="layout">
    <div class="section">
      <div class="card">
      <h3>📊 Query Overview</h3>
    
      <div class="row">
        <div class="chip">
          <span class="subtle">Risk</span>
          <span id="riskLevel" class="level medium">—</span>
        </div>
    
        <div class="kpi">
          <span class="subtle">Risk Index</span>
          <b id="riskScore">—</b><span class="subtle">/100</span>
          <div class="bar"><div id="riskBar"></div></div>
        </div>
      </div>
    
      <details style="margin-top:10px;">
        <summary class="btn" style="display:inline-flex;">View breakdown</summary>
        <div id="riskBreakdown" style="margin-top:10px;"></div>
      </details>
    </div>

     <div class="card joinPathCard">
        <h3>🔗 Join Path</h3>
        <div class="row">
          <div class="subtle">Path</div>
          <div class="chip"><span class="subtle">Rows est.</span> <b id="rowsEst">—</b></div>
        </div>
        <div id="joinPath" class="path">—</div>
      </div>

      <div class="card">
        <h3>🌲 Join Tree</h3>
        <div id="joinTree" class="tree">—</div>
      </div>

      <div class="card">
        <h3 id="diagTitle">🧾 Diagnostics</h3>
        <div class="smallcards" id="diagSummary"></div>
        <div id="diagList" class="diagList"></div>
      </div>
    </div>

    <div class="section">
      <div class="card">
        <h3>🔥 Fix Priority</h3>
        <div id="fixList" style="display:flex; flex-direction:column; gap:10px"></div>
      </div>

      <div class="card">
        <h3>🧠 SQL Suggestions</h3>
        <div id="ddlList"></div>
      </div>

      <div class="card">
        <h3>📄 SQL (Original)</h3>
        <details>
          <summary class="btn">View</summary>
          <div style="display:flex; justify-content:flex-end; margin-top:10px;">
            <button class="copybtn" id="copySql">Copy</button>
          </div>
          <div class="codeblock mono" id="sqlText" style="margin-top:10px;">—</div>
        </details>
      </div>

      <div class="card">
        <h3>📦 Explain (Original)</h3>
        <details>
          <summary class="btn">View</summary>
          <div style="display:flex; justify-content:flex-end; margin-top:10px;">
            <button class="copybtn" id="copyPlan">Copy</button>
          </div>
          <div class="codeblock mono" id="planJson" style="margin-top:10px;">—</div>
        </details>
      </div>

      <div class="card" style="background: rgba(245,158,11,.08); border-color: rgba(245,158,11,.25);">
        <h3>💡 Tip</h3>
        <div class="subtle">Click “Copy” to paste DDL directly into your DB, then re-run EXPLAIN to verify improvements.</div>
      </div>
    </div>
  </div>
  
  <div id="toast" class="toast">Copied</div>
  <script>
    const vscode = acquireVsCodeApi();
    
    function showToast(text){
      const t = document.getElementById('toast');
      if (!t) return;
      t.textContent = text || 'Copied';
      t.classList.add('show');
      clearTimeout(showToast.__timer);
      showToast.__timer = setTimeout(()=> t.classList.remove('show'), 900);
    }
    
    (function applyAutoTheme(){
      const theme = document.body.getAttribute('data-theme') || 'auto';
      if (theme !== 'auto') return;
    
      // VSCode 会给 body 注入 vscode-dark / vscode-light 类（多数情况下都有）
      const isDark = document.body.classList.contains('vscode-dark');
      document.body.setAttribute('data-theme', isDark ? 'dark' : 'light');
    })();

    const INITIAL_SQL = ${JSON.stringify(sql)};

    document.getElementById('runAgain').addEventListener('click', () => {
      vscode.postMessage({ type: 'RUN_EXPLAIN' });
    });
    
    (function autoRunOnce(){
      const state = vscode.getState() || {};
      if (state.__planoraAutoRan) return;
      vscode.setState({ ...state, __planoraAutoRan: true });
      vscode.postMessage({ type: 'RUN_EXPLAIN' });
    })();

    function esc(s){ return String(s ?? '').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c])); }

    function sevRank(sev){
      const s = String(sev||'').toLowerCase();
      if (s==='error') return 0;
      if (s==='warn' || s==='warning') return 1;
      if (s==='info') return 2;
      return 3;
    }

    function groupOf(d){
      const id = String(d.id ?? '');
      const title = String(d.title ?? '').toLowerCase();

      if (id.includes('JOIN') || id.includes('NESTED_LOOP') || title.includes('join')) return 'Join';
      if (id.includes('FILESORT') || id.includes('TEMP') || title.includes('filesort') || title.includes('temporary')) return 'Sort & Group';
      if (
        id.includes('FULL_TABLE_SCAN') || id.includes('LARGE_SCAN') ||
        id.includes('INDEX_SUGGESTION') || id.includes('POSSIBLE_KEYS') ||
        title.includes('scan') || title.includes('index suggestion') || title.includes('index')
      ) return 'Scan & Index';
      return 'Other';
    }
    
    function tagClassForGroup(g){
      if (g === 'Join') return 'tag-join';
      if (g === 'Sort & Group') return 'tag-sort';
      if (g === 'Scan & Index') return 'tag-scan';
      return 'tag-other';
    }
    
    function iconForGroup(g){
      if (g === 'Join') return '🔗';
      if (g === 'Sort & Group') return '📊';
      if (g === 'Scan & Index') return '🧭';
      return '📌';
    }
    
    function rowsEstFromDiag(diags){
      const d = diags.find(x=> String(x.id||'')==='JOIN_WORK_ESTIMATE');
      if (!d) return '';
      const txt = String(d.detail||'');
      const m = txt.match(/=>\\s*([0-9,]+)/);
      return m ? ('~' + m[1]) : '';
    }

    function renderRisk(risk){
      const lvl = String(risk?.level || 'LOW').toUpperCase();
      const score = Number(risk?.score ?? 0);

      const el = document.getElementById('riskLevel');
      el.textContent = lvl;
      el.classList.remove('low','medium','high','critical');
      el.classList.add(lvl.toLowerCase());

      document.getElementById('riskScore').textContent = String(score);
      document.getElementById('riskBar').style.width = Math.max(0, Math.min(100, score)) + '%';
    }
    
    function renderRiskBreakdown(risk){
      const root = document.getElementById('riskBreakdown');
      if (!root) return;
    
      const reasons = Array.isArray(risk?.reasons) ? [...risk.reasons] : [];
      if (!reasons.length){
        root.innerHTML = '<div class="subtle">No breakdown available.</div>';
        return;
      }
    
      // points 从高到低排一下（更直观）
      reasons.sort((a,b)=> Number(b?.points ?? 0) - Number(a?.points ?? 0));
    
      root.innerHTML = reasons.map(r => {
        const pts = Number(r?.points ?? 0);
        const signChar = pts >= 0 ? '+' : '';
        return (
          '<div class="breakItem">' +
            '<div class="breakPts">' + signChar + pts + '</div>' +
            '<div class="breakMsg">' + esc(r?.message || '') + '</div>' +
          '</div>'
        );
      }).join('');
    }

    function renderJoinPath(joinPath, diags){
      document.getElementById('joinPath').textContent = joinPath || '—';
      document.getElementById('rowsEst').textContent = rowsEstFromDiag(diags) || '—';
    }

    function renderJoinTreeText(joinTreeText){
      document.getElementById('joinTree').textContent = joinTreeText || '—';
    }

    function renderDDL(indexDDL){
      const root = document.getElementById('ddlList');
      if (!root) return;
    
      root.innerHTML = '';
      const list = Array.isArray(indexDDL) ? indexDDL : [];
    
      if (!list.length){
        root.innerHTML = '<div class="subtle">No index DDL suggested.</div>';
        return;
      }
    
      for (const ddl of list){
        const wrap = document.createElement('div');
        wrap.className = 'codeblock ddlBlock';
    
        const row = document.createElement('div');
        row.className = 'ddlRow';
    
        const sql = document.createElement('div');
        sql.className = 'mono ddlSql';
        sql.textContent = String(ddl ?? '');
    
        const btn = document.createElement('button');
        btn.className = 'copybtn ddlBtn';
        btn.textContent = 'Copy';
        btn.addEventListener('click', async () => {
          try{ await navigator.clipboard.writeText(String(ddl)); showToast('Copied')} catch(e){}
          
        });
    
        row.appendChild(sql);
        row.appendChild(btn);
        wrap.appendChild(row);
        root.appendChild(wrap);
      }
    }

    function buildFixPriority(diags, indexDDL){
      const sorted = [...diags].sort((a,b)=> sevRank(a.severity)-sevRank(b.severity));
      const top = sorted.filter(d => String(d.severity||'').toLowerCase()!=='info').slice(0, 3);
      const fixes = [];

      for (const d of top){
        fixes.push({
          title: d.title,
          sub: d.suggestion || d.detail || '',
          severity: String(d.severity||'warn').toUpperCase()
        });
      }

      if (!fixes.length && Array.isArray(indexDDL) && indexDDL.length){
        fixes.push({ title: 'Add suggested indexes', sub: indexDDL.join('\\n'), severity: 'INFO' });
      }

      return fixes.slice(0,3);
    }

    function renderFixPriority(diags, indexDDL){
      const list = buildFixPriority(diags, indexDDL);
      const root = document.getElementById('fixList');
      root.innerHTML = '';

      if (!list.length){
        root.innerHTML = '<div class="subtle">No high priority fixes.</div>';
        return;
      }

      list.forEach((it, idx) => {
        const sev = it.severity;
        const pillCls = sev==='ERROR' ? 'bad' : (sev==='WARN' ? 'warn' : 'info');

        const div = document.createElement('div');
        div.className = 'fixitem';
        div.innerHTML =
          '<div class="fixidx">' + (idx+1) + '</div>'
          + '<div class="fixmain">'
          +   '<b>' + esc(it.title) + '</b>'
          +   '<div class="sub">' + esc(it.sub).replace(/\\s+/g,' ').slice(0, 220) + '</div>'
          + '</div>'
          + '<span class="pill '+ pillCls +'">' + esc(sev) + '</span>';

        root.appendChild(div);
      });
    }

    function renderDiagnostics(diags){
      const list = Array.isArray(diags) ? diags.slice() : [];
    
      // --- summary buckets
      const buckets = {};
      for (const d of list){
        const g = groupOf(d);
        (buckets[g] ||= []).push(d);
      }
    
      // Summary cards
      const summary = document.getElementById('diagSummary');
      summary.innerHTML = '';
      const order = ['Join','Sort & Group','Scan & Index','Other'];
      for (const g of order){
        const n = (buckets[g]||[]).length;
        if (!n) continue;
        const card = document.createElement('div');
        card.className = 'mini';
        card.innerHTML =
          '<div class="t"><b>'+iconForGroup(g)+' '+esc(g)+'</b><span class="chip"><b>'+n+'</b></span></div>';
        summary.appendChild(card);
      }
    
      // --- list (flat)  ✅ 写入 diagList
      const root = document.getElementById('diagList');
      root.innerHTML = '';
    
      if (!list.length){
        root.innerHTML = '<div class="subtle">No issues detected.</div>';
        return;
      }
    
      // sort: group order -> severity -> title
      const groupOrder = { 'Join':0, 'Sort & Group':1, 'Scan & Index':2, 'Other':3 };
      list.sort((a,b)=>{
        const ga = groupOrder[groupOf(a)] ?? 99;
        const gb = groupOrder[groupOf(b)] ?? 99;
        if (ga !== gb) return ga - gb;
    
        const sr = sevRank(a.severity) - sevRank(b.severity);
        if (sr !== 0) return sr;
    
        return String(a.title||'').localeCompare(String(b.title||''));
      });
    
      for (const d of list){
        const g = groupOf(d);
        const sev = String(d.severity||'info').toUpperCase();
        const title = String(d.title||'');
    
        // preview：优先 detail，其次 suggestion
        const previewText = String((d.detail || d.suggestion || '') ?? '').trim();
        const preview =
          previewText
            ? '<div class="preview">' 
                + esc(previewText).slice(0, 110) + (previewText.length > 110 ? '…' : '')
              + '</div>'
              + '<div class="diagHint"><span class="dot"></span><span>Click to expand</span></div>'
            : '<div class="diagHint"><span class="dot"></span><span>Click to view details</span></div>';
    
        const detail = d.detail ? '<div class="d">'+esc(d.detail)+'</div>' : '';
        const sug = d.suggestion ? '<div class="s"><b>Suggestion</b>\\n'+esc(d.suggestion)+'</div>' : '';
    
        const item = document.createElement('div');
        item.className = 'diagItem';
        item.innerHTML =
          '<div class="hdr">'
            + '<span class="tag '+ tagClassForGroup(g) +'">' + iconForGroup(g) + ' ' + esc(g) + '</span>'
            + '<span class="sev '+esc(sev)+'">['+esc(sev)+']</span>'
            + '<span>'+esc(title)+'</span>'
          + '</div>'
          + preview + detail + sug;
    
        item.addEventListener('click', () => item.classList.toggle('open'));
        root.appendChild(item);
      }
      
      const diagTitle = document.getElementById('diagTitle');
        if (diagTitle) {
          diagTitle.textContent = '🧾 Diagnostics · ' + list.length;
        }
    }

    function renderExplainJson(explainJson){
      const text = explainJson ? JSON.stringify(explainJson, null, 2) : '—';
      document.getElementById('planJson').textContent = text;
    
      const btn = document.getElementById('copyPlan');
      btn.onclick = async () => {
        try{ await navigator.clipboard.writeText(text); showToast('Copied'); } catch(e){ showToast('Copy failed'); }
      };
    }

    function renderSqlText(sqlText){
      const text = sqlText || '—';
      document.getElementById('sqlText').textContent = text;

      const btn = document.getElementById('copySql');
      btn.onclick = async () => {
        try{ await navigator.clipboard.writeText(text); } catch(e){}
      };
    }

    window.addEventListener('message', (event) => {
      try {
        const msg = event.data;
        if (!msg) return;
    
        if (msg.type === 'EXPLAIN_RESULT') {
          const r = msg.payload || {};
          const diags = Array.isArray(r.diagnostics) ? r.diagnostics : [];
    
          renderRisk(r.risk);
          renderRiskBreakdown(r.risk);
          renderJoinPath(r.joinPath, diags);
          renderJoinTreeText(r.joinTreeText || '—');
    
          renderFixPriority(diags, r.indexDDL);
          renderDDL(r.indexDDL);
          renderDiagnostics(diags);
    
          renderExplainJson(r.explainJson);
          renderSqlText(r.sqlText || INITIAL_SQL);
    
        } else if (msg.type === 'EXPLAIN_ERROR') {
          alert(msg.payload || 'Error');
        }
      } catch (e) {
        console.error('[Planora] render failed:', e);
      }
    });

    // 首次打开面板：先把 SQL 预填进去
    renderSqlText(INITIAL_SQL);
  </script>
</body>
</html>`;
}

export function deactivate() {
}
