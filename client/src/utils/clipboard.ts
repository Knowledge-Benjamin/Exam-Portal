export function getClipboardText(clipboardData: DataTransfer | null): string {
  const plainText = clipboardData?.getData('text/plain') ?? '';
  if (plainText.trim()) return plainText;

  const html = clipboardData?.getData('text/html') ?? '';
  if (!html) return plainText;

  const document = new DOMParser().parseFromString(html, 'text/html');
  document.querySelectorAll('script, style, template, noscript').forEach((element) => element.remove());
  return document.body.innerText || document.body.textContent || plainText;
}
