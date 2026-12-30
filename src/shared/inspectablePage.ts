export function isInspectablePage(url: string | undefined): boolean {
  return /^https?:\/\//.test(url ?? "");
}
