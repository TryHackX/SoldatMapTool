import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import express from 'express';
import { trainingLabelsRouter } from '../src/server/trainingLabels';
import type { MapIndexEntry } from '../src/shared/apiTypes';
import type { TrainingEdit, TrainingEditResult, TrainingFilter, TrainingPage } from '../src/shared/trainingLabels';
import { tempDir } from './scratch';

/** An ordinary Capture the Flag map of the index, the i-th of a list */
export const listedMap = (i: number, more: Partial<MapIndexEntry> = {}): MapIndexEntry => ({
  id: 'source:' + String(i).padStart(2, '0'), baseName: 'Arena' + i, title: 'Map', sourceLabel: 'Local',
  modeGroupId: 'ctf', prefix: 'ctf_', crc32: i + 123, fileSize: i + 1000, polygonCount: 64, polyTypeCounts: { 0: 64 },
  spawnTeamCounts: { 1: 1, 2: 1, 5: 1, 6: 1 }, startJetGame: 80, limitViolationCount: 0, parseWarningCount: 0, ...more,
} as MapIndexEntry);

/** The routes of the ratings over HTTP, on an empty folder and on `maps`, which a test may change while it runs */
export async function ratingRoutes(t: TestContext, maps: MapIndexEntry[], predict: Parameters<typeof trainingLabelsRouter>[2] = () => new Map(),
  removed?: Parameters<typeof trainingLabelsRouter>[3]) {
  const dir = tempDir('sms-ratings-'), get = (id: string) => maps.find(m => m.id === id) ?? null;
  let ready = true, revision = 0;
  const server = express().use(trainingLabelsRouter(dir, {
    isIndexReady: () => ready, getMapEntry: get, getMapEntryWithUserData: get, getAllEntries: () => maps,
    queryMatchingCompacts: q => maps.filter(m => !q.packMapIds || q.packMapIds.includes(m.id)),
  }, predict, removed)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); }));
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  async function post<T>(route: string, body: unknown, status = 200): Promise<T> {
    const response = await fetch(url + '/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data).slice(0, 160));
    return data;
  }
  /** One edit after the other, each on the revision the one before gave */
  async function edit(change: TrainingEdit) {
    const result = await post<TrainingEditResult>('edit', { revision, edit: change });
    revision = result.revision;
    return result;
  }
  const page = (filter: TrainingFilter = {}, options: Record<string, unknown> = {}) => post<TrainingPage>('page', { filter, ...options });
  return { dir, maps, post, edit, page, stopScan: () => { ready = false; } };
}
