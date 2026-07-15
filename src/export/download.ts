/**
 * Client-side file download via Blob + object URL + anchor click.
 * Zero network — reused by the transcript download (AIV-22) and the session
 * export (AIV-24).
 */
export function downloadTextFile(
  filename: string,
  text: string,
  mimeType = 'text/markdown',
): void {
  const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}
