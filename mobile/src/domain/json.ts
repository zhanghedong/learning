// Compare business values independently of JSON object key order after server canonicalization.
export function stableJSON(value: unknown): string {
 function sorted(v: unknown): unknown {
  if(Array.isArray(v)) return v.map(sorted);
  if(v&&typeof v==='object') return Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,sorted(x)]));
  return v;
 }
 return JSON.stringify(sorted(value));
}
