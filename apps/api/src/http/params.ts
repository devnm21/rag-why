export function paramId(params: Record<string, string | string[] | undefined>, key: string): string {
  const value = params[key];
  if (typeof value === "string" && value.length > 0) {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }
  return "";
}