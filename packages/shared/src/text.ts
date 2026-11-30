/** "1 second", "2 seconds": a count with its noun, for messages people read. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
