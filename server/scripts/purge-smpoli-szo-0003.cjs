const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { PrismaClient, Prisma } = require('@prisma/client');
const { RoleCode } = require('@archivecore/shared');

const TARGET = Object.freeze({
  tenantCode: 'SMPOLI',
  listId: 'cafbb48b-d01e-4ae1-ba18-a98dffb03900',
  listNumber: 'SZO-2026-0003',
  items: 750,
  boxes: 668,
  backup: 'C:/Apps/archivecore-backups/archivecore-before-SZO-2026-0003-20261127T100938.dump',
  backupSha256: 'b13c579bd0e6b152b96b39784aa1ff5735f7f79295139bc19f9fb043b1636b30',
});

function parseArgs(argv) {
  if (argv.length === 1 && argv[0] === '--dry-run') return { apply: false };
  if (argv.length === 5 && argv[0] === '--apply' && argv[1] === '--confirm'
    && argv[2] === TARGET.listNumber && argv[3] === '--actor-email'
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(argv[4])) {
    return { apply: true, actorEmail: argv[4] };
  }
  throw new Error('Uzycie: --dry-run albo --apply --confirm SZO-2026-0003 --actor-email EMAIL');
}

function verifyBackup() {
  const stat = fs.statSync(TARGET.backup);
  if (!stat.isFile() || stat.size < 10000) throw new Error('Brak pelnej kopii bazy.');
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(TARGET.backup, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
  } finally {
    fs.closeSync(fd);
  }
  if (hash.digest('hex') !== TARGET.backupSha256) throw new Error('Suma kontrolna kopii bazy jest niezgodna.');
  const restore = spawnSync('C:/Program Files/PostgreSQL/16/bin/pg_restore.exe',
    ['-f', 'NUL', TARGET.backup], { encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 });
  if (restore.status !== 0) throw new Error('Nie mozna odczytac pelnej kopii bazy.');
}

function assertPlan(list, items, boxes, counts, expected = TARGET) {
  if (!list || list.id !== expected.listId || list.listNumber !== expected.listNumber
    || list.status !== 'draft' || list.legalHold) throw new Error('Spis nie jest wskazanym, nieblokowanym spisem roboczym.');
  if (items.length !== expected.items) throw new Error('Zmieniła się liczba pozycji spisu.');
  const folderIds = items.map((item) => item.folderId);
  const itemIds = items.map((item) => item.id);
  const boxIds = [...new Set(items.map((item) => item.boxId).filter(Boolean))];
  if (new Set(folderIds).size !== items.length || boxes.length !== expected.boxes
    || boxIds.length !== expected.boxes) throw new Error('Zmieniły się powiązania teczek lub kartonów.');
  const boxById = new Map(boxes.map((box) => [box.id, box]));
  const folderCounts = new Map();
  const itemCounts = new Map();
  for (const item of items) {
    if (!item.folder || item.folder.id !== item.folderId
      || item.folder.tenantId !== list.tenantId
      || item.folder.boxId !== item.boxId
      || item.folder.status !== 'active' || item.folder.legalHold
      || item.folder.retentionPolicy?.seriesLegalHold) {
      throw new Error('Teczka ma inne powiązanie, status lub blokadę retencyjną.');
    }
    if (!item.boxId || !item.sourceBoxNumber) throw new Error('Pozycja nie ma oczekiwanego kartonu źródłowego.');
    const box = boxById.get(item.boxId);
    if (!box || box.title !== `Karton ${item.sourceBoxNumber} (${list.listNumber})`) {
      throw new Error('Karton nie jest jednoznacznie powiązany z importowanym spisem.');
    }
    folderCounts.set(item.boxId, (folderCounts.get(item.boxId) || 0) + 1);
    itemCounts.set(item.boxId, (itemCounts.get(item.boxId) || 0) + 1);
  }
  for (const box of boxes) {
    if (box.tenantId !== list.tenantId || box.createdById !== list.createdById
      || box.status !== 'active' || box.legalHold || box.retentionPolicy?.seriesLegalHold
      || box.locationId || box.disposalDate || box.disposalReviewedAt || box.apDecision
      || box._count.folders !== folderCounts.get(box.id)
      || box._count.transferListItems !== itemCounts.get(box.id)) {
      throw new Error('Karton jest używany poza spisem, ma lokalizację, blokadę lub decyzję brakowania.');
    }
    for (const relation of ['documents', 'attachments', 'hrFolders', 'orderItems', 'custodyEvents',
      'labels', 'handoverChecks', 'handoverPhotos']) {
      if (box._count[relation] !== 0) throw new Error(`Karton ma zewnętrzne powiązanie: ${relation}.`);
    }
  }
  for (const [name, count] of Object.entries(counts)) {
    if (count !== 0) throw new Error(`Dane spisu mają zewnętrzne powiązanie: ${name} (${count}).`);
  }
  return { itemIds, folderIds, boxIds };
}

