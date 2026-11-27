const test = require('node:test');
const assert = require('node:assert/strict');
const { TARGET, parseArgs, assertPlan } = require('./purge-smpoli-szo-0003.cjs');

const TENANT = '11111111-1111-4111-8111-111111111111';
const FOLDER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const BOX = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const ITEM = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';

function fixture() {
  const list = {
    id: TARGET.listId, listNumber: TARGET.listNumber, tenantId: TENANT,
    status: 'draft', legalHold: false, createdById: 'admin',
  };
  const items = [{
    id: ITEM, folderId: FOLDER, boxId: BOX, sourceBoxNumber: '1',
    folder: { id: FOLDER, boxId: BOX, tenantId: TENANT, status: 'active', legalHold: false, retentionPolicy: null },
  }];
  const boxes = [{
    id: BOX, tenantId: TENANT, title: `Karton 1 (${TARGET.listNumber})`,
    createdById: 'admin', status: 'active', legalHold: false, retentionPolicy: null,
    locationId: null, disposalDate: null, disposalReviewedAt: null, apDecision: null,
    _count: { folders: 1, transferListItems: 1, documents: 0, attachments: 0,
      hrFolders: 0, orderItems: 0, custodyEvents: 0, labels: 0,
      handoverChecks: 0, handoverPhotos: 0 },
  }];
  const counts = { folderDocuments: 0, folderAttachments: 0, folderOrders: 0,
    itemOrders: 0, folderCustody: 0, inventoryScans: 0,
    inventoryResolutions: 0, billing: 0, shares: 0, notifications: 0 };
  const expected = { ...TARGET, items: 1, boxes: 1 };
  return { list, items, boxes, counts, expected };
}

test('apply needs exact list number and actor; preview needs explicit dry-run', () => {
  assert.deepEqual(parseArgs(['--dry-run']), { apply: false });
  assert.deepEqual(parseArgs(['--apply', '--confirm', TARGET.listNumber, '--actor-email', 'admin@example.com']),
    { apply: true, actorEmail: 'admin@example.com' });
  assert.throws(() => parseArgs([]), /Uzycie/);
  assert.throws(() => parseArgs(['--apply', '--confirm', 'SZO-2026-0002', '--actor-email', 'admin@example.com']), /Uzycie/);
  assert.throws(() => parseArgs(['--apply', '--confirm', TARGET.listNumber, '--actor-email', 'not-an-email']), /Uzycie/);
});

test('accepts only isolated, unheld import rows', () => {
  const f = fixture();
  assert.deepEqual(assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), {
    itemIds: [ITEM], folderIds: [FOLDER], boxIds: [BOX],
  });
});

test('wrong list, changed counts, or held folders refuse deletion', () => {
  const f = fixture();
  f.list.listNumber = 'SZO-2026-0002';
  assert.throws(() => assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), /wskazanym/);
  f.list.listNumber = TARGET.listNumber;
  f.expected.items = 2;
  assert.throws(() => assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), /liczba pozycji/);
  f.expected.items = 1;
  f.items[0].folder.legalHold = true;
  assert.throws(() => assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), /Teczka/);
});

test('shared, moved, labelled, or historically used boxes refuse deletion', () => {
  const f = fixture();
  f.boxes[0]._count.folders = 2;
  assert.throws(() => assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), /Karton/);
  f.boxes[0]._count.folders = 1;
  f.boxes[0].locationId = FOLDER;
  assert.throws(() => assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), /Karton/);
  f.boxes[0].locationId = null;
  f.boxes[0]._count.labels = 1;
  assert.throws(() => assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), /labels/);
  f.boxes[0]._count.labels = 0;
  f.boxes[0]._count.custodyEvents = 1;
  assert.throws(() => assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), /custodyEvents/);
});

test('external references and uncertain box provenance refuse deletion', () => {
  const f = fixture();
  f.counts.billing = 1;
  assert.throws(() => assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), /billing/);
  f.counts.billing = 0;
  f.boxes[0].title = 'Inny karton';
  assert.throws(() => assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), /jednoznacznie/);
  f.boxes[0].title = `Karton 1 (${TARGET.listNumber})`;
  f.counts.unlinkedBoxes = 1;
  assert.throws(() => assertPlan(f.list, f.items, f.boxes, f.counts, f.expected), /unlinkedBoxes/);
});
