import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { unzipSync } from 'fflate';
import { hostDirectory, root, readManifest } from './paths.mjs';

// Install the actual previous and current ZIPs, then load both entry fingerprints with native ESM.
const previousZip = process.argv[2];
if (!previousZip || !fs.existsSync(previousZip)) throw new Error('Pass the actual previous install ZIP as the first argument.');
const host = hostDirectory();
const requireHost = createRequire(path.join(host, 'package.json'));
const { createZipInstall } = requireHost('./electron/modSystem/zipInstall.cjs');
const { computeModDigest, shortDigest } = requireHost('./electron/modSystem/modDigest.cjs');
const { satisfiesHostRange } = requireHost('./electron/modSystem/manifest.cjs');
const manifest = readManifest();
const currentZip = path.join(root, 'dist', `${manifest.id}-${manifest.version}.zip`);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'opencc-upgrade-'));
const checks = [];
const report = { hostVersion: JSON.parse(fs.readFileSync(path.join(host, 'package.json'))).version,
    fromVersion: null, toVersion: manifest.version, checks, completed: false,
    previousZipSha256: createHash('sha256').update(fs.readFileSync(previousZip)).digest('hex'),
    currentZipSha256: createHash('sha256').update(fs.readFileSync(currentZip)).digest('hex'),
    scope: 'Actual ZIPs, official installer, manifest range and digest. Native ESM activation uses an offline API fixture independently of host eligibility. No GUI or live playback.' };
const check = (name, test) => { test(); checks.push({ name, passed: true }); };
const commands = new Map();
const callbacks = new Set();
const settingsListeners = new Set();
let sections = 0;
const settings = { enabled: true, target: 'tw', convertOriginal: false, convertTranslation: true,
    protectJapanese: true, autoSelectChinese: true, fallbackOnFailure: true, searchDepth: 'deep' };