async function inspect(tx, tenantId) {
  const list = await tx.transferList.findFirst({
    where: { id: TARGET.listId, tenantId },
    select: { id: true, tenantId: true, listNumber: true, status: true, legalHold: true, createdById: true },
  });
  if (!list) throw new Error('Nie znaleziono wskazanego spisu w tenancie SMPOLI.');
  const items = await tx.transferListItem.findMany({
    where: { transferListId: list.id },
    select: {
      id: true, folderId: true, boxId: true, sourceBoxNumber: true,
      folder: { select: {
        id: true, tenantId: true, boxId: true, status: true, legalHold: true,
        retentionPolicy: { select: { seriesLegalHold: true } },
      } },
    },
  });
  const itemIds = items.map((item) => item.id);
  const folderIds = items.map((item) => item.folderId);
  const boxIds = [...new Set(items.map((item) => item.boxId).filter(Boolean))];
  const boxes = await tx.box.findMany({
    where: { id: { in: boxIds }, tenantId },
    select: {
      id: true, tenantId: true, title: true, createdById: true, status: true,
      legalHold: true, locationId: true, disposalDate: true, disposalReviewedAt: true,
      apDecision: true, retentionPolicy: { select: { seriesLegalHold: true } },
      _count: { select: {
        folders: true, transferListItems: true, documents: true, attachments: true,
        hrFolders: true, orderItems: true, custodyEvents: true, labels: true,
        handoverChecks: true, handoverPhotos: true,
      } },
    },
  });
  const allBoxesWithListTitle = await tx.box.findMany({
    where: { tenantId, title: { endsWith: `(${list.listNumber})` } }, select: { id: true },
  });
  const linkedBoxIds = new Set(boxIds);
  const unlinkedBoxes = allBoxesWithListTitle.filter((box) => !linkedBoxIds.has(box.id)).length;
  const allIds = [list.id, ...itemIds, ...folderIds, ...boxIds];
  const [folderDocuments, folderAttachments, folderOrders, itemOrders, folderCustody,
    inventoryScans, inventoryResolutions, billing, shares, notifications] = await Promise.all([
    tx.document.count({ where: { folderId: { in: folderIds } } }),
    tx.attachment.count({ where: { folderId: { in: folderIds } } }),
    tx.orderItem.count({ where: { folderId: { in: folderIds } } }),
    tx.orderItem.count({ where: { transferListItemId: { in: itemIds } } }),
    tx.custodyEvent.count({ where: { folderId: { in: folderIds } } }),
    tx.inventoryScan.count({ where: { boxId: { in: boxIds } } }),
    tx.inventoryResolutionEvent.count({ where: { boxId: { in: boxIds } } }),
    tx.billingEvent.count({ where: { tenantId, sourceId: { in: allIds } } }),
    tx.shareLink.count({ where: { tenantId, entityId: { in: allIds } } }),
    tx.notification.count({ where: { tenantId, entityId: { in: allIds } } }),
  ]);
  const plan = assertPlan(list, items, boxes, {
    folderDocuments, folderAttachments, folderOrders, itemOrders, folderCustody,
    inventoryScans, inventoryResolutions, billing, shares, notifications, unlinkedBoxes,
  });
  return { list, ...plan };
}

async function run(db, options) {
  return db.$transaction(async (tx) => {
    if (!options.apply) await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    const tenant = await tx.tenant.findUnique({
      where: { shortCode: TARGET.tenantCode }, select: { id: true },
    });
    if (!tenant) throw new Error('Nie znaleziono tenanta SMPOLI.');
    const plan = await inspect(tx, tenant.id);
    if (!options.apply) return { deleted: false, items: plan.itemIds.length, boxes: plan.boxIds.length };
    const actor = await tx.user.findUnique({
      where: { email: options.actorEmail },
      select: { id: true, isActive: true, userRoles: { select: { role: { select: { code: true } } } } },
    });
    if (!actor?.isActive || !actor.userRoles.some((entry) => entry.role.code === RoleCode.SUPER_ADMIN)) {
      throw new Error('Aktor musi być aktywnym Super Adminem.');
    }
    const deletedItems = await tx.transferListItem.deleteMany({ where: { id: { in: plan.itemIds }, transferListId: plan.list.id } });
    const deletedFolders = await tx.folder.deleteMany({ where: { id: { in: plan.folderIds }, tenantId: tenant.id } });
    const deletedBoxes = await tx.box.deleteMany({ where: { id: { in: plan.boxIds }, tenantId: tenant.id } });
    if (deletedItems.count !== TARGET.items || deletedFolders.count !== TARGET.items
      || deletedBoxes.count !== TARGET.boxes) throw new Error('Niepełne usunięcie; transakcja została wycofana.');
    await tx.transferList.delete({ where: { id: plan.list.id } });
    await tx.auditLog.create({ data: {
      tenantId: tenant.id, userId: actor.id, action: 'transfer_list.purge_erroneous',
      entityType: 'transfer_list', entityId: plan.list.id,
      oldValues: { listNumber: TARGET.listNumber, items: TARGET.items, folders: TARGET.items,
        boxes: TARGET.boxes, backupFile: path.basename(TARGET.backup), backupSha256: TARGET.backupSha256 },
      newValues: { deleted: true },
    } });
    return { deleted: true, items: deletedItems.count, folders: deletedFolders.count, boxes: deletedBoxes.count };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60000 });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
  const url = new URL(process.env.DATABASE_URL || '');
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || (url.port || '5432') !== '5432'
    || url.pathname !== '/archivecore') throw new Error('Odmowa: to nie jest lokalna baza produkcyjna ArchiveCore.');
  verifyBackup();
  const db = new PrismaClient();
  try {
    const result = await run(db, options);
    console.log(JSON.stringify(result));
    if (!options.apply) console.log('Podglad: dane nie zostaly zmienione.');
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Usuwanie spisu SMPOLI/0003:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { TARGET, parseArgs, assertPlan, inspect, run };
