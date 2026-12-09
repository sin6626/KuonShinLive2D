import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 守卫：颜色只能写在 styles/tokens.css，其它界面文件一律引用 token（DESIGN.md §9）
const UI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN_SOURCE = path.join(UI_DIR, 'styles', 'tokens.css');
const TEST_DIR = path.join(UI_DIR, '__tests__');
const RAW_COLOR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\brgba?\(/gi;

function listUiFiles(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return full === TEST_DIR ? [] : listUiFiles(full);
		return /\.(ts|tsx|css)$/.test(entry.name) && full !== TOKEN_SOURCE ? [full] : [];
	});
}

function findRawColors(source: string): string[] {
	return source.split('\n').flatMap((line, i) =>
		[...line.matchAll(RAW_COLOR)].map((m) => `${i + 1}: ${m[0]}`),
	);
}

describe('src/ui 不出现裸色值', () => {
	it('检测器认得出裸色值，也不误报 token 引用', () => {
		expect(findRawColors('color: #110e1b;\nfill: #fff;\nshadow: rgba(0, 0, 0, 0.5);\nrgb(1 2 3)')).toHaveLength(4);
		expect(findRawColors('color: var(--color-text);\nbackground: transparent;\n#root { height: 100%; }')).toEqual([]);
	});

	it('styles/tokens.css 以外的 .ts、.tsx、.css 全部只用 token', () => {
		const files = listUiFiles(UI_DIR);
		expect(files.length).toBeGreaterThan(0);
		const offenders = files.flatMap((file) =>
			findRawColors(fs.readFileSync(file, 'utf8')).map((hit) => `${path.relative(UI_DIR, file)}:${hit}`),
		);
		expect(offenders).toEqual([]);
	});
});
