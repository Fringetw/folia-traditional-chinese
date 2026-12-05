import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { unzipSync } from 'fflate';

it('exports project sources from a Git-less folder without packaging local files', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const scratch = path.join(root, 'test-results');
    fs.mkdirSync(scratch, { recursive: true });
    const fixture = fs.mkdtempSync(path.join(scratch, 'source-export-'));
    try {
        for (const file of ['scripts/paths.mjs', 'scripts/exportSource.mjs', 'package.json',
            'mods/opencc-traditional-lyrics/mod.json', '.github/workflows/ci.yml', '.gitignore']) {
            const dest = path.join(fixture, file);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(path.join(root, file), dest);
        }
        for (const file of ['.aws/example', 'local-notes.txt', 'docs/.local/example']) {
            const dest = path.join(fixture, file);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, 'test-only sentinel');
        }
        execFileSync(process.execPath, ['scripts/exportSource.mjs'], { cwd: fixture });
        const dist = path.join(fixture, 'dist');
        const [zip] = fs.readdirSync(dist);
        const archive = unzipSync(fs.readFileSync(path.join(dist, zip)));
        expect(Object.keys(archive).map(name => name.slice('folia-traditional-chinese/'.length)).sort()).toEqual([
            '.github/workflows/ci.yml', '.gitignore', 'mods/opencc-traditional-lyrics/mod.json',
            'package.json', 'scripts/exportSource.mjs', 'scripts/paths.mjs',
        ]);
    } finally {
        fs.rmSync(fixture, { recursive: true, force: true });
    }
});
