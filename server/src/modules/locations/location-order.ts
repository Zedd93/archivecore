const locationCollator = new Intl.Collator('pl', { numeric: true, sensitivity: 'base' });

export type OrderedLocationNode = {
  id: string;
  sortOrder: number;
  code: string;
  name: string;
  children: OrderedLocationNode[];
};

export function sortLocationTree<T extends OrderedLocationNode>(nodes: T[]): void {
  nodes.sort((a, b) =>
    a.sortOrder - b.sortOrder
    || locationCollator.compare(a.code, b.code)
    || locationCollator.compare(a.name, b.name)
    || a.id.localeCompare(b.id));
  for (const node of nodes) sortLocationTree(node.children);
}
