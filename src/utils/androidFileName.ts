/**
 * Friendly display name for a path or Android `content://` URI.
 * Keeps the original value untouched for the backend; only for display.
 */
export function friendlyFileName(path: string): string {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // keep raw value if it is not valid percent-encoding
  }
  const parts = decoded.split(/[\\/:]/).filter((p) => p.length > 0);
  let name = parts[parts.length - 1] ?? decoded;
  // Some providers append the document id; drop a leading numeric id if a real name follows.
  name = name.trim();
  return name || decoded;
}

/** Make a database title safe to use as a file name. */
export function sanitizeDbFileName(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .trim();
  return cleaned || "database";
}
