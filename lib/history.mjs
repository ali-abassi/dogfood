import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { capturesDir } from './paths.mjs';
import { captureName, pageById, readProject } from './store.mjs';

const devices = ['desktop', 'mobile'];
const maximumShots = 500;

// A replaced screenshot is archived as <name>-<replaced at>.png by a rename, which keeps its modified
// time, so that time is when the screenshot was taken.
function archivedShots(projectId, name) {
  const directory = join(capturesDir, projectId, 'history');
  if (!existsSync(directory)) return [];
  const pattern = new RegExp(`^${name}-\\d{13}\\.png$`);
  return readdirSync(directory).filter(file => pattern.test(file)).map(file => ({
    path: `/captures/${projectId}/history/${file}`,
    ...archivedMetadata(join(directory, file)),
  }));
}

function currentShot(capture) {
  return capture?.state === 'rendered' ? [{ path: capture.path, ...captureMetadata(capture, capture.capturedAt) }] : [];
}

function deviceShots(project, page, device) {
  const { path } = page.captures[device];
  const name = path ? basename(path, '.png') : captureName(project, page, device);
  return [...currentShot(page.captures[device]), ...archivedShots(project.id, name)]
    .sort((a, b) => b.takenAt.localeCompare(a.takenAt))
    .slice(0, maximumShots);
}

// Every screenshot dogfood has kept of a page, newest first, per device: the timeline of how it changed.
export function captureHistory(projectId, pageId) {
  const project = readProject(projectId);
  const page = pageById(project, pageId);
  return Object.fromEntries(devices.map(device => [device, deviceShots(project, page, device)]));
}

function archivedMetadata(file) {
  const takenAt = statSync(file).mtime.toISOString();
  try {
    const metadata = JSON.parse(readFileSync(`${file}.json`, 'utf8'));
    return captureMetadata(metadata, metadata.capturedAt ?? takenAt);
  } catch {
    return captureMetadata({}, takenAt);
  }
}

function captureMetadata(capture, takenAt) {
  const environment = ['local', 'live', 'mock'].includes(capture.environment) ? capture.environment : 'unknown';
  return { takenAt, environment, sourceUrl: capture.sourceUrl ?? null, tier: capture.tier ?? null };
}
