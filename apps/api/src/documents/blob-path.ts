export function versionBlobPath(
  userId: string,
  documentId: string,
  versionId: string,
  ext: string,
): string {
  return `users/${userId}/documents/${documentId}/versions/${versionId}.${ext}`;
}