const savedSettings = JSON.stringify(settings);
const shared = requireHost('./electron/modSystem/foliumShared.json');
const api = {
    host: { folia: report.hostVersion, folium: shared.foliumOneVersion ?? shared.version }, env: { context: 'main' },
    registries: {
        settingsSections: { register: () => {
            sections++;
            return { settings: { get: () => settings, set: patch => Object.assign(settings, patch),
                onChange: listener => { settingsListeners.add(listener); return () => settingsListeners.delete(listener); } },
                unregister: () => { sections--; } };
        } },
        commands: { register: definition => { commands.set(definition.id, definition);
            return { unregister: () => commands.delete(definition.id) }; } },
    },
    events: { on: (name, callback) => { const item = { name, callback }; callbacks.add(item); return () => callbacks.delete(item); } },
    playback: { getState: () => ({ song: null, duration: 0 }) },
    lyrics: { getLines: () => [], refresh: () => {} }, ui: { toast: () => {} }, log: { info() {}, warn() {} },
    omni: { listProviders: () => [], searchSongs: async () => ({ items: [] }), getLyrics: async () => ({ lines: [] }) },
};
const installed = path.join(profile, 'mods', manifest.id);
let stop = () => {};
try {
    const installer = createZipInstall({ app: { getPath: () => profile }, isModSystemEnabled: () => true,
        loadAll: () => [], emitLog: () => {}, serializeError: error => error.message });
    const initialInstall = await installer.installModFromZip(path.resolve(previousZip));
    check('official installer accepts the previous ZIP', () => assert.equal(initialInstall.ok, true, initialInstall.error));
    const previous = JSON.parse(fs.readFileSync(path.join(installed, 'mod.json')));
    check('previous ZIP contains the same mod ID at an older release', () => {
        assert.equal(previous.id, manifest.id);
        assert.match(previous.version, /^\d+\.\d+\.\d+$/);
        assert.ok(satisfiesHostRange(previous.version, '<' + manifest.version));
    });
    report.fromVersion = previous.version;
    report.previousHostCompatible = satisfiesHostRange(report.hostVersion, previous.folia);
    const oldDiagnosticVersion = 'OpenCC v' + previous.version;
    const oldDigest = computeModDigest(installed);
    const oldEntry = await import(pathToFileURL(path.join(installed, 'client.mjs')).href + '?v=' + shortDigest(oldDigest));
    stop = oldEntry.default(api);
    const diagnostic = () => commands.get('diagnostic-report').run();
    check('previous native entry reports the installed version', () => assert.ok(diagnostic().includes(oldDiagnosticVersion)));
    const oldMatcher = await import(pathToFileURL(path.join(installed, 'songMatch.mjs')).href + '?v=' + shortDigest(oldDigest));
    const target = { source: 'ytm', title: '青のすみか (Acoustic ver.) - Where Our Blue Is (Acoustic version)', artist: 'Tatsuya Kitani' };
    const candidate = { source: 'netease', title: '青のすみか (Acoustic ver.)', artist: 'キタニタツヤ', ref: 'fixture' };
    if (previous.version === '1.1.5' || previous.version === '1.1.6') {
        check('previous release matches its recorded acoustic result', () =>
            assert.equal(oldMatcher.matchSong(target, candidate, 204, 203.592), previous.version === '1.1.5' ? 0 : 1));
    }
    assert.equal((await installer.installModFromZip(currentZip)).ok, true);
    check('official installer upgrades the same mod ID with the current ZIP', () => assert.equal(JSON.parse(fs.readFileSync(path.join(installed, 'mod.json'))).version, manifest.version));
    check('current package is eligible on this host', () => assert.equal(satisfiesHostRange(report.hostVersion, manifest.folia), true));
    const nextDigest = computeModDigest(installed);
    check('official content digest and entry URL fingerprint change', () => { assert.notEqual(nextDigest, oldDigest); assert.notEqual(shortDigest(nextDigest), shortDigest(oldDigest)); });
    const bytes = unzipSync(fs.readFileSync(currentZip));
    check('every installed file equals the tested delivered archive', () => {
        for (const [name, content] of Object.entries(bytes)) {
            if (!name.endsWith('/')) assert.deepEqual(fs.readFileSync(path.join(profile, 'mods', name)), Buffer.from(content));
        }
    });
    check('disk replacement does not silently mutate an already active module', () => assert.ok(diagnostic().includes(oldDiagnosticVersion)));
    stop(); stop = () => {};
    check('old activation releases every registration', () => assert.equal(commands.size + callbacks.size + settingsListeners.size + sections, 0));
    const entry = await import(pathToFileURL(path.join(installed, 'client.mjs')).href + '?v=' + shortDigest(nextDigest));
    stop = entry.default(api);
    check('new activation and diagnostic dependency report the current version', () => assert.ok(diagnostic().includes('OpenCC v' + manifest.version)));
    const matcher = await import(pathToFileURL(path.join(installed, 'songMatch.mjs')).href + '?v=' + shortDigest(nextDigest));
    check('actual new installed matcher accepts exact reported metadata', () => assert.equal(matcher.matchSong(target, candidate, 204, 203.592), 1));
    check('diagnostic commands remain available', () => ['diagnostic-report', 'copy-diagnostic-report', 'download-diagnostic-report'].forEach(name => assert.ok(commands.has(name))));
    check('saved module settings remain intact', () => assert.equal(JSON.stringify(settings), savedSettings));
    stop(); stop = () => {};
    check('new activation releases every registration', () => assert.equal(commands.size + callbacks.size + settingsListeners.size + sections, 0));
    report.completed = true;
} catch (error) {
    report.error = String(error.stack ?? error); process.exitCode = 1;
} finally {
    stop(); fs.rmSync(profile, { recursive: true, force: true });
    const destination = path.join(root, 'docs/validation', `upgrade-${report.fromVersion ?? 'unknown'}-to-${manifest.version}-folia-${report.hostVersion}.json`);
    fs.writeFileSync(destination, JSON.stringify(report, null, 2) + '\n');
    console.log(`${checks.length} upgrade checks; completed=${report.completed}; ${destination}`);
    if (report.error) console.error(report.error);
}
