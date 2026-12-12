import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadCorpusManifest, loadCorpusText } from "./corpus.js";

/**
 * Writes the exact native text the validator checks quotes against, with location markers,
 * so question drafters (people or models) see what a valid quote and location look like.
 * Usage: tsx dump-cli.ts <output-dir>
 */
async function main(): Promise<void> {
  const outDir = process.argv[2];
  if (!outDir) {
    throw new Error("usage: dump-cli <output-dir>");
  }
  mkdirSync(outDir, { recursive: true });
  const corpus = loadCorpusManifest();
  const text = await loadCorpusText(corpus);
  for (const doc of corpus.documents) {
    for (const version of doc.versions) {
      const docText = text.get(`${doc.key}@${version.version}`);
      if (!docText) continue;
      const label = docText.format === "pdf" ? "PAGE" : docText.format === "csv" ? "ROW" : "LINE";
      const body = docText.units
        .map((unit, i) => `[${label} ${i + 1}]${docText.format === "pdf" ? "\n" : " "}${unit}`)
        .join("\n");
      const file = path.join(outDir, `${doc.key}.v${version.version}.dump.txt`);
      writeFileSync(file, body);
      console.log(`${file} (${docText.units.length} ${label.toLowerCase()}s)`);
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
