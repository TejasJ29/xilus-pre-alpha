// Only the address of a preview may go into the frame and the link (core/src/preview/preview-server.ts).
export function isPreviewUrl(url: string): boolean {
  return /^http:\/\/[0-9a-f]{48}\.localhost:\d{1,5}\/[^\s"'<>]*$/.test(url);
}
