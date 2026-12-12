import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Content-hash cache for model calls. Keys hash the deployment, parameters, and the full input. */
export class EvalCache {
  private hits = 0;
  private misses = 0;

  constructor(
    private readonly dir: string,
    private readonly enabled: boolean,
  ) {
    if (enabled) {
      mkdirSync(dir, { recursive: true });
    }
  }

  static key(parts: readonly (string | number | Uint8Array)[]): string {
    const hash = createHash("sha256");
    for (const part of parts) {
      hash.update(typeof part === "string" || typeof part === "number" ? String(part) : part);
      hash.update("\u0000");
    }
    return hash.digest("hex");
  }

  async getOrCompute<T>(namespace: string, key: string, compute: () => Promise<T>): Promise<T> {
    if (!this.enabled) {
      this.misses += 1;
      return compute();
    }
    const file = path.join(this.dir, namespace, `${key}.json`);
    if (existsSync(file)) {
      this.hits += 1;
      return JSON.parse(readFileSync(file, "utf8")) as T;
    }
    this.misses += 1;
    const value = await compute();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
    return value;
  }

  stats(): { hits: number; misses: number } {
    return { hits: this.hits, misses: this.misses };
  }
}
