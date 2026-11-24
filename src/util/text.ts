export function truncateMiddle(text: string, maxBytes: number): { text: string; truncated: boolean; originalBytes: number } {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= maxBytes) return { text, truncated: false, originalBytes: bytes };
  const head = Math.floor(maxBytes * 0.7);
  const tail = Math.max(0, maxBytes - head);
  // Byte slicing can split UTF-8. Buffer.toString replaces the partial edge safely.
  const headText = Buffer.from(text, 'utf8').subarray(0, head).toString('utf8').replace(/\uFFFD$/, '');
  const tailText = tail > 0 ? Buffer.from(text, 'utf8').subarray(bytes - tail).toString('utf8').replace(/^\uFFFD/, '') : '';
  return {
    text: `${headText}\n… [output truncated: ${bytes - maxBytes} bytes omitted of ${bytes}] …\n${tailText}`,
    truncated: true,
    originalBytes: bytes,
  };
}
