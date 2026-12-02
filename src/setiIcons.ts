import * as fs from 'fs';
import * as path from 'path';
import { window, ColorThemeKind } from 'vscode';

interface SetiIconDef {
    fontCharacter: string;
    fontColor?: string;
}

interface SetiThemeData {
    iconDefinitions: Record<string, SetiIconDef>;
    file: string;
    fileExtensions: Record<string, string>;
    fileNames: Record<string, string>;
    languageIds: Record<string, string>;
    light?: {
        file: string;
        fileExtensions: Record<string, string>;
        fileNames: Record<string, string>;
        languageIds: Record<string, string>;
    };
}

// Common extensions that VS Code maps via languageIds rather than fileExtensions
const EXT_TO_LANG_ID: Record<string, string> = {
    c: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', 'c++': 'cpp',
    h: 'c', hh: 'cpp', hpp: 'cpp', hxx: 'cpp',
    ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescriptreact',
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascriptreact',
    py: 'python', pyw: 'python',
    go: 'go', rs: 'rust', java: 'java', cs: 'csharp',
    rb: 'ruby', php: 'php', swift: 'swift', kt: 'kotlin', scala: 'scala',
    lua: 'lua', pl: 'perl', r: 'r', dart: 'dart',
    sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', fish: 'shellscript',
    ps1: 'powershell', bat: 'bat', cmd: 'bat',
    json: 'json', jsonc: 'jsonc', jsonl: 'jsonl',
    yaml: 'yaml', yml: 'yaml', xml: 'xml',
    md: 'markdown', markdown: 'markdown',
    html: 'html', htm: 'html', css: 'css', scss: 'scss', less: 'less',
    sql: 'sql', graphql: 'graphql', gql: 'graphql',
    dockerfile: 'dockerfile', makefile: 'makefile', mk: 'makefile',
    tex: 'latex', env: 'dotenv', ini: 'properties', properties: 'properties',
    gitignore: 'ignore', dockerignore: 'ignore',
    cu: 'cuda-cpp', mm: 'objective-cpp', m: 'objective-c',
};

export interface ResolvedSetiIcon {
    char: string;
    color: string;
}

export class SetiIconResolver {
    private data: SetiThemeData | null = null;

    constructor(extensionPath: string) {
        try {
            const themePath = path.join(extensionPath, 'resources', 'seti', 'vs-seti-icon-theme.json');
            this.data = JSON.parse(fs.readFileSync(themePath, 'utf8')) as SetiThemeData;
        } catch {
            this.data = null;
        }
    }

    private decodeFontChar(raw: string): string {
        if (raw.startsWith('\\')) {
            const code = parseInt(raw.slice(1), 16);
            if (!Number.isNaN(code)) {
                return String.fromCodePoint(code);
            }
        }
        return raw;
    }

    resolve(fileName: string): ResolvedSetiIcon | null {
        if (!this.data) {
            return null;
        }
        const isLight = window.activeColorTheme.kind === ColorThemeKind.Light
            || window.activeColorTheme.kind === ColorThemeKind.HighContrastLight;
        const map = (isLight && this.data.light) ? this.data.light : this.data;

        const lower = fileName.toLowerCase();
        let iconId = map.fileNames?.[lower];

        if (!iconId) {
            // Try compound extensions like spec.ts, css.map, then simple extension
            const parts = lower.split('.');
            for (let i = 1; i < parts.length; i++) {
                const ext = parts.slice(i).join('.');
                if (map.fileExtensions?.[ext]) {
                    iconId = map.fileExtensions[ext];
                    break;
                }
            }
        }

        if (!iconId) {
            const dot = lower.lastIndexOf('.');
            if (dot > 0) {
                const ext = lower.slice(dot + 1);
                const langId = EXT_TO_LANG_ID[ext];
                if (langId && map.languageIds?.[langId]) {
                    iconId = map.languageIds[langId];
                }
            } else if (lower === 'dockerfile') {
                iconId = map.languageIds?.['dockerfile'];
            } else if (lower === 'makefile') {
                iconId = map.languageIds?.['makefile'];
            }
        }

        if (!iconId) {
            iconId = map.file || this.data.file;
        }

        const def = this.data.iconDefinitions[iconId];
        if (!def) {
            return null;
        }
        return {
            char: this.decodeFontChar(def.fontCharacter),
            color: def.fontColor || (isLight ? '#6d8086' : '#d4d7d6'),
        };
    }
}
