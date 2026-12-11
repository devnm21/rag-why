export const EMBEDDING_DIMENSIONS = 1536;
export const EMBED_BATCH_SIZE = 32;

export function embeddingVectorLiteral(values: readonly number[]): string {
  return `[${values.join(",")}]`;
}

export function assertEmbeddingBatch(
  texts: readonly string[],
  response: { embeddings: number[][] },
): number[][] {
  if (response.embeddings.length !== texts.length) {
    throw new EmbeddingValidationError("Embedding count mismatch");
  }
  const ordered: number[][] = [];
  for (let index = 0; index < texts.length; index += 1) {
    const vector = response.embeddings[index];
    if (!vector || vector.length !== EMBEDDING_DIMENSIONS) {
      throw new EmbeddingValidationError(`Embedding at index ${index} has invalid dimension`);
    }
    for (const value of vector) {
      if (!Number.isFinite(value)) {
        throw new EmbeddingValidationError(`Embedding at index ${index} contains non-finite value`);
      }
    }
    ordered.push(vector);
  }
  return ordered;
}

export class EmbeddingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingValidationError";
  }
}