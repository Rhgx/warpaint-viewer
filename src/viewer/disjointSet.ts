/** Union-find over the integers from 0 to size - 1. */
export class DisjointSet {
  readonly #parent: Int32Array;

  constructor(size: number) {
    this.#parent = new Int32Array(size);
    for (let index = 0; index < size; index += 1) this.#parent[index] = index;
  }

  find(value: number): number {
    let root = value;
    while (this.#parent[root] !== root) root = this.#parent[root];
    while (this.#parent[value] !== value) {
      const parent = this.#parent[value];
      this.#parent[value] = root;
      value = parent;
    }
    return root;
  }

  union(first: number, second: number): void {
    const firstRoot = this.find(first);
    const secondRoot = this.find(second);
    if (firstRoot !== secondRoot) this.#parent[secondRoot] = firstRoot;
  }
}
