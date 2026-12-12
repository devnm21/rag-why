import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DATASET_DIR, loadCorpusManifest, loadCorpusText } from "./corpus.js";
import { QuestionListSchema, type Question } from "./schema.js";
import { validateQuestions } from "./validate.js";

function loadQuestionsFromFiles(files: readonly string[]): { questions: Question[]; schemaFailures: number } {
  const questions: Question[] = [];
  let schemaFailures = 0;
  for (const file of files) {
    if (!existsSync(file)) {
      console.error(`MISSING question file ${path.relative(DATASET_DIR, file)}`);
      schemaFailures++;
      continue;
    }
    const parsed = QuestionListSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) {
      console.error(
        `SCHEMA ${path.relative(DATASET_DIR, file)}: ${parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`,
      );
      schemaFailures++;
      continue;
    }
    questions.push(...parsed.data);
  }
  return { questions, schemaFailures };
}

async function main(): Promise<void> {
  const finalOnly = process.argv.includes("--final");
  const draftsOnly = process.argv.includes("--drafts");
  const corpus = loadCorpusManifest();
  const text = await loadCorpusText(corpus);

  let failures = 0;
  for (const doc of corpus.documents) {
    for (const version of doc.versions) {
      if (!text.has(`${doc.key}@${version.version}`)) {
        console.error(`MISSING document file ${version.file} (${doc.key} v${version.version})`);
        failures++;
      }
    }
  }

  const draftsDir = path.join(DATASET_DIR, "drafts");
  const draftFiles =
    existsSync(draftsDir)
      ? readdirSync(draftsDir)
          .sort()
          .filter((name) => name.endsWith(".json"))
          .map((name) => path.join(draftsDir, name))
      : [];
  const finalFile = path.join(DATASET_DIR, "questions.json");
  const hasFinal = existsSync(finalFile);

  let totalChecked = 0;

  if (!finalOnly && draftFiles.length > 0) {
    const loaded = loadQuestionsFromFiles(draftFiles);
    failures += loaded.schemaFailures;
    const issues = validateQuestions(loaded.questions, corpus, text, { final: false });
    for (const issue of issues) {
      console.error(`FAIL [drafts] ${issue.id}: ${issue.message}`);
    }
    failures += issues.length;
    totalChecked += loaded.questions.length;
    console.log(`[drafts] ${loaded.questions.length} questions checked, ${issues.length + loaded.schemaFailures} problems`);
  }

  if (!draftsOnly && (finalOnly || hasFinal)) {
    const loaded = loadQuestionsFromFiles([finalFile]);
    failures += loaded.schemaFailures;
    if (loaded.schemaFailures === 0) {
      const issues = validateQuestions(loaded.questions, corpus, text, { final: true });
      for (const issue of issues) {
        console.error(`FAIL [final] ${issue.id}: ${issue.message}`);
      }
      failures += issues.length;
      totalChecked += loaded.questions.length;
      console.log(`[final] ${loaded.questions.length} questions checked, ${issues.length} problems`);
    }
  }

  if (totalChecked === 0 && failures === 0) {
    console.error("No question files found.");
    process.exitCode = 1;
    return;
  }

  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error("[dataset] validate failed", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